// sync-tock-reviews.js
const fs = require("fs");
const path = require("path");

const DEFAULT_BASE_URL = "https://dashboard.exploretock.com/api";
const DEFAULT_TOCK_PATH = "/app/operations/reviews";
const DEFAULT_TABLE = "reviews";
const AUTH_REQUEST_EXTENSION_ID = 60059;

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

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function addDays(date, days) {
  const parsed = new Date(`${date}T00:00:00Z`);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

function assertDate(value, label) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) {
    throw new Error(`${label} must be YYYY-MM-DD, got ${value}`);
  }
  return value;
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

function encodeAuthRequest(email, password) {
  const payload = Buffer.concat([
    writeEnumField(1, 1),
    writeStringField(2, email),
    writeStringField(3, password),
  ]);
  return Buffer.concat([
    writeVarint((AUTH_REQUEST_EXTENSION_ID << 3) | 2),
    writeVarint(payload.length),
    payload,
  ]);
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
      throw new Error(`Tock login failed (${response.status}): ${body.toString("utf8")}`);
    }

    const match = body.toString("utf8").match(/eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+/);
    if (!match) throw new Error("Tock login succeeded but no dashboard JWT was found.");
    this.token = match[0];
  }

  headers() {
    const headers = {
      accept: "*/*",
      "content-type": "application/json",
      "x-tock-path": DEFAULT_TOCK_PATH,
      "x-tock-authorization": this.token,
      "x-tock-scope": JSON.stringify({
        businessId: String(this.businessId),
        businessGroupId: String(this.businessGroupId),
      }),
      origin: "https://dashboard.exploretock.com",
      referer: "https://dashboard.exploretock.com/app/operations/reviews",
    };
    if (this.fingerprint) headers["x-tock-fingerprint"] = this.fingerprint;
    if (this.buildNumber) headers["x-tock-build-number"] = this.buildNumber;
    return headers;
  }

  async fetchReviews({ startDate, endDate, ticketTypeIds, ratings, mustHaveFeedback, serverNames }) {
    await this.ensureAuth();

    const variables = { startDate, endDate };
    if (ticketTypeIds.length) variables.ticketTypeIds = ticketTypeIds;
    if (ratings.length) variables.fivePointStarRatings = ratings;
    if (typeof mustHaveFeedback === "boolean") variables.mustHaveFeedback = mustHaveFeedback;
    if (serverNames.length) variables.serverNames = serverNames;

    const response = await fetch(`${this.baseUrl}/graphql/VisitFeedbackReportRoute`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({
        operationName: "VisitFeedbackReportRoute",
        variables,
        extensions: {},
        query: VISIT_FEEDBACK_QUERY,
      }),
    });

    const text = await response.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`Tock reviews response was not JSON (${response.status}): ${text.slice(0, 500)}`);
    }

    if (!response.ok || json.errors) {
      throw new Error(`Tock reviews query failed (${response.status}): ${JSON.stringify(json.errors || json)}`);
    }

    return json.data.currentBusiness.visitFeedbackReport;
  }
}

const VISIT_FEEDBACK_QUERY = `
query VisitFeedbackReportRoute($startDate: LocalDate!, $endDate: LocalDate!, $ticketTypeIds: [Int!], $fivePointStarRatings: [Int!], $mustHaveFeedback: Boolean, $serverNames: [String!]) {
  currentBusiness {
    id
    name
    currencyCode
    visitFeedbackReport(
      purchaseFilter: {dateRange: {startDate: $startDate, endDate: $endDate}, ticketTypeIds: $ticketTypeIds, visitFilter: {hasFeedback: true, serverNames: $serverNames, feedbackFilter: {fivePointStarRatings: $fivePointStarRatings, mustHaveFeedback: $mustHaveFeedback}}}
    ) {
      feedback {
        id
        rating
        message
        createdAt
        ratingAsFivePointStar
        ratingAsThreePointEmoticon
        visit {
          id
          guest {
            id
            firstName
            lastName
            email
            phone
            phoneCountryCode
            __typename
          }
          serviceDate
          startDateTime
          numberOfPeoplePresent
          servers {
            id
            name
            __typename
          }
          currentPurchase {
            id
            totalPrice
            ticketType {
              id
              name
              __typename
            }
            __typename
          }
          __typename
        }
        __typename
      }
      averageRating
      ratingSummaries {
        rating
        ratingCount
        __typename
      }
      __typename
    }
    __typename
  }
}
`;

function normalizePhone(value) {
  const digits = String(value || "").replace(/\D/g, "");
  return digits ? `+${digits}` : "";
}

function datePart(iso) {
  return String(iso || "").slice(0, 10);
}

function timePart(value) {
  const match = String(value || "").match(/T(\d{2}:\d{2})/);
  return match ? match[1] : "";
}

function mapReview(feedback) {
  const visit = feedback.visit || {};
  const guest = visit.guest || {};
  const purchase = visit.currentPurchase || {};
  const ticketType = purchase.ticketType || {};

  return {
    date: visit.serviceDate || "",
    last_name: guest.lastName || "",
    first_name: guest.firstName || "",
    experience: ticketType.name || "",
    servers: (visit.servers || []).map((server) => server.name).filter(Boolean).join("; "),
    feedback_rating: feedback.ratingAsFivePointStar == null ? "" : String(feedback.ratingAsFivePointStar),
    feedback_message: feedback.message || "",
    total_spent: purchase.totalPrice == null ? "" : String(purchase.totalPrice),
    email: String(guest.email || "").trim().toLowerCase(),
    phone: normalizePhone(guest.phone),
    feedback_date: datePart(feedback.createdAt),
    feedback_time: timePart(feedback.createdAt),
    visit_time: timePart(visit.startDateTime),
    party_size: visit.numberOfPeoplePresent == null ? "" : String(visit.numberOfPeoplePresent),
  };
}

function parseNumberList(value) {
  return String(value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => Number(item))
    .filter((item) => Number.isFinite(item));
}

function parseStringList(value) {
  return String(value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

async function main() {
  const endDate = assertDate(arg("--end-date", process.env.TOCK_REVIEWS_END_DATE || todayIso()), "endDate");
  const startDate = assertDate(
    arg("--start-date", process.env.TOCK_REVIEWS_START_DATE || addDays(endDate, -14)),
    "startDate",
  );

  const table = arg("--table", process.env.SUPABASE_REVIEWS_TABLE || DEFAULT_TABLE);
  const ticketTypeIds = parseNumberList(arg("--ticket-type-ids", process.env.TOCK_REVIEWS_TICKET_TYPE_IDS || ""));
  const ratings = parseNumberList(arg("--ratings", process.env.TOCK_REVIEWS_RATINGS || ""));
  const serverNames = parseStringList(arg("--server-names", process.env.TOCK_REVIEWS_SERVER_NAMES || ""));
  const mustHaveFeedbackValue = arg("--must-have-feedback", process.env.TOCK_REVIEWS_MUST_HAVE_FEEDBACK || "");
  const mustHaveFeedback =
    mustHaveFeedbackValue === "" ? undefined : !["0", "false", "no"].includes(mustHaveFeedbackValue.toLowerCase());

  const report = await new TockClient().fetchReviews({
    startDate,
    endDate,
    ticketTypeIds,
    ratings,
    serverNames,
    mustHaveFeedback,
  });

  const rows = (report.feedback || []).map(mapReview);
  console.log(
    `Fetched ${rows.length} Tock reviews for ${startDate} to ${endDate}. Average rating: ${report.averageRating ?? "n/a"}.`,
  );

  if (flag("--dry-run")) {
    console.log(JSON.stringify({ rows: rows.slice(0, 3), ratingSummaries: report.ratingSummaries }, null, 2));
    return;
  }

  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) {
    throw new Error("SUPABASE_URL and SUPABASE_SERVICE_KEY are required unless using --dry-run.");
  }

  if (!rows.length) {
    console.log("No reviews to upsert.");
    return;
  }

  const { createClient } = require("@supabase/supabase-js");
  const WebSocket = require("ws");
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
    realtime: { transport: WebSocket },
  });

  const { error } = await supabase.from(table).upsert(rows, {
    onConflict: [
      "date",
      "last_name",
      "first_name",
      "experience",
      "servers",
      "feedback_rating",
      "feedback_message",
      "total_spent",
      "email",
      "phone",
      "feedback_date",
      "feedback_time",
      "visit_time",
      "party_size",
    ].join(","),
  });

  if (error) throw error;
  console.log(`Upserted ${rows.length} reviews into Supabase table "${table}".`);
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
