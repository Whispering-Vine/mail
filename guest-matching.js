// This is a comparison key only. Never assign a guessed number to a guest.
function phoneKey(value) {
  const digits = String(value || "").split(";")[0].replace(/\D/g, "");
  if (!digits || digits === "1") return "";
  if (/^1{0,2}[2-9]\d{2}[2-9]\d{6}$/.test(digits)) return "1" + digits.slice(-10);
  return digits;
}

function emailKey(value) {
  return String(value || "").trim().toLowerCase();
}

function missingGuests(incoming, existing) {
  const known = new Map();
  function remember(email, phone) {
    if (!known.has(email)) known.set(email, new Set());
    known.get(email).add(phone);
  }
  for (const row of existing) remember(emailKey(row.email), phoneKey(row.phone));

  const missing = [];
  // Prefer rows with a number even if an incomplete row occurs first in the file.
  for (const withPhone of [true, false]) {
    for (const row of incoming) {
      const email = emailKey(row.email);
      const phone = phoneKey(row.phone);
      if (Boolean(phone) !== withPhone || (!email && !phone)) continue;
      const matches = known.get(email);
      if (matches && (!phone || matches.has(phone))) continue;
      remember(email, phone);
      missing.push(phone ? row : { ...row, phone: "" });
    }
  }
  return missing;
}

async function readGuestKeys(client, table) {
  const rows = [];
  let cursor;
  do {
    let query = client.from(table).select("uuid,email,phone").order("uuid").limit(1000);
    if (cursor) query = query.gt("uuid", cursor);
    const { data, error } = await query;
    if (error || !Array.isArray(data)) throw new Error("Cannot check existing guest directory");
    if (!data.length) break;
    const next = data.at(-1).uuid;
    if (!next || (cursor && next <= cursor)) throw new Error("Guest directory pagination stalled");
    cursor = next;
    rows.push(...data);
  } while (true);
  return rows;
}

module.exports = { missingGuests, readGuestKeys, phoneKey };
