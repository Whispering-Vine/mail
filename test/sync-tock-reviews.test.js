const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const http = require("node:http");
const path = require("node:path");
const test = require("node:test");

const TEST_JWT = [
  "eyJhbGciOiJub25lIn0",
  Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url"),
  "signature",
].join(".");

test("Tock login omits the obsolete x-tock-path header", async () => {
  const requests = [];
  const server = http.createServer((request, response) => {
    requests.push({ url: request.url, headers: request.headers });
    request.resume();
    request.on("end", () => {
      if (request.url === "/dashboard/authenticate/initiate") {
        response.writeHead(200, { "content-type": "application/octet-stream" });
        response.end(`auth:${TEST_JWT}`);
        return;
      }
      if (request.url === "/graphql/VisitFeedbackReportRoute") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({
          data: {
            currentBusiness: {
              visitFeedbackReport: {
                feedback: [],
                averageRating: 5,
                ratingSummaries: [],
              },
            },
          },
        }));
        return;
      }
      response.writeHead(404).end();
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const script = path.resolve(__dirname, "..", "sync-tock-reviews.js");
  const child = spawn(process.execPath, [script, "--start-date", "2026-09-21", "--end-date", "2026-09-27", "--dry-run"], {
    env: {
      ...process.env,
      TOCK_BASE_URL: `http://127.0.0.1:${port}`,
      TOCK_EMAIL: "test@example.com",
      TOCK_PASSWORD: "test-password",
      TOCK_BUSINESS_ID: "33084",
      TOCK_BUSINESS_GROUP_ID: "24698",
    },
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const exitCode = await new Promise((resolve) => child.on("close", resolve));
  server.close();

  assert.equal(exitCode, 0, stderr);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, "/dashboard/authenticate/initiate");
  assert.equal(requests[0].headers["x-tock-path"], undefined);
  assert.equal(requests[1].headers["x-tock-path"], "/app/operations/reviews");
  assert.equal(requests[1].headers["x-tock-authorization"], TEST_JWT);
});
