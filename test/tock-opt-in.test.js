const test = require("node:test");
const assert = require("node:assert/strict");
const { candidates, processSubscribers, getSuppressedContacts } = require("../upload-email-to-mailchimp");

test("catch-up accepts valid dated consent only and dedupes emails", () => {
  const now = Date.parse("2026-12-27T12:00:00Z");
  const rows = [
    { email: " NEW@example.test ", opt_in_date: "2026-06-01", first_name: "Old" },
    { email: "new@example.test", date_opted_in: "2026-12-21", first_name: "New" },
    { email: "missing@example.test" }, { email: "future@example.test", opt_in_date: "2027-01-01" },
    { email: "bad", opt_in_date: "2026-10-01" }, { email: "old@example.test", opt_in_date: "2026-05-01" },
  ];
  assert.deepEqual(candidates(rows, { now, since: "2026-05-18" }).map(x => [x.email, x.firstName]), [["new@example.test", "New"]]);
});

test("catch-up skips archived and all existing statuses; only creates missing opted-in contacts", async () => {
  const crypto = require("node:crypto");
  const hash = (email) => crypto.createHash("md5").update(email).digest("hex");
  const created = [];
  const lists = {
    getListMembersInfo: async () => ({ members: [{ email_address: "archived@example.test" }], total_items: 1 }),
    getListMember: async (_, h) => {
      if ([hash("unsubscribed@example.test"), hash("existing@example.test")].includes(h)) return { status: "unsubscribed" };
      throw { status: 404 };
    },
    addListMember: async (_, payload) => created.push(payload),
  };
  const contacts = ["archived","unsubscribed","existing","new"].map(name => ({ email: name+"@example.test", date: Date.parse("2026-12-20"), firstName: "Test" }));
  const preview = await processSubscribers(contacts, { client: { lists }, listId: "fake", dryRun: true });
  assert.deepEqual(preview, { created: 0, existing: 3, failed: 0, wouldCreate: 1 });
  assert.equal(created.length, 0);
  const actual = await processSubscribers(contacts, { client: { lists }, listId: "fake" });
  assert.equal(actual.created, 1);
  assert.equal(created[0].email_address, "new@example.test");
  assert.equal(created[0].status, "subscribed");
});

test("Mailchimp lookup failure cannot create a contact", async () => {
  const lists = {
    getListMembersInfo: async () => ({ members: [], total_items: 0 }),
    getListMember: async () => { throw { status: 429 }; },
    addListMember: async () => assert.fail("must not write after failed lookup"),
  };
  const result = await processSubscribers([{email:"a@example.test",date:Date.now()}], {client:{lists},listId:"fake"});
  assert.equal(result.failed,1);
  assert.equal(result.created,0);
});

function consentDb(rows, { cap = 1000, emptyAt = -1, countAt = -1, duplicateAt = -1 } = {}) {
  return {
    from: () => ({
      select: (_, options) => {
        if (options.count !== "exact") throw new Error("Exact count required");
        return {
          in: (_, emails) => ({
            order: (key, options) => {
              if (key !== "id" || !options.ascending) throw new Error("Stable ordering required");
              const matching = rows.filter(row => emails.includes(row.email)).sort((a, b) => a.id - b.id);
              return {
                range: async (start, end) => ({
                  data: start === emptyAt ? [] : start === duplicateAt
                    ? matching.slice(0, Math.min(end - start + 1, cap))
                    : matching.slice(start, start + Math.min(end - start + 1, cap)),
                  count: matching.length + (start === countAt ? 1 : 0),
                  error: null,
                }),
              };
            },
          }),
        };
      },
    }),
  };
}

test("complete consent lookup finds withdrawal after the first API page", async () => {
  const first = "busy@example.test";
  const withdrawn = "withdrawn@example.test";
  const rows = Array.from({ length: 1100 }, (_, i) => ({
    id: i + 1, email: first, status: "subscribed", recorded_at: "2026-12-26T12:00:00Z",
  }));
  rows.push({ id: 1101, email: withdrawn, status: "unsubscribed", recorded_at: "2026-05-20T12:00:00Z" });
  const contacts = [first, withdrawn, "new@example.test"].map(email => ({ email }));
  const suppressed = await getSuppressedContacts(consentDb(rows, { cap: 37 }), contacts);
  assert.deepEqual([...suppressed], [withdrawn]);
  const created = [];
  const lists = {
    getListMembersInfo: async () => ({ members: [], total_items: 0 }),
    getListMember: async () => { throw { status: 404 }; },
    addListMember: async (_, payload) => created.push(payload.email_address),
  };
  await processSubscribers(contacts.filter(x => !suppressed.has(x.email)), { client: { lists }, listId: "fake" });
  assert.deepEqual(created, [first, "new@example.test"]);
});

test("ties prefer withdrawal and latest status is independent of id order", async () => {
  const email = "tie@example.test";
  const rows = [
    { id: 1, email, status: "unsubscribed", recorded_at: "2026-12-26T12:00:00Z" },
    { id: 2, email, status: "subscribed", recorded_at: "2026-12-26T12:00:00Z" },
    { id: 3, email, status: "subscribed", recorded_at: "2026-12-20T12:00:00Z" },
  ];
  assert.deepEqual([...await getSuppressedContacts(consentDb(rows, { cap: 1 }), [{ email }])], [email]);
});

test("incomplete, inconsistent or duplicated consent pages stop before Mailchimp writes", async () => {
  const email = "a@example.test";
  const rows = Array.from({ length: 101 }, (_, i) => ({
    id: i + 1, email, status: "unsubscribed", recorded_at: "2026-12-26T12:00:00Z",
  }));
  for (const options of [{ emptyAt: 100 }, { countAt: 100 }, { duplicateAt: 100 }]) {
    await assert.rejects(getSuppressedContacts(consentDb(rows, options), [{ email }]), /complete local consent history/);
  }
});
