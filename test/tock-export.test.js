const test = require("node:test");
const assert = require("node:assert/strict");
const { fetchCsv, readWorkflow, readResult } = require("../tock-export");
function v(n) { const bytes = []; while (n > 127) { bytes.push((n & 127) | 128); n = Math.floor(n / 128); } return Buffer.from([...bytes, n]); }
function b(k, value) { const bytes = Buffer.from(value); return Buffer.concat([v(k * 8 + 2), v(bytes.length), bytes]); }
function n(k, value) { return Buffer.concat([v(k * 8), v(value)]); }
function envelope(ext, val) { return b(60054, b(1, b(1, b(ext, val)))); }
const status = s => envelope(60628, Buffer.concat([b(1,"workflow"), b(2,"run"), n(3,s)]));
const result = envelope(60727, Buffer.concat([b(1,"run"), b(2,b(1,"https://export.example.test/signed.csv"))]));
test("asynchronous Tock export polls the same run and never sends dashboard credentials to the signed download", async () => {
  const responses = [status(0), status(1), result, "email,phone\n"];
  const requests = [];
  const csv = await fetchCsv({
    baseUrl:"https://dashboard.example.test/api", headers:{"x-tock-authorization":"fixture"}, endpoint:"/export/guest-details-tags-csv",
    fetcher:async (url,options) => { requests.push([String(url),options]); return new Response(responses.shift()); },
    wait:async()=>{},
  });
  assert.equal(csv,"email,phone\n");
  assert.equal(requests[0][0],"https://dashboard.example.test/api/export/guest-details-tags-csv");
  assert.equal(requests[2][0],"https://dashboard.example.test/api/async/temporal/workflow/workflow/run/results");
  assert.equal(requests[3][1].headers,undefined);
});
test("reject mismatched export results and malformed workflow",()=>{
  assert.throws(()=>readResult(result,"other"),/match/);
  assert.throws(()=>readWorkflow(Buffer.alloc(0)),/WorkflowInfo/);
});
