const fs = require("node:fs");
const path = require("node:path");
const csv = require("csv-parser");

// The dashboard CSV has no offset. Keep the source text and use the daily
// runner's UTC convention for the overlapping seven-day selection window.
function optIns(
  rows,
  { now = Date.now(), since = new Date(now - 7 * 86400000).toISOString() } = {},
) {
  const cutoff = Date.parse(since);
  if (!Number.isFinite(cutoff) || cutoff > now) throw Error("Invalid cutoff");
  const unique = new Map();
  let invalidEmail = 0;
  for (const row of rows) {
    const email = String(row.email || "")
      .trim()
      .toLowerCase();
    const stamp = row.date_opted_in || "";
    const iso = stamp.replace(" ", "T") + ".000Z";
    const time = Date.parse(iso);
    if (
      row.inclusion_reason !== "OPT_IN_AT_PURCHASE" ||
      !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(stamp) ||
      !Number.isFinite(time) ||
      new Date(time).toISOString() !== iso
    ) {
      throw Error("Unknown marketing receipt");
    }
    if (time < cutoff || time > now) continue;
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      invalidEmail++;
      continue;
    }
    const old = unique.get(email);
    if (!old || old.date_opted_in < stamp) {
      // Do not send the directory, tags or purchase details to the consent RPC.
      unique.set(email, {
        email,
        first_name: String(row.first_name || "")
          .trim()
          .slice(0, 100),
        last_name: String(row.last_name || "")
          .trim()
          .slice(0, 100),
        date_opted_in: stamp,
        inclusion_reason: row.inclusion_reason,
      });
    }
  }
  return { contacts: [...unique.values()], invalidEmail };
}

async function readMarketingExport(file) {
  const input = fs.createReadStream(file);
  const rows = [];
  let validHeaders = false;
  const parser = csv({
    strict: true,
    maxRowBytes: 1024 * 1024,
    mapHeaders: ({ header }) => {
      const key = header.replace(/^\uFEFF/, "").trim().toLowerCase();
      return key === "opt_in_date" ? "date_opted_in" : key;
    },
  });
  parser.on("headers", (headers) => {
    validHeaders =
      ["email", "date_opted_in", "inclusion_reason"].every((key) =>
        headers.includes(key),
      ) && new Set(headers).size === headers.length;
  });
  input.on("error", (err) => parser.destroy(err));
  for await (const row of input.pipe(parser)) rows.push(row);
  if (!validHeaders || !rows.length) throw Error("Missing marketing export");
  return rows;
}

async function syncOptIns(rows, db, { apply = false, ...window } = {}) {
  const { contacts, invalidEmail } = optIns(rows, window);
  const totals = { created: 0, wouldCreate: 0, existing: 0, withheld: 0 };
  for (let i = 0; i < contacts.length; i += 100) {
    const entries = contacts.slice(i, i + 100);
    const { data, error } = await db.rpc("newsletter_tock_optins", {
      entries,
      preview: !apply,
    });
    let accounted = 0;
    for (const key of Object.keys(totals)) {
      if (error || !Number.isSafeInteger(data?.[key]) || data[key] < 0)
        throw Error("Intake failed");
      accounted += data[key];
      totals[key] += data[key];
    }
    if (
      accounted !== entries.length ||
      (apply ? data.wouldCreate : data.created) !== 0
    )
      throw Error("Incomplete intake");
  }
  return {
    rows: rows.length,
    eligible: contacts.length,
    invalidEmail,
    ...totals,
  };
}

async function main() {
  const {
    SUPABASE_SERVICE_KEY: key,
    SUPABASE_URL: url,
    TOCK_OPT_IN_SINCE: since,
  } = process.env;
  if (!key || !/^https:\/\/[a-z0-9]+\.supabase\.co\/?$/.test(url || ""))
    throw Error("Customers configuration missing");
  const flags = process.argv.slice(2);
  if (
    flags.length > 1 ||
    (flags.length && !["--dry-run", "--apply"].includes(flags[0]))
  )
    throw Error("Invalid arguments");
  const { createClient } = require("@supabase/supabase-js");
  const db = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const rows = await readMarketingExport(
    path.join(__dirname, "email-opt-in.csv"),
  );
  const result = await syncOptIns(rows, db, {
    since: since || undefined,
    apply: flags[0] === "--apply",
  });
  console.log(JSON.stringify(result));
}

if (require.main === module)
  main().catch(() => {
    console.error(
      "Tock marketing export could not be reconciled with Customers.",
    );
    process.exitCode = 1;
  });
module.exports = { optIns, readMarketingExport, syncOptIns };
