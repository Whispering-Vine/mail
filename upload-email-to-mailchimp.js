const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const csv = require("csv-parser");

const DAY = 24 * 60 * 60 * 1000;

function candidates(rows, { now = Date.now(), since = new Date(now - 7 * DAY).toISOString() } = {}) {
  const cutoff = Date.parse(since);
  if (!Number.isFinite(cutoff) || cutoff > now) throw new Error("Invalid opt-in cutoff.");
  const byEmail = new Map();
  for (const row of rows) {
    const email = String(row.email || "").trim().toLowerCase();
    const date = Date.parse(row.date_opted_in || row.opt_in_date || "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        !Number.isFinite(date) || date < cutoff || date > now) continue;
    if (!byEmail.has(email) || date > byEmail.get(email).date) {
      byEmail.set(email, { email, date, firstName: String(row.first_name || "").trim(),
        lastName: String(row.last_name || "").trim() });
    }
  }
  return [...byEmail.values()];
}

function errorStatus(error) {
  return Number(error.status || error.response?.status || error.response?.statusCode);
}

async function processSubscribers(contacts, { client, listId, dryRun = false }) {
  const totals = { created: 0, existing: 0, failed: 0, wouldCreate: 0 };
  // Check the complete archived member list once so catch-up cannot restore an
  // archived contact. Abort on unknown response rather than guessing.
  const archived = new Set();
  for (let offset = 0;; offset += 1000) {
    const page = await client.lists.getListMembersInfo(listId, { status: "archived", count: 1000, offset });
    if (!Array.isArray(page.members) || !Number.isInteger(page.total_items)) {
      throw new Error("Could not verify archived Mailchimp members.");
    }
    for (const m of page.members) if (m.email_address) archived.add(m.email_address.toLowerCase());
    if (offset + page.members.length >= page.total_items) break;
    if (!page.members.length) throw new Error("Incomplete archived-member lookup.");
  }
  for (const contact of contacts) {
    if (archived.has(contact.email)) { totals.existing++; continue; }
    try {
      const hash = crypto.createHash("md5").update(contact.email).digest("hex");
      try {
        await client.lists.getListMember(listId, hash);
        totals.existing++; // Never overwrite existing status, source, topics or personal info.
        continue;
      } catch (error) {
        if (errorStatus(error) !== 404) throw error;
      }
      if (dryRun) { totals.wouldCreate++; continue; }
      const merge_fields = { MERGE13: "Tock" };
      if (contact.firstName) merge_fields.FNAME = contact.firstName;
      if (contact.lastName) merge_fields.LNAME = contact.lastName;
      // Create only, rather than PUT: a concurrent opt-out or existing member is
      // not overwritten. Mailchimp rejects permanently deleted contacts.
      await client.lists.addListMember(listId, {
        email_address: contact.email, status: "subscribed", merge_fields,
      }, { skip_merge_validation: true });
      totals.created++;
    } catch (error) {
      totals.failed++;
      const body = error.response?.body;
      const title = typeof body?.title === "string" ? body.title.replace(/[^a-zA-Z0-9 _-]/g, "").slice(0, 80) : "unknown";
      const fields = Array.isArray(body?.errors) ? body.errors.map(e => String(e.field || "").replace(/[^a-zA-Z0-9_.-]/g, "").slice(0,60)).join(",") : "";
      console.error(`Mailchimp member operation failed (HTTP ${errorStatus(error) || "unknown"}; ${title}; fields=${fields}).`);
    }
  }
  return totals;
}

// Keep the complete consent lookup separate from Mailchimp writes. PostgREST
// may cap returned rows even when a larger range is requested.
async function getSuppressedContacts(db, contacts) {
  const suppressed = new Set();
  const pageSize = 100;
  for (let i = 0; i < contacts.length; i += 50) {
    const emails = contacts.slice(i, i + 50).map(x => x.email);
    const allowed = new Set(emails);
    const latest = new Map();
    const seen = new Set();
    let expectedCount;
    let offset = 0;
    do {
      const { data, error, count } = await db.from("newsletter_consent")
        .select("id,email,status,recorded_at", { count: "exact" })
        .in("email", emails).order("id", { ascending: true })
        .range(offset, offset + pageSize - 1);
      if (error || !Array.isArray(data) || !Number.isSafeInteger(count) || count < 0 ||
          (expectedCount !== undefined && count !== expectedCount) ||
          offset + data.length > count || data.length > pageSize ||
          (data.length === 0 && offset < count)) {
        throw Error("Could not verify complete local consent history.");
      }
      expectedCount = count;
      for (const row of data) {
        const key = typeof row.email === "string" ? row.email.trim().toLowerCase() : "";
        const date = Date.parse(row.recorded_at);
        if (row.id == null || seen.has(row.id) || !allowed.has(key) ||
            !Number.isFinite(date) || typeof row.status !== "string") {
          throw Error("Could not verify complete local consent history.");
        }
        seen.add(row.id);
        const prior = latest.get(key);
        // A simultaneous withdrawal must win over subscription.
        if (!prior || date > prior.date || (date === prior.date && row.status !== "subscribed")) {
          latest.set(key, { date, status: row.status });
        }
      }
      offset += data.length;
    } while (offset < expectedCount);
    if (seen.size !== expectedCount) throw Error("Could not verify complete local consent history.");
    for (const [email, decision] of latest) if (decision.status !== "subscribed") suppressed.add(email);
  }
  return suppressed;
}

async function main() {
  const client = require("@mailchimp/mailchimp_marketing");
  const { MAILCHIMP_API_KEY: apiKey, MAILCHIMP_SERVER_PREFIX: server, MAILCHIMP_LIST_ID: listId } = process.env;
  if (!apiKey || !server || !listId) throw new Error("Mailchimp configuration is missing.");
  client.setConfig({ apiKey, server });
  const rows = [];
  const stream = fs.createReadStream(path.resolve(__dirname, "email-opt-in.csv"))
    .pipe(csv({ mapHeaders: ({ header }) => header.replace(/^\uFEFF/, "").trim().toLowerCase() }));
  for await (const row of stream) rows.push(row);
  const since = process.env.TOCK_OPT_IN_SINCE || new Date(Date.now() - 7 * DAY).toISOString();
  const contacts = candidates(rows, { since });
  // A guest-directory row is not marketing consent; additionally preserve Vine's
  // own latest explicit subscription status even when a contact is absent in Mailchimp.
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) throw Error("Consent database configuration is missing.");
  const { createClient } = require("@supabase/supabase-js");
  const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
  const suppressed = await getSuppressedContacts(db, contacts);
  const eligible = contacts.filter(x=>!suppressed.has(x.email));
  console.log(`Excluded ${suppressed.size} contacts based on recorded consent.`);
  console.log(`Parsed ${rows.length} opt-in rows; ${contacts.length} unique eligible emails.`);
  const totals = await processSubscribers(eligible, { client, listId, dryRun: process.argv.includes("--dry-run") });
  console.log(JSON.stringify(totals));
  if (totals.failed) process.exitCode = 1;
}

if (require.main === module) main().catch(() => {
  console.error("Mailchimp sync failed; no success reported.");
  process.exitCode = 1;
});
module.exports = { candidates, processSubscribers, getSuppressedContacts };
