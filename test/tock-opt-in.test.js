const test = require("node:test");
const assert = require("node:assert/strict");
const { candidates, processSubscribers, loadSuppressedEmails } = require("../upload-email-to-mailchimp");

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

function mockConsentDb(rows, { cap = 1000, failAt, emptyAt, changeAt, missingCount = false } = {}) {
  const calls = [];
  return { calls, db: { from(table) {
    assert.equal(table, "newsletter_consent");
    let emails;
    const query = {
      select(fields, options) { assert.equal(options.count, "exact"); return query; },
      in(field, values) { assert.equal(field, "email"); emails = values; return query; },
      order() { return query; },
      async range(from, to) {
        calls.push([from, to]);
        const matching = rows.filter(row => emails.includes(row.email));
        return {
          data: from === emptyAt ? [] : matching.slice(from, Math.min(to + 1, from + cap)),
          error: from === failAt ? { message: "failure" } : null,
          count: missingCount ? null : matching.length + (from === changeAt ? 1 : 0),
        };
      },
    };
    return query;
  } } };
}

const consentContacts = ["frequent", "opted-out", "new"].map(name => ({ email: name + "@example.test" }));
function consentHistory(size) {
  return [
    ...Array.from({ length: size }, (_, i) => ({
      email: consentContacts[0].email, status: "subscribed",
      recorded_at: new Date(Date.UTC(2026, 11, 27) - i * 1000).toISOString(),
    })),
    { email: consentContacts[1].email, status: "unsubscribed", recorded_at: "2026-12-01T00:00:00Z" },
  ];
}

for (const [size, cap] of [[999, 1000], [1000, 1000], [2000, 1000], [1000, 250]]) {
  test("complete consent lookup: " + (size + 1) + " rows, cap " + cap, async () => {
    const { db, calls } = mockConsentDb(consentHistory(size), { cap });
    const suppressed = await loadSuppressedEmails(consentContacts, db);
    assert.deepEqual([...suppressed], [consentContacts[1].email]);
    assert.deepEqual(calls.map(([from]) => from),
      Array.from({ length: Math.ceil((size + 1) / cap) }, (_, i) => i * cap));
    const created = [];
    const lists = {
      getListMembersInfo: async () => ({ members: [], total_items: 0 }),
      getListMember: async () => { throw { status: 404 }; },
      addListMember: async (_, payload) => created.push(payload.email_address),
    };
    await processSubscribers(consentContacts.filter(c => !suppressed.has(c.email)),
      { client: { lists }, listId: "fake" });
    assert.deepEqual(created, [consentContacts[0].email, consentContacts[2].email]);
  });
}

for (const options of [{ failAt: 1000 }, { emptyAt: 1000 }, { changeAt: 1000 }, { missingCount: true }]) {
  test("incomplete consent lookup aborts: " + JSON.stringify(options), async () => {
    const { db } = mockConsentDb(consentHistory(1000), options);
    await assert.rejects(loadSuppressedEmails(consentContacts, db), /consent history/);
  });
}

test("latest consent wins, with opt-out preferred on equal timestamps", async () => {
  const email = consentContacts[1].email;
  const newer = { email, status: "subscribed", recorded_at: "2026-12-02T00:00:00Z" };
  const older = { email, status: "unsubscribed", recorded_at: "2026-12-01T00:00:00Z" };
  const { db } = mockConsentDb([newer, older]);
  assert.equal((await loadSuppressedEmails(consentContacts, db)).size, 0);
  const tied = mockConsentDb([newer, { ...older, recorded_at: newer.recorded_at }]);
  assert.ok((await loadSuppressedEmails(consentContacts, tied.db)).has(email));
});

test("empty consent history permits valid candidates", async () => {
  const { db } = mockConsentDb([]);
  assert.equal((await loadSuppressedEmails(consentContacts, db)).size, 0);
});
