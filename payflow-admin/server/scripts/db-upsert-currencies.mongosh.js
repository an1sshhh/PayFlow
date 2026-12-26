// =============================================================================
// DB update: sync the world currencies (ISO 4217) in `currencies` with currencies.json
//
// For each currency in currencies.json, matched on `code` (case-insensitive):
//   - not in the DB                          -> inserted (status: true)
//   - in the DB, name/symbol/decimals differ -> those fields updated
//   - in the DB and identical                -> skipped
// If every currency is already present and identical, nothing is written.
// `status` of existing records is never changed; nothing is ever deleted.
//
// Files:
//   server/scripts/db-upsert-currencies.mongosh.js   (this script)
//   server/database/currencies.json                  (155 currencies: code, name, symbol, decimals)
//
// 1. Dry run: lists what would be inserted/updated, writes nothing:
//      DRY_RUN=1 mongosh "<uri>/<db_name>" db-upsert-currencies.mongosh.js
// 2. Apply:
//      mongosh "<uri>/<db_name>" db-upsert-currencies.mongosh.js
//
// The JSON is looked up in: $CURRENCIES_FILE, ./currencies.json,
// ./server/database/currencies.json, ../database/currencies.json.
// Safe to re-run: a second run finds nothing to do.
//
// The admin server applies the same change by itself on start (startup
// migration "2026-12-15-sync-iso4217-currencies" in
// server/services/startupMigrations.js). Use this script only to apply it
// before deploying, or to re-apply it later by hand.
//
// Inserted documents have the same shape as the existing records:
//   { symbol: "₹", name: "Indian Rupee", decimals: 2, code: "INR", status: true,
//     createdAt, updatedAt }
// =============================================================================

const fs = require("fs");
const dryRun = ["1", "true", "yes"].includes(String(process.env.DRY_RUN || "").toLowerCase());

const candidates = [
  process.env.CURRENCIES_FILE,
  "currencies.json",
  "server/database/currencies.json",
  "../database/currencies.json",
].filter(Boolean);
const file = candidates.find((f) => fs.existsSync(f));
if (!file) {
  print(`ERROR: currencies.json not found (looked in: ${candidates.join(", ")}). Set CURRENCIES_FILE.`);
  quit(1);
}

let list;
try {
  list = JSON.parse(fs.readFileSync(file, "utf8"));
} catch (e) {
  print(`ERROR: cannot read ${file} (${e.message}).`);
  quit(1);
}
if (!Array.isArray(list) || list.length === 0) {
  print(`ERROR: ${file} has no currencies.`);
  quit(1);
}

const norm = (code) => String(code || "").trim().toUpperCase();
const FIELDS = ["name", "symbol", "decimals"];

// Existing records by normalised code. If a code is stored more than once,
// all of its records are checked and updated.
const existing = new Map();
db.currencies.find({}, { code: 1, name: 1, symbol: 1, decimals: 1 }).forEach((doc) => {
  const k = norm(doc.code);
  if (!existing.has(k)) existing.set(k, []);
  existing.get(k).push(doc);
});

const now = new Date();
const toInsert = [];
const toUpdate = []; // { _id, code, set, diff }
const seen = new Set();
let unchanged = 0;

for (const c of list) {
  const code = norm(c.code);
  if (!code || seen.has(code)) continue; // ignore blanks / duplicates in the JSON
  seen.add(code);

  const want = { name: c.name, symbol: c.symbol, decimals: c.decimals };
  const docs = existing.get(code);

  if (!docs) {
    toInsert.push({ ...want, code, status: true, createdAt: now, updatedAt: now });
    continue;
  }

  for (const doc of docs) {
    const set = {};
    const diff = [];
    for (const f of FIELDS) {
      if (want[f] !== undefined && doc[f] !== want[f]) {
        set[f] = want[f];
        diff.push(`${f}: ${JSON.stringify(doc[f])} -> ${JSON.stringify(want[f])}`);
      }
    }
    if (diff.length) toUpdate.push({ _id: doc._id, code, set, diff });
    else unchanged++;
  }
}

print(`Database:            ${db.getName()}`);
print(`currencies.json:     ${file} (${seen.size} currencies)`);
print(`In DB before:        ${db.currencies.countDocuments()} records (${existing.size} distinct codes)`);
print(`Unchanged (skip):    ${unchanged}`);
print(`To insert:           ${toInsert.length}`);
if (toInsert.length) print(`  ${toInsert.map((c) => c.code).join(", ")}`);
print(`To update:           ${toUpdate.length}`);
toUpdate.forEach((u) => print(`  ${u.code} (${u._id}): ${u.diff.join("; ")}`));

if (toInsert.length === 0 && toUpdate.length === 0) {
  print("All currencies already present and up to date. Nothing to do.");
  quit(0);
}
if (dryRun) {
  print("DRY RUN: nothing written.");
  quit(0);
}

const ops = [
  ...toInsert.map((doc) => ({ insertOne: { document: doc } })),
  ...toUpdate.map((u) => ({
    updateOne: { filter: { _id: u._id }, update: { $set: { ...u.set, updatedAt: now } } },
  })),
];
const res = db.currencies.bulkWrite(ops, { ordered: false });

print(`Inserted:            ${res.insertedCount}`);
print(`Updated:             ${res.modifiedCount}`);
print(`Total now:           ${db.currencies.countDocuments()}`);
