/**
 * Add missing HyperPay status codes to the DB-backed integration_config
 * collection (IntegrationConfig model), for both "hyperpay.nonseamless"
 * and "hyperpay.seamless" keys.
 *
 * This does NOT touch server/controllers/integrationconfig.js (the static
 * config). Instead it writes to the `integrationconfigs` MongoDB collection.
 * base.controller.js#getAcqInfo merges these DB-stored codes on top of the
 * static list at request time, so newly added HyperPay codes appear in the
 * Acquirer Configuration > Status Coding Mapping dropdown without a deploy.
 *
 * Behavior:
 *   - If the IntegrationConfig doc for a key doesn't exist yet, it is
 *     created from the static integrationconfig.js entry first (so title/
 *     credentials/existing statusCodes are preserved), then the new codes
 *     are appended.
 *   - Skips any code already present (matched by `code`).
 *   - Idempotent: safe to re-run any number of times.
 *
 * Usage (from the server/ directory):
 *   node scripts/add-hyperpay-status-codes.js
 */
const mongoose = require("mongoose");
const config = require("../config");
const IntegrationConfig = require("../models/integration_config");
const staticIntegrationConfig = require("../controllers/integrationconfig");

// New HyperPay status codes to ensure exist in the DB config
const NEW_HYPERPAY_STATUS_CODES = [
  { code: "A0000", desc: "Client error" },
  { code: "A0001", desc: "Signature error" },
  { code: "A0002", desc: "Timestamp error" },
  { code: "A0003", desc: "Parameter error" },
  { code: "A0004", desc: "Card no existed" },
  { code: "A0005", desc: "Duplicated request" },
  { code: "A0006", desc: "balance is insufficient" },
  { code: "A0007", desc: "insufficient privileges" },
  { code: "A0008", desc: "You have an incomplete application for the same type of card, please complete it first" },
  { code: "A0009", desc: "Only one card of this type can be applied for" },
  { code: "A0010", desc: "This card does not support recharging" },
  { code: "A0011", desc: "Card application not currently supported" },
  { code: "A0012", desc: "Please use the newest version API" },
  { code: "A0013", desc: "Not support change billing address" },
  { code: "A0014", desc: "There is a currency purchase request that is being processed, and it is not allowed to apply for it again." },
  { code: "A0015", desc: "You have not yet applied for any cards!" },
  { code: "A0016", desc: "This type of card has reached the limit of card issuance. Please contact customer service" },
  { code: "A0017", desc: "Email Duplicate" },
  { code: "A0018", desc: "Phone number Duplicate" },
  { code: "A1000", desc: "Incorrect card number" },
  { code: "A1001", desc: "Incorrect envelope number" },
  { code: "A1002", desc: "This card number has been linked to others" },
  { code: "A1003", desc: "Invalid card number" },
  { code: "A1004", desc: "Card linking type exception" },
  { code: "A1005", desc: "It has been bound successfully and cannot be unbound" },
  { code: "B0000", desc: "Internal error" },
  { code: "B0001", desc: "The system environment is abnormal" },
  { code: "C0000", desc: "Error on 3rd party service" }
];

const TARGET_KEYS = ["hyperpay.nonseamless", "hyperpay.seamless"];

async function run() {
  if (!config.mongoDB) {
    console.error("MONGODB_URI is not configured. Aborting.");
    process.exit(1);
  }

  await mongoose.connect(config.mongoDB);

  for (const key of TARGET_KEYS) {
    let doc = await IntegrationConfig.findOne({ key });

    if (!doc) {
      const staticEntry = staticIntegrationConfig[key];
      if (!staticEntry) {
        console.log(`[SKIP] "${key}" not found in static integrationconfig.js either. Nothing to seed from.`);
        continue;
      }
      doc = await IntegrationConfig.create({ key, ...staticEntry });
    }

    const existingCodes = new Set((doc.statusCodes || []).map((sc) => sc.code));
    const codesToAdd = NEW_HYPERPAY_STATUS_CODES.filter((sc) => !existingCodes.has(sc.code));

    if (codesToAdd.length === 0) {
      continue;
    }

    await IntegrationConfig.updateOne(
      { key },
      { $push: { statusCodes: { $each: codesToAdd } } }
    );

  }

  await mongoose.disconnect();
}

run().catch((err) => {
  console.error("Failed to add HyperPay status codes:", err);
  process.exit(1);
});
