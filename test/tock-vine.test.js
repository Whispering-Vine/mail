const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  optIns,
  readMarketingExport,
  syncOptIns,
} = require("../upload-email-to-vine");
const now = Date.parse("2026-12-27T12:00:00Z");
const row = {
  email: " optin@EXAMPLE.invalid ",
  first_name: "Vine",
  date_opted_in: "2026-12-24 09:00:00",
  inclusion_reason: "OPT_IN_AT_PURCHASE",
  tags: "Events",
  business_total_spend: 9,
};

test("only dated marketing receipts qualify, retaining the latest and no guest metadata", () => {
  const entries = [
    row,
    { ...row, first_name: "New", date_opted_in: "2026-12-25 12:00:00" },
    { ...row, email: "" },
    {
      ...row,
      email: "other@example.invalid",
      date_opted_in: "2026-11-22 12:00:00",
    },
    {
      ...row,
      email: "future@example.invalid",
      date_opted_in: "2027-01-01 00:00:00",
    },
  ];
  const data = optIns(entries, { now });
  assert.equal(data.invalidEmail, 1);
  assert.deepEqual(data.contacts, [
    {
      email: "optin@example.invalid",
      first_name: "New",
      last_name: "",
      date_opted_in: "2026-12-25 12:00:00",
      inclusion_reason: "OPT_IN_AT_PURCHASE",
    },
  ]);
  assert.throws(() => optIns(entries, { now, since: "bad" }));
});

test("both Tock export headers produce the same receipt and duplicate date columns fail", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tock-headers-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "marketing.csv");
  for (const field of ["date_opted_in", "opt_in_date", " OPT_IN_DATE "]) {
    fs.writeFileSync(file,
      `first_name,last_name,email,zip_code,tags,inclusion_reason,${field}\r\n` +
      `Vine,,optin@example.invalid,,,OPT_IN_AT_PURCHASE,${row.date_opted_in}\r\n`,
    );
    const rows = await readMarketingExport(file);
    assert.equal(rows[0].date_opted_in, row.date_opted_in);
    assert.equal(Object.hasOwn(rows[0], "opt_in_date"), false);
    assert.deepEqual(optIns(rows, { now }), optIns([row], { now }));
  }
  fs.writeFileSync(file,
    "email,opt_in_date,date_opted_in,inclusion_reason\n" +
    "a@example.invalid,2026-12-23 12:00:00,2026-12-24 12:00:00,OPT_IN_AT_PURCHASE\n",
  );
  await assert.rejects(readMarketingExport(file), /Missing marketing export/);
});

test("rejects guest exports, missing evidence, unknown reasons and invalid dates before an RPC", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tock-fixture-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "fixture.csv");
  fs.writeFileSync(file, "email,phone\ncontact@example.invalid,12345\n");
  await assert.rejects(readMarketingExport(file));
  fs.writeFileSync(
    file,
    "\uFEFFemail,date_opted_in,inclusion_reason\na@example.invalid,2026-12-20 14:00:00,OPT_IN_AT_PURCHASE\n",
  );
  assert.equal((await readMarketingExport(file)).length, 1);
  let count = 0;
  for (const bad of [
    { email: row.email },
    { ...row, inclusion_reason: "OTHER" },
    { ...row, date_opted_in: "2026-02-30 11:00:00" },
  ])
    await assert.rejects(
      syncOptIns(
        [row, bad],
        {
          rpc() {
            count++;
          },
        },
        { now, apply: true },
      ),
    );
  assert.equal(count, 0);
});

test("defaults to preview, bounds writes and requires a complete receipt for each batch", async () => {
  const rows = Array.from({ length: 153 }, (_, i) => ({
    ...row,
    email: i + "@example.invalid",
  }));
  for (const apply of [false, true]) {
    const sizes = [];
    const db = {
      async rpc(name, { entries, preview }) {
        assert.equal(name, "newsletter_tock_optins");
        assert.equal(preview, !apply);
        sizes.push(entries.length);
        return {
          data: {
            existing: 0,
            withheld: 0,
            wouldCreate: preview ? entries.length : 0,
            created: preview ? 0 : entries.length,
          },
        };
      },
    };
    const result = await syncOptIns(
      rows,
      db,
      apply ? { now, apply: true } : { now },
    );
    assert.deepEqual(sizes, [100, 53]);
    assert.equal(result[apply ? "created" : "wouldCreate"], 153);
  }
  for (const response of [
    { error: {} },
    { data: { created: 0, existing: 0, withheld: 0, wouldCreate: 0 } },
    { data: { created: 1, existing: 0, withheld: 0, wouldCreate: 0 } },
  ])
    await assert.rejects(
      syncOptIns([row], { rpc: async () => response }, { now }),
    );
});
