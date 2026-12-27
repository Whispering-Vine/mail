const test = require("node:test");
const assert = require("node:assert/strict");
const { candidates, processSubscribers } = require("../upload-email-to-mailchimp");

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
