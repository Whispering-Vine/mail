// sync-tock-guests.js
const fs = require("fs");
const path = require("path");

const DEFAULT_BASE_URL = "https://dashboard.exploretock.com/api";
const DEFAULT_TABLE = "guests";
const DEFAULT_SUPABASE_GUEST_COLUMNS = [
  "first_name",
  "last_name",
  "email",
  "phone",
  "address",
  "city",
  "state",
  "country",
  "zip_code",
  "tags",
];
const AUTH_REQUEST_EXTENSION_ID = 60059;
const GUEST_SEARCH_REQUEST_EXTENSION_ID = 60177;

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

function flag(name) {
  return process.argv.includes(name);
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

function encodeGuestExportRequest(matchingString = "") {
  return encodeMessageSet(
    GUEST_SEARCH_REQUEST_EXTENSION_ID,
    writeStringField(3, matchingString),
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
    this.fingerprint = env.TOCK_FINGERPRINT || "";
    this.buildNumber = env.TOCK_BUILD_NUMBER || "";
  }

  async ensureAuth() {
    if (tokenIsUsable(this.token)) return;
    if (!this.email || !this.password) {
      throw new Error(
        "Set TOCK_AUTH_TOKEN, or set TOCK_EMAIL and TOCK_PASSWORD so the script can log in.",
      );
    }

    const headers = {
      "content-type": "application/octet-stream",
      accept: "application/octet-stream",
      "x-tock-stream-format": "proto2",
    };
    if (this.fingerprint) headers["x-tock-fingerprint"] = this.fingerprint;
    if (this.buildNumber) headers["x-tock-build-number"] = this.buildNumber;

    const response = await fetch(`${this.baseUrl}/dashboard/authenticate/initiate`, {
      method: "POST",
      headers,
      body: encodeAuthRequest(this.email, this.password),
    });

    const body = Buffer.from(await response.arrayBuffer());
    if (!response.ok) {
      throw new Error(`Tock login failed (${response.status})`);
    }

    const match = body.toString("utf8").match(/eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+/);
    if (!match) throw new Error("Tock login succeeded but no dashboard JWT was found.");
    this.token = match[0];
  }

  protoHeaders(pathname) {
    const headers = {
      accept: "application/octet-stream",
      "content-type": "application/octet-stream",
      "x-tock-stream-format": "proto2",
      "x-tock-path": pathname,
      "x-tock-authorization": this.token,
      "x-tock-scope": JSON.stringify({
        businessId: String(this.businessId),
        businessGroupId: String(this.businessGroupId),
      }),
      origin: "https://dashboard.exploretock.com",
      referer: "https://dashboard.exploretock.com/app/guests/directory",
    };
    if (this.fingerprint) headers["x-tock-fingerprint"] = this.fingerprint;
    if (this.buildNumber) headers["x-tock-build-number"] = this.buildNumber;
    return headers;
  }

  async fetchGuestCsv({ matchingString = "" } = {}) {
    await this.ensureAuth();

    const tokenResponse = await fetch(`${this.baseUrl}/guest/profile/search/export`, {
      method: "POST",
      headers: this.protoHeaders("/app/guests/directory"),
      body: encodeGuestExportRequest(matchingString),
    });
    const tokenBody = Buffer.from(await tokenResponse.arrayBuffer());
    if (!tokenResponse.ok) {
      throw new Error(`Tock guest export token failed (${tokenResponse.status})`);
    }

    const match = tokenBody.toString("utf8").match(/eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+/);
    if (!match) throw new Error("Tock guest export response did not include an export token.");

    const csvResponse = await fetch(
      `${this.baseUrl}/guest/profile/search/export?token=${encodeURIComponent(match[0])}`,
      {
        method: "GET",
        redirect: "manual",
        headers: {
          accept: "text/csv,*/*",
          "x-tock-path": "/app/guests/directory",
          "x-tock-fingerprint": this.fingerprint,
          "x-tock-build-number": this.buildNumber,
          referer: "https://dashboard.exploretock.com/app/guests/directory",
        },
      },
    );
    const csv = await csvResponse.text();
    if (!csvResponse.ok) {
      throw new Error(`Tock guest CSV download failed (${csvResponse.status}); allow=${csvResponse.headers.get("allow") || "none"}; response-type=${csvResponse.headers.get("content-type") || "none"}; redirect=${csvResponse.headers.has("location")}`);
    }
    return csv;
  }
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let value = "";
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const next = text[i + 1];
    if (quoted) {
      if (char === '"' && next === '"') {
        value += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
      } else {
        value += char;
      }
      continue;
    }

    if (char === '"') quoted = true;
    else if (char === ",") {
      row.push(value);
      value = "";
    } else if (char === "\n") {
      row.push(value);
      rows.push(row);
      row = [];
      value = "";
    } else if (char !== "\r") {
      value += char;
    }
  }
  if (value || row.length) {
    row.push(value);
    rows.push(row);
  }

  const headers = rows.shift() || [];
  return rows
    .filter((item) => item.some((cell) => cell.trim()))
    .map((item) =>
      Object.fromEntries(headers.map((header, index) => [header.trim(), item[index] || ""])),
    );
}

function properCase(str) {
  return String(str || "")
    .split(" ")
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

function normalize(value, key) {
  let str = String(value || "").trim();
  if (key === "email") return str.toLowerCase();
  if (key === "phone") {
    if (str.includes(";")) str = str.split(";")[0];
    const digits = str.replace(/\D/g, "");
    return digits ? `+${digits}` : "";
  }
  if (key === "first_name" || key === "last_name") return properCase(str);
  return str;
}

function normalizeHeader(header) {
  return String(header || "")
    .trim()
    .toLowerCase()
    .replace(/[^\w\s]/g, "")
    .replace(/\s+/g, "_");
}

function normalizeGuestRow(rawRow) {
  const row = {};
  for (const [rawHeader, value] of Object.entries(rawRow)) {
    const key = normalizeHeader(rawHeader);
    row[key] = normalize(value, key);
  }
  return row;
}

function deduplicateGuests(rows) {
  const map = new Map();
  for (const row of rows) {
    const email = normalize(row.email, "email");
    const phone = normalize(row.phone, "phone");
    row.email = email;
    row.phone = phone;
    if (!email && !phone) continue;
    const key = `${email}|${phone}`;
    if (!map.has(key)) map.set(key, row);
  }
  return Array.from(map.values());
}

function parseColumnList(value) {
  return String(value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function pickColumns(row, columns) {
  return Object.fromEntries(columns.map((column) => [column, row[column] || ""]));
}

async function main() {
  const matchingString = arg("--matching-string", process.env.TOCK_GUEST_MATCHING_STRING || "");
  const table = arg("--table", process.env.SUPABASE_GUESTS_TABLE || DEFAULT_TABLE);
  const columns = parseColumnList(process.env.SUPABASE_GUEST_COLUMNS).length
    ? parseColumnList(process.env.SUPABASE_GUEST_COLUMNS)
    : DEFAULT_SUPABASE_GUEST_COLUMNS;
  const csv = await new TockClient().fetchGuestCsv({ matchingString });
  const rows = parseCsv(csv).map(normalizeGuestRow);
  if (!rows.length || !Object.hasOwn(rows[0], "email") || !Object.hasOwn(rows[0], "phone")) {
    throw new Error("Tock guest export is empty or missing the expected contact columns.");
  }
  const guests = deduplicateGuests(rows);
  const supabaseGuests = guests.map((guest) => pickColumns(guest, columns));

  console.log(`Fetched ${guests.length} unique guests from Tock.`);

  if (flag("--write-csv")) {
    const output = path.resolve(__dirname, arg("--csv-file", "guest-directory.csv"));
    fs.writeFileSync(output, csv);
    console.log(`Saved guest CSV to ${output}`);
  }

  if (flag("--dry-run")) {
    console.log(`Dry run: ${guests.length} eligible guest records; no write.`);
    return;
  }

  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) {
    throw new Error("SUPABASE_URL and SUPABASE_SERVICE_KEY are required unless using --dry-run.");
  }

  if (!guests.length) {
    console.log("No guests to upsert.");
    return;
  }

  const { createClient } = require("@supabase/supabase-js");
  const WebSocket = require("ws");
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
    realtime: { transport: WebSocket },
  });

  // Existing guest records may contain staff edits or app-provided customer data.
  // Insert missing exact contact pairs, without replacing existing records.
  let inserted = 0;
  for (let i = 0; i < supabaseGuests.length; i += 250) {
    const { data, error } = await supabase.from(table).upsert(supabaseGuests.slice(i, i + 250), {
      onConflict: "email,phone",
      ignoreDuplicates: true,
    }).select("uuid");
    if (error) throw new Error(`Guest import failed (Supabase ${error.code || "unknown"}) at batch ${Math.floor(i / 250) + 1}`);
    inserted += data.length;
  }
  console.log(`Inserted ${inserted} missing guest records into Supabase; ${guests.length - inserted} existing exact contact pairs preserved.`);
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
