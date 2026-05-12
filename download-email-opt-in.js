// download-email-opt-in.js
const fs = require("fs");
const path = require("path");

const DEFAULT_BASE_URL = "https://dashboard.exploretock.com/api";
const DEFAULT_BUILD_NUMBER = "2026-05-08RC12-00";
const AUTH_REQUEST_EXTENSION_ID = 60059;
const EMAIL_EXPORT_REQUEST_EXTENSION_ID = 60343;

loadDotenv(".env");
loadDotenv(".env.local");

function loadDotenv(filename) {
  const file = path.resolve(__dirname, filename);
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
    const index = trimmed.indexOf("=");
    const key = trimmed.slice(0, index).trim();
    let value = trimmed.slice(index + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = value;
  }
}

function arg(name, fallback) {
  const index = process.argv.indexOf(name);
  if (index >= 0 && process.argv[index + 1]) return process.argv[index + 1];
  const prefixed = process.argv.find((item) => item.startsWith(`${name}=`));
  if (prefixed) return prefixed.slice(name.length + 1);
  return fallback;
}

function writeVarint(value) {
  const bytes = [];
  let current = Number(value);
  while (current > 127) {
    bytes.push((current & 0x7f) | 0x80);
    current = Math.floor(current / 128);
  }
  bytes.push(current);
  return Buffer.from(bytes);
}

function writeStringField(fieldNumber, value) {
  const data = Buffer.from(String(value), "utf8");
  return Buffer.concat([
    writeVarint((fieldNumber << 3) | 2),
    writeVarint(data.length),
    data,
  ]);
}

function writeEnumField(fieldNumber, value) {
  return Buffer.concat([
    writeVarint((fieldNumber << 3) | 0),
    writeVarint(value),
  ]);
}

function encodeMessageSet(extensionId, payload) {
  return Buffer.concat([
    writeVarint((extensionId << 3) | 2),
    writeVarint(payload.length),
    payload,
  ]);
}

function encodeAuthRequest(email, password) {
  return encodeMessageSet(
    AUTH_REQUEST_EXTENSION_ID,
    Buffer.concat([
      writeEnumField(1, 1),
      writeStringField(2, email),
      writeStringField(3, password),
    ]),
  );
}

function jwtExpiresAt(token) {
  if (!token || !token.includes(".")) return null;
  try {
    const payload = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const parsed = JSON.parse(Buffer.from(payload, "base64").toString("utf8"));
    return parsed.exp ? parsed.exp * 1000 : null;
  } catch {
    return null;
  }
}

function tokenIsUsable(token) {
  const expiresAt = jwtExpiresAt(token);
  return Boolean(token && (!expiresAt || expiresAt - Date.now() > 5 * 60 * 1000));
}

class TockClient {
  constructor(env = process.env) {
    this.baseUrl = (env.TOCK_BASE_URL || DEFAULT_BASE_URL).replace(/\/$/, "");
    this.token = env.TOCK_AUTH_TOKEN || "";
    this.email = env.TOCK_EMAIL || "";
    this.password = env.TOCK_PASSWORD || "";
    this.businessId = env.TOCK_BUSINESS_ID || "33084";
    this.businessGroupId = env.TOCK_BUSINESS_GROUP_ID || "24698";
    this.fingerprint = env.TOCK_FINGERPRINT || "email-opt-in-sync";
    this.buildNumber = env.TOCK_BUILD_NUMBER || DEFAULT_BUILD_NUMBER;
  }

  async ensureAuth() {
    if (tokenIsUsable(this.token)) return;
    if (!this.email || !this.password) {
      throw new Error(
        "Set TOCK_AUTH_TOKEN, or set TOCK_EMAIL and TOCK_PASSWORD so the script can log in.",
      );
    }

    const response = await fetch(`${this.baseUrl}/dashboard/authenticate/initiate`, {
      method: "POST",
      headers: {
        "content-type": "application/octet-stream",
        accept: "application/octet-stream",
        "x-tock-stream-format": "proto2",
        "x-tock-path": "/login",
        "x-tock-build-number": this.buildNumber,
        "x-tock-fingerprint": this.fingerprint,
      },
      body: encodeAuthRequest(this.email, this.password),
    });

    const body = Buffer.from(await response.arrayBuffer());
    if (!response.ok) {
      throw new Error(`Tock login failed (${response.status}): ${body.toString("utf8")}`);
    }

    const match = body.toString("utf8").match(/eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+/);
    if (!match) throw new Error("Tock login succeeded but no dashboard JWT was found.");
    this.token = match[0];
  }

  protoHeaders(pathname) {
    return {
      accept: "application/octet-stream",
      "content-type": "application/octet-stream",
      "x-tock-stream-format": "proto2",
      "x-tock-path": pathname,
      "x-tock-authorization": this.token,
      "x-tock-fingerprint": this.fingerprint,
      "x-tock-scope": JSON.stringify({
        businessId: String(this.businessId),
        businessGroupId: String(this.businessGroupId),
      }),
      "x-tock-build-number": this.buildNumber,
      origin: "https://dashboard.exploretock.com",
      referer: "https://dashboard.exploretock.com/control-panel/marketing/email-opt-in",
    };
  }

  async fetchEmailOptInCsv() {
    await this.ensureAuth();

    const tokenResponse = await fetch(`${this.baseUrl}/communication/optin/export`, {
      method: "POST",
      headers: this.protoHeaders("/control-panel/marketing/email-opt-in"),
      body: encodeMessageSet(EMAIL_EXPORT_REQUEST_EXTENSION_ID, Buffer.alloc(0)),
    });
    const tokenBody = Buffer.from(await tokenResponse.arrayBuffer());
    if (!tokenResponse.ok) {
      throw new Error(`Tock email opt-in export token failed (${tokenResponse.status}): ${tokenBody.toString("utf8")}`);
    }

    const match = tokenBody.toString("utf8").match(/eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+/);
    if (!match) throw new Error("Tock email opt-in export response did not include an export token.");

    const csvResponse = await fetch(
      `${this.baseUrl}/communication/optin/export?token=${encodeURIComponent(match[0])}`,
      {
        method: "GET",
        headers: {
          accept: "text/csv,*/*",
          "x-tock-path": "/control-panel/marketing/email-opt-in",
          "x-tock-fingerprint": this.fingerprint,
          "x-tock-build-number": this.buildNumber,
          referer: "https://dashboard.exploretock.com/control-panel/marketing/email-opt-in",
        },
      },
    );
    const csv = await csvResponse.text();
    if (!csvResponse.ok) {
      throw new Error(`Tock email opt-in CSV download failed (${csvResponse.status}): ${csv.slice(0, 500)}`);
    }
    return csv;
  }
}

async function main() {
  const outputPath = path.resolve(__dirname, arg("--csv-file", "email-opt-in.csv"));
  const csv = await new TockClient().fetchEmailOptInCsv();
  fs.writeFileSync(outputPath, csv);
  const rowCount = Math.max(0, csv.trim().split(/\r?\n/).length - 1);
  console.log(`Saved ${rowCount} email opt-ins to ${outputPath}`);
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
