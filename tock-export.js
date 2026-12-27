// Current Tock dashboard asynchronous CSV export wire format.
const { setTimeout: sleep } = require("node:timers/promises");

function fields(bytes) {
  let cursor = 0;
  const result = new Map();
  const readInt = () => {
    let value = 0;
    for (let shift = 0; cursor < bytes.length && shift <= 49; shift += 7) {
      const byte = bytes[cursor++];
      value += (byte & 127) * 2 ** shift;
      if (byte < 128) return value;
    }
    throw Error("Invalid Tock export protobuf integer");
  };
  while (cursor < bytes.length) {
    const tag = readInt(), wire = tag % 8, key = Math.floor(tag / 8);
    let value;
    if (wire === 0) value = readInt();
    else {
      const size = wire === 1 ? 8 : wire === 5 ? 4 : wire === 2 ? readInt() : -1;
      if (size < 0 || cursor + size > bytes.length) throw Error("Invalid Tock export protobuf field");
      value = bytes.subarray(cursor, cursor + size);
      cursor += size;
    }
    result.set(key, [...(result.get(key) || []), value]);
  }
  return result;
}
function findExtension(bytes, extension, depth = 0) {
  const decoded = fields(bytes);
  const value = decoded.get(extension)?.[0];
  if (Buffer.isBuffer(value)) return fields(value);
  if (depth >= 4) return null;
  for (const key of [1, 60054]) {
    const part = decoded.get(key)?.[0];
    if (!Buffer.isBuffer(part)) continue;
    try { const found = findExtension(part, extension, depth + 1); if (found) return found; } catch {}
  }
  return null;
}
function readWorkflow(bytes) {
  const data = findExtension(bytes, 60628);
  if (!data) { const describe = (buf, depth=0) => { try { return [...fields(buf)].map(([k,vals])=>[k,vals.map(v=>Buffer.isBuffer(v)?(depth<4?{length:v.length,fields:describe(v,depth+1)}:{length:v.length}):"number")]); } catch { return "opaque"; } }; throw Error("Tock export response did not include WorkflowInfo; structural fields="+JSON.stringify(describe(bytes)).slice(0,2500)); }
  const workflowId = data.get(1)?.[0]?.toString(), runId = data.get(2)?.[0]?.toString();
  const status = data.get(3)?.[0] ?? 0;
  if (!workflowId || !runId || !Number.isInteger(status) || status < 0 || status > 4) throw Error("Invalid Tock workflow metadata");
  return { workflowId, runId, status };
}
function readResult(bytes, runId) {
  const data = findExtension(bytes, 60727);
  if (!data || data.get(1)?.[0]?.toString() !== runId) throw Error("Tock export results did not match the requested workflow");
  const exports = data.get(2) || [];
  if (exports.length !== 1) throw Error("Expected exactly one Tock CSV file");
  const url = new URL(fields(exports[0]).get(1)?.[0]?.toString());
  if (url.protocol !== "https:" || url.username || url.password) throw Error("Invalid export download URL");
  return url;
}
async function fetchCsv({ baseUrl, headers, endpoint, body, fetcher = fetch, wait = sleep }) {
  async function request(path, options) {
    const response = await fetcher(baseUrl + path, { ...options, headers, redirect: "error", signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw Error(`Tock export request failed (HTTP ${response.status}, ${path.split("/").slice(0,3).join("/")})`);
    return Buffer.from(await response.arrayBuffer());
  }
  let info = readWorkflow(await request(endpoint, { method: "POST", ...(body ? { body } : {}) }));
  const { workflowId, runId } = info;
  const path = "/async/temporal/workflow/" + encodeURIComponent(workflowId) + "/" + encodeURIComponent(runId);
  const deadline = Date.now() + 120000;
  while (info.status === 0) {
    if (Date.now() >= deadline) throw Error("Tock export did not finish in two minutes");
    await wait(1500);
    info = readWorkflow(await request(path, { method: "GET" }));
    if (info.workflowId !== workflowId || info.runId !== runId) throw Error("Tock export workflow identity changed");
  }
  if (info.status !== 1) throw Error(`Tock export workflow ended with status ${info.status}`);
  const url = readResult(await request(path + "/results", { method: "GET" }), runId);
  // Signed provider export URL: never forward our dashboard auth to it.
  const response = await fetcher(url, { redirect: "error", signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw Error(`Tock CSV download failed (HTTP ${response.status})`);
  return await response.text();
}
module.exports = { fetchCsv, readWorkflow, readResult };
