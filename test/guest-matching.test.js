const { test } = require("node:test");
const assert = require("node:assert/strict");
const { missingGuests, readGuestKeys, phoneKey } = require("../guest-matching");
const row = (phone, email = "test@example.invalid") => ({ email, phone });

test("a country code alone is missing, not a new phone", () => {
  for (const p of ["", null, " +1 ", "1", "+1;"]) {
    assert.deepEqual(missingGuests([row(p)], [row("+17755550100")]), []);
  }
  assert.deepEqual(missingGuests([row("+1"), row("")], []), [row("")]);
  assert.deepEqual(missingGuests([row("+1", "")], []), []);
});

test("equivalent North American numbers match without rewriting the existing record", () => {
  const primary = row("+17755550100");
  for (const p of ["775-555-0100", "+7755550100", "+117755550100"]) {
    assert.deepEqual(missingGuests([row(p, " TEST@EXAMPLE.INVALID ")], [primary]), []);
  }
  assert.equal(phoneKey("+442079460123"), "442079460123");
  assert.equal(primary.phone, "+17755550100");
});

test("additional phone numbers and different addresses remain distinct", () => {
  const first = row("+17755550100"), second = row("+17755550102");
  const other = row(first.phone, "different@example.invalid");
  assert.deepEqual(missingGuests([row(""),first,second,other],[]),[first,second,other]);
  assert.deepEqual(missingGuests([second,other],[first]),[second,other]);
  assert.deepEqual(missingGuests([first,second],[row("")]),[first,second]);
});

test("read the full directory even with a low page limit and stop on errors", async () => {
  const pages = [{data:[{uuid:"a"}]}, {data:[{uuid:"b"}]}, {data:[]}];
  const cursors = [];
  const client = {from(){return this},select(){return this},order(){return this},
    limit(){return {...pages.shift(),gt(key,val){cursors.push(val);return this}}}};
  assert.equal((await readGuestKeys(client,"guests")).length,2);
  assert.deepEqual(cursors,["a","b"]);
  await assert.rejects(readGuestKeys(client,"guests"), /Cannot check/);
});
