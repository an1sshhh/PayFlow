const { loadModel, loadAllowedModel } = require("../utils/modelLoader");
const { resolveInside } = require("../utils/safePath");
const { assertModelWriteAccess } = require("../utils/modelPolicy");
const { validatePassword } = require("../utils/passwordPolicy");

function sendPolicyError(res, err) {
    const status = err && (err.status === 403 || err.status === 400) ? err.status : 400;
    return res.status(status).send({ status: false, message: err && err.message ? err.message : 'Not allowed' });
}

/**
 * Generic writes must not set an account password: it would skip the password
 * policy. The user pages use /user_management/create and /base/usercreate.
 */
function assertNoAccountPassword(modelName, data) {
    if (['user_management', 'merchant_login'].includes(modelName) && data && data.password !== undefined) {
        const err = new Error('Password cannot be set through this endpoint');
        err.status = 400;
        throw err;
    }
}
const crypto = require('crypto');
const CryptoJS = require("crypto-js");
const Merchant = require("../models/merchant");
const path = require("path");
const fs = require("fs");
let jwt = require("jsonwebtoken");
let config = require("../config.js");
const countries = require("../models/countries");
const bcrypt = require("bcryptjs");
const integrationconfigCntr = require("./integrationconfig");
const merchant_login_attempts = require("../models/merchant_login_attempts.js");
const orders_model = require("../models/order_model");
const transactionsExportService = require("../services/transactionsExport.service");
const reportTemplateService = require("../services/reportTemplate.service");
const merchant = require("../models/merchant");
const moment = require("moment-timezone");
const reports = require("../models/reports")
const fork = require("child_process").fork;
const mongoose = require("mongoose")
const webhook = require("../models/webhook");
const binlist = require("../models/binlist");
const merchant_bin_mapping = require("../models/merchant_bin_mapping");
const MerchantBinConfig = require("../models/merchant_bin_config");
const {
    spansOverlap,
    BIN_OVERLAP_RANGE_MESSAGE,
    BIN_OVERLAP_SINGLE_MESSAGE,
} = require("../utils/binOverlap");
const webhook_data = require("../models/webhook_data");
const utr_confirmation = require("../models/utr_confirmation");
const exchange_rates = require("../models/exchange_rates");
const smtp_config = require("../models/smtp_config");
const emailTemp = require("../models/email_template");
const nodemailer = require('nodemailer');
const axios = require("axios");
const acquirer = require("../models/acquirer");
const currencies_model = require("../models/currencies");
const subscription_reports = require('../models/subscription_reports');
const EmailSchedulerConfig = require("../models/email_scheduler_config");
const DailyEmailLog = require('../models/daily_email_log');
const WeeklyEmailLog = require('../models/weekly_email_log');
const MonthlyEmailLog = require('../models/monthly_email_log');
const InstantEmailLog = require('../models/instant_email_log');
const GoldenOtpConfiguration = require('../models/golden_otp');
let resendCount = require("../models/resendCount");
let userModel = require("../models/user_management");
let timezonelist = require("../models/countries");
const { encrypt } = require("../services/crypto")
const CronJob = require('../models/cron_job');
const SchedulerJourneyLog = require('../models/scheduler_journey_log');
// Registers the model whose orderId index serves the xlspoints lookups below.
require('../models/xlsPoints');
const terminalModel = require('../models/terminals');
const AdminLogsModel = require('../models/adminLogs');
// ─────────────────────────────────────────────────────────────────────────────
// Order Transaction Report (VP-2766) — Separate from existing Transactions Report
// ─────────────────────────────────────────────────────────────────────────────
const orderTransactionReports = require('../models/order_transaction_reports');
const orderTransactionReportService = require('../services/order_transaction_report.service');

const FunnelReportConfig = require('../models/funnel_report_config');
const { refreshFunnelSchedules } = require('./funnel_report_scheduler.controller');


let _this = this;

function isSitEnvironment() {
    const env = String(config.env || process.env.ENV || process.env.NODE_ENV || '').trim().toUpperCase();
    const goldenOtpEnvs = Array.isArray(config.goldenOtpEnvs)
        ? config.goldenOtpEnvs.map((item) => String(item || '').trim().toUpperCase())
        : [];

    return goldenOtpEnvs.includes(env);
}

async function getGoldenOtpConfig() {
    return GoldenOtpConfiguration.findOne().lean();
}

async function isGoldenOtpMatch(email, otp) {
    if (!isSitEnvironment()) {
        return false;
    }

    const normalizedEmail = String(email || '').trim().toLowerCase();
    if (!normalizedEmail || !otp) {
        return false;
    }

    try {
        const goldenOtpConfig = await getGoldenOtpConfig();
        if (!goldenOtpConfig || !goldenOtpConfig.isEnabled) {
            return false;
        }

        const isEmailAllowed = Array.isArray(goldenOtpConfig.emails)
            && goldenOtpConfig.emails.some((allowedEmail) => String(allowedEmail || '').trim().toLowerCase() === normalizedEmail);
        return isEmailAllowed && String(goldenOtpConfig.otp) === String(otp);
    } catch (error) {
        console.error('Golden OTP lookup failed:', error.message);
        return false;
    }
}

/**
 * Process image fields in data to convert base64 data to Buffer format
 * @param {Object} data - The data object containing potential image fields
 * @param {string} modelName - The model name to determine image field processing
 * @returns {Object} - Processed data with image fields converted to Buffer format
 */
function processImageFields(data, modelName) {
    const processedData = { ...data };

    // Define image fields for different models
    const imageFields = {
        'wallets': ['image'],
        'banks': ['image'],
        'cards': ['image'],
        'upi': ['image']
    };

    const fieldsToProcess = imageFields[modelName] || [];

    fieldsToProcess.forEach(fieldName => {
        if (processedData[fieldName] && typeof processedData[fieldName] === 'object' && processedData[fieldName].data && processedData[fieldName].contentType) {
            try {
                // Convert base64 data to Buffer
                const base64Data = processedData[fieldName].data;
                const buffer = Buffer.from(base64Data, 'base64');

                // Replace the object with properly formatted data
                processedData[fieldName] = {
                    data: buffer,
                    contentType: processedData[fieldName].contentType
                };

                console.log(`Processed image field '${fieldName}' for model '${modelName}'`);
            } catch (error) {
                console.error(`Error processing image field '${fieldName}':`, error);
                // Remove invalid image data
                delete processedData[fieldName];
            }
        }
    });

    return processedData;
}

const timezone = "Asia/Kolkata"

// Audit/activity logs must be immutable — block any generic create/update/delete
// targeting the adminlogs collection regardless of casing.
function isImmutableLogModel(modelName) {
    return typeof modelName === "string" && modelName.toLowerCase() === "adminlogs";
}
module.exports.isImmutableLogModel = isImmutableLogModel;

// Friendly page label the admin SPA stamps on every mutating request
// (header `x-activity-page`; see AuthInterceptor). Preferred for the audit
// module name/label so generic base-CRUD entries read as the page the user
// actually used (e.g. "Role Management") instead of the raw model name
// ("role"). Falls back to the model name when the header is absent
// (server-to-server / scripted writes). Decoded, control-chars stripped, capped.
function activityLabel(req, fallback) {
    try {
        const raw = req && req.headers && req.headers["x-activity-page"];
        if (!raw) return fallback;
        const v = decodeURIComponent(String(raw))
            .replace(/[\u0000-\u001F\u007F]/g, "")
            .trim()
            .slice(0, 120);
        return v || fallback;
    } catch (_e) {
        return fallback;
    }
}
module.exports.activityLabel = activityLabel;

// ── Smart Routing rules ──
// The Smart Routing tab saves the merchant's whole rule list on every change
// (POST /base/create with data.value === 'routing'), so an added, edited or
// deleted rule arrives as the full list with that one rule different.

// A rule's `status` has been saved as a boolean, as the strings 'true'/'false'
// and as a { id, itemName } dropdown value. Only these spellings mean Active;
// the payment page's rule engine reads it as truthy, so a stored 'false'
// string would keep a rule shown as Suspended running.
function isRoutingRuleActive(status) {
    if (status && typeof status === 'object' && 'id' in status) return isRoutingRuleActive(status.id);
    return status === true || status === 'true' || status === 'Active';
}
module.exports.isRoutingRuleActive = isRoutingRuleActive;

/** The rule list with every `status` stored as a plain boolean. */
function normalizeRoutingRules(rules) {
    return rules.map(rule => (rule && typeof rule === 'object'
        ? { ...rule, status: isRoutingRuleActive(rule.status) }
        : rule));
}
module.exports.normalizeRoutingRules = normalizeRoutingRules;

// JSON with object keys sorted, so a rule compares equal however its keys
// happen to be ordered after a round trip through the database.
function stableStringify(value) {
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
    if (value && typeof value === 'object' && !(value instanceof Date)) {
        return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value);
}

const routingRuleNames = rules => rules.map(rule => `"${rule?.name ?? ''}"`).join(', ');

/**
 * What a Smart Routing save did, for the audit log: compares the stored list
 * with the incoming one rule by rule (statuses read as booleans on both sides)
 * and returns the action (Create / Delete / Update), a description naming the
 * rule(s) involved, and only those rules as they were before and after — not
 * the merchant's whole rule list.
 */
function routingRulesAudit(oldRules, newRules) {
    const before = normalizeRoutingRules(Array.isArray(oldRules) ? oldRules : []);
    const after = normalizeRoutingRules(Array.isArray(newRules) ? newRules : []);

    const unmatched = new Map();
    for (const rule of before) {
        const key = stableStringify(rule);
        unmatched.set(key, [...(unmatched.get(key) || []), rule]);
    }
    const added = [];
    for (const rule of after) {
        const same = unmatched.get(stableStringify(rule));
        if (same && same.length) same.pop();
        else added.push(rule);
    }
    const removed = [...unmatched.values()].flat();

    if (added.length && !removed.length) {
        return { action: 'Create', description: `Created smart routing rule ${routingRuleNames(added)}`, before: [], after: added };
    }
    if (removed.length && !added.length) {
        return { action: 'Delete', description: `Deleted smart routing rule ${routingRuleNames(removed)}`, before: removed, after: [] };
    }
    if (!added.length) {
        return { action: 'Update', description: 'Updated smart routing rules', before: [], after: [] };
    }

    let description = `Updated smart routing rule ${routingRuleNames(added)}`;
    if (added.length === 1 && removed.length === 1 && added[0].status !== removed[0].status) {
        const label = active => (active ? 'Active' : 'Suspended');
        description += ` (status: ${label(removed[0].status)} → ${label(added[0].status)})`;
    }
    return { action: 'Update', description, before: removed, after: added };
}
module.exports.routingRulesAudit = routingRulesAudit;

const ROUTING_RULE_NAME_MAX_LENGTH = 50;

/**
 * Rule Name checks for the rules a save adds or changes (the same checks as
 * the Smart Routing form): required, letters / numbers / single spaces /
 * - and _ only with at least one letter or number, no space at either end, at most 50 characters, and not used
 * by another rule of the merchant (case and spacing ignored). Rules the save
 * leaves untouched are not re-checked, so an older rule can still be deleted.
 */
function validateRoutingRuleNames(changedRules, allRules) {
    const comparable = name => String(name ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
    for (const rule of changedRules) {
        const name = String(rule?.name ?? '');
        if (!name.trim()) return 'Rule Name is required';
        if (/^\s|\s$/.test(name)) return 'Rule Name cannot start or end with a space';
        if (!/^[A-Za-z0-9 _-]+$/.test(name)) {
            return 'Rule Name can contain only letters, numbers, spaces, hyphens (-) and underscores (_)';
        }
        if (!/[A-Za-z0-9]/.test(name)) return 'Rule Name must contain at least one letter or number';
        if (/ {2,}/.test(name)) return 'Rule Name can have only a single space between words';
        if (name.length > ROUTING_RULE_NAME_MAX_LENGTH) {
            return `Rule Name cannot be longer than ${ROUTING_RULE_NAME_MAX_LENGTH} characters`;
        }
        const sameName = allRules.filter(other => comparable(other?.name) === comparable(name));
        if (sameName.length > 1) return `A rule named "${name}" already exists. Please use a different Rule Name.`;
    }
    return null;
}
module.exports.validateRoutingRuleNames = validateRoutingRuleNames;

/**
 * Validate a Manage BIN Range save (Velocity & Monitoring → Manage Bin Range)
 * before anything is persisted.
 *
 * For merchants with use_new_bin_config enabled, rejects a rule when any BIN it
 * covers is already configured for this merchant, whether the existing rule is a
 * single BIN or a range. Spans the request is itself replacing (the edit case)
 * are excluded so editing a rule in place does not collide with its own values.
 *
 * Merchants on the legacy flow only get the presence/format checks below.
 *
 * @returns {Promise<string|null>} The validation message, or null when the save is allowed.
 */
async function validateBinRangeUpdate(processedData, oldDoc) {
    const updatedata = processedData.updatedata;

    if (!updatedata.from || !String(updatedata.from).trim()) {
        return "'From' field is required and cannot be empty.";
    }
    if (!updatedata.to || !String(updatedata.to).trim()) {
        return "'To' field is required and cannot be empty.";
    }

    const binFromStr = String(updatedata.from).trim();
    const binToStr = String(updatedata.to).trim();
    const binFrom = Number(binFromStr);
    const binTo = Number(binToStr);

    if (!Number.isFinite(binFrom) || !Number.isFinite(binTo)) {
        return 'BIN From and To must be numeric.';
    }
    // Same format rules as the Add/Edit forms and BIN Configuration
    if (!/^\d{6,12}$/.test(binFromStr) || !/^\d{6,12}$/.test(binToStr)) {
        return 'BIN From and To must be 6 to 12 digits.';
    }
    if (binFromStr.startsWith('0') || binToStr.startsWith('0')) {
        return 'BIN From and To cannot start with 0.';
    }
    if (binFromStr.length !== binToStr.length) {
        return 'BIN From and To must have the same number of digits.';
    }
    if (binFrom > binTo) {
        return "'To' must be greater than or equal to 'From'.";
    }

    // The "no BIN twice" rule is part of the new BIN config flow. Merchants still
    // on the legacy flow keep their previous behaviour and are not blocked here.
    if (oldDoc?.use_new_bin_config !== true) {
        return null;
    }

    // Overlap is validated against the merchant's user-visible list
    // (monitoring.restrictbinrange) as this request will persist it — the same
    // source the client checks. The merchant_bin_config collection is intentionally
    // NOT consulted here: stale rows left there by an out-of-sync delete would
    // otherwise block BINs the merchant no longer has, producing a phantom
    // "BIN already exists" error on Add.
    //
    // The incoming array already has the rule being added/edited in place (and the
    // replaced entry removed), so exactly one entry with the saved span is the rule
    // itself and is skipped. Any other entry overlapping the span — including a
    // second entry with the very same span — is a duplicate.
    const newRanges = processedData.monitoring?.restrictbinrange;
    if (!Array.isArray(newRanges)) {
        return null;
    }

    let selfSkipped = false;
    for (const item of newRanges) {
        const itemFrom = Number(item.from);
        const itemTo = Number(item.to);
        if (!Number.isFinite(itemFrom) || !Number.isFinite(itemTo)) {
            continue;
        }
        if (!selfSkipped && itemFrom === binFrom && itemTo === binTo) {
            selfSkipped = true;
            continue;
        }
        if (spansOverlap(binFrom, binTo, itemFrom, itemTo)) {
            return itemFrom === itemTo
                ? BIN_OVERLAP_SINGLE_MESSAGE
                : BIN_OVERLAP_RANGE_MESSAGE;
        }
    }

    return null;
}

/**
 * Dual-write to merchantBinConfig collection.
 * Only writes if merchant.use_new_bin_config === true.
 * This runs silently — errors are logged but do NOT block the primary flow.
 */
async function dualWriteToBinConfig(merchantDoc, updatedata, req) {
    try {
        // Always sync to merchantBinConfig — it is the primary source of truth
        // for Masters → BIN Configuration regardless of the use_new_bin_config flag.
        const merchantId = merchantDoc._id;
        const binFrom = Number(updatedata.from);
        const binTo = Number(updatedata.to);
        const isSingleBin = (binFrom === binTo);

        // Map status: boolean true/false (from Velocity page) or string 'active'/'blocked'/'inactive'
        // (from BIN Config page) → canonical enum value
        let status;
        if (typeof updatedata.status === 'boolean') {
            status = updatedata.status ? 'active' : 'blocked';
        } else if (['active', 'blocked', 'inactive'].includes(updatedata.status)) {
            status = updatedata.status;
        } else {
            status = 'blocked'; // safe default
        }

        const configData = {
            merchant_id: merchantId,
            is_global: false,
            bin_type: isSingleBin ? 'single' : 'range',
            bin_value: isSingleBin ? binFrom : null,
            bin_from: isSingleBin ? null : binFrom,
            bin_to: isSingleBin ? null : binTo,
            status: status,
            card_type: updatedata.cardType || null,
            brand: updatedata.type || null,
            scheme: updatedata.scheme || null,
            bank: null,
            description: updatedata.description || null,
            dynamic_descriptor_support_bin: updatedata.dynamic_descriptor_support_bin === true,
            created_by: req.user?.first_name || req.user?.email || null,
            updated_by: null,
        };

        // If this is an edit (BIN values changed), find and remove the old entry.
        // Compare old monitoring (from merchantDoc — fetched AFTER the main update) 
        // with the new monitoring to detect edits.
        // NOTE: merchantDoc is findMid which is fetched AFTER findByIdAndUpdate,
        // so it already has the new array. We need to use oldDoc passed via req.__oldDoc.
        const oldMonitoring = req.__oldMonitoring || [];
        const newMonitoring = merchantDoc.monitoring?.restrictbinrange || [];

        // Find entries in old monitoring that are NOT in new monitoring (edited/removed)
        for (const oldItem of oldMonitoring) {
            const stillExists = newMonitoring.some(
                newItem => String(newItem.from) === String(oldItem.from) && String(newItem.to) === String(oldItem.to)
            );
            if (!stillExists) {
                // This old entry was replaced — remove it from merchantBinConfig
                const oldFrom = Number(oldItem.from);
                const oldTo = Number(oldItem.to);
                const wasOldSingle = (oldFrom === oldTo);

                if (wasOldSingle) {
                    await MerchantBinConfig.deleteOne({ merchant_id: merchantId, bin_type: 'single', bin_value: oldFrom });
                } else {
                    await MerchantBinConfig.deleteOne({ merchant_id: merchantId, bin_type: 'range', bin_from: oldFrom, bin_to: oldTo });
                }
                console.log(`[DualWrite] Removed old entry for merchant ${merchantId}, BIN ${oldFrom}-${oldTo} (edited)`);
            }
        }

        // Now upsert the new/updated entry
        if (isSingleBin) {
            await MerchantBinConfig.findOneAndUpdate(
                { merchant_id: merchantId, bin_type: 'single', bin_value: binFrom },
                { $set: configData },
                { upsert: true, new: true }
            );
        } else {
            await MerchantBinConfig.findOneAndUpdate(
                { merchant_id: merchantId, bin_type: 'range', bin_from: binFrom, bin_to: binTo },
                { $set: configData },
                { upsert: true, new: true }
            );
        }

        console.log(`[DualWrite] merchantBinConfig written for merchant ${merchantId}, BIN ${binFrom}-${binTo}`);
    } catch (err) {
        // Log but do NOT throw — primary flow must not be affected
        console.error('[DualWrite] Error writing to merchantBinConfig:', err?.message || err);
    }
}

/**
 * Dual-delete from merchantBinConfig collection.
 * Only deletes if merchant.use_new_bin_config === true.
 * Runs silently — errors are logged but do NOT block the primary flow.
 */
async function dualDeleteFromBinConfig(merchantDoc, deleteBinData) {
    try {
        // Always sync — merchantBinConfig must stay in sync regardless of use_new_bin_config flag.
        const merchantId = merchantDoc._id;
        const digits = Number(deleteBinData.digits);
        const digitsTo = deleteBinData.digitsTo ? Number(deleteBinData.digitsTo) : null;

        let deleted = null;

        // If digitsTo is provided and equals digits, it's a single BIN
        // If digitsTo is provided and different from digits, it's a range
        // If digitsTo is not provided, try both (backward compatibility)
        if (digitsTo !== null && digitsTo === digits) {
            // Single BIN — match by merchant_id + bin_value
            deleted = await MerchantBinConfig.findOneAndDelete({
                merchant_id: merchantId,
                bin_type: 'single',
                bin_value: digits,
            });
        } else if (digitsTo !== null && digitsTo !== digits) {
            // Range BIN — match by merchant_id + bin_from + bin_to
            deleted = await MerchantBinConfig.findOneAndDelete({
                merchant_id: merchantId,
                bin_type: 'range',
                bin_from: digits,
                bin_to: digitsTo,
            });
        }

        // Fallback: if digitsTo not provided or exact match not found, try both patterns
        if (!deleted) {
            deleted = await MerchantBinConfig.findOneAndDelete({
                merchant_id: merchantId,
                bin_type: 'single',
                bin_value: digits,
            });
        }
        if (!deleted) {
            await MerchantBinConfig.findOneAndDelete({
                merchant_id: merchantId,
                bin_type: 'range',
                bin_from: digits,
            });
        }

        console.log(`[DualWrite] merchantBinConfig deleted for merchant ${merchantId}, BIN ${digits}${digitsTo ? '-' + digitsTo : ''}`);
    } catch (err) {
        console.error('[DualWrite] Error deleting from merchantBinConfig:', err.message);
    }
}

module.exports.create1 = async function (req, res) {
    res.send(true)
}

// VP-3288 — Business Logic Flow: TDR/fee amounts must never be negative and must
// stay within a sane business range. This walks any nested services
// object (creditcards, debitcards, upis, banks.methods, wallets.methods, etc.) and
// validates every TDR/fee-related field regardless of how deeply it's nested.
const TDR_FIELD_PATTERN = /^(above|below|abovecharge|belowcharge|fixedfees|gst|percentfees)$/i;
const TDR_MAX_PERCENT = 100; // gst/percent-based fields are bounded 0-100
const TDR_MAX_AMOUNT = 1000000; // sanity cap for fixed amounts / thresholds

function validateTdrFees(node, path = '') {
    if (!node || typeof node !== 'object') return null;
    for (const key of Object.keys(node)) {
        const value = node[key];
        const fullPath = path ? `${path}.${key}` : key;

        if (value && typeof value === 'object' && !Array.isArray(value)) {
            const nestedError = validateTdrFees(value, fullPath);
            if (nestedError) return nestedError;
            continue;
        }

        if (TDR_FIELD_PATTERN.test(key)) {
            if (value === '' || value === null || value === undefined) continue;
            const num = Number(value);
            if (Number.isNaN(num)) {
                return `${fullPath} must be a valid number`;
            }
            if (num < 0) {
                return `${fullPath} cannot be negative`;
            }
            const cap = /^gst$/i.test(key) ? TDR_MAX_PERCENT : TDR_MAX_AMOUNT;
            if (num > cap) {
                return `${fullPath} exceeds the maximum allowed value of ${cap}`;
            }
        }
    }
    return null;
}
module.exports.validateTdrFees = validateTdrFees;

module.exports.create = async function (req, res) { //NOSONAR

    try {
        const { model: modelName, data } = req.body;
        if (!modelName || !data) return res.send({ status: false });

        // Activity logs are immutable — never allow create/update through the generic endpoint.
        if (isImmutableLogModel(modelName)) {
            return res.error({ status: false, message: "Activity logs are immutable and cannot be modified" });
        }

        // VP-3288 — Reject negative/out-of-range TDR amounts before they ever reach
        // the DB, regardless of what the frontend sent (defends against Burp/Postman
        // tampering of the raw request).
        if (modelName === 'merchant') {
            const tdrError = validateTdrFees(data.services);
            if (tdrError) {
                return res.badRequest(`Invalid TDR configuration: ${tdrError}`);
            }
        }

        let model;
        try {
            model = loadModel(modelName);
            await assertModelWriteAccess(req, modelName);
            assertNoAccountPassword(modelName, data);
        } catch (policyErr) {
            return sendPolicyError(res, policyErr);
        }

        // Process image fields before saving
        const processedData = processImageFields(data, modelName);

        // Update existing document
        if (processedData._id) {
            // Fetch old document BEFORE update to capture original values for diffing
            const oldDoc = await model.findById(processedData._id).lean();

            // ── Smart Routing: store statuses as booleans and check the names
            // of the rules this save adds or changes, BEFORE writing ──
            let routingAudit = null;
            if (modelName === 'merchant' && processedData.value === 'routing' && Array.isArray(processedData.rules)) {
                processedData.rules = normalizeRoutingRules(processedData.rules);
                routingAudit = routingRulesAudit(oldDoc?.rules, processedData.rules);
                const nameError = validateRoutingRuleNames(routingAudit.after, processedData.rules);
                if (nameError) {
                    return res.badRequest(nameError);
                }
            }

            // ── Manage BIN Range: validate BEFORE writing ──
            // These checks must run ahead of findByIdAndUpdate, otherwise a rejected
            // rule is still persisted into merchant.monitoring.restrictbinrange.
            if (modelName === 'merchant' && processedData.updatedata) {
                const binError = await validateBinRangeUpdate(processedData, oldDoc);
                if (binError) {
                    return res.badRequest(binError);
                }
            }

            const updated = await model.findByIdAndUpdate(processedData._id, processedData, { new: true });

            // Stash old monitoring.restrictbinrange for dual-write edit detection
            if (modelName === 'merchant' && oldDoc?.monitoring?.restrictbinrange) {
                req.__oldMonitoring = oldDoc.monitoring.restrictbinrange;
            }

            // ── Determine the correct action for BIN Configuration operations ──
            // BIN Config calls go through the generic /api/base/create endpoint but
            // the actual operation (Create/Update/Delete) depends on the request body.
            let auditDescription = null;
            if (modelName === 'merchant') {
                if (req.body.deleteBinData) {
                    // BIN was deleted from the merchant's restrictbinrange array
                    req.body.action = 'Delete';
                } else if (req.body.data && req.body.data.updatedata) {
                    // BIN was created or updated — check if the BIN already existed
                    const updatedata = req.body.data.updatedata;
                    const existingRanges = oldDoc?.monitoring?.restrictbinrange || [];
                    const binExists = existingRanges.some(
                        item => String(item.from) === String(updatedata.from)
                    );
                    req.body.action = binExists ? 'Update' : 'Create';
                } else if (routingAudit) {
                    // Smart Routing rules: an add/edit/delete is sent as the whole list
                    req.body.action = routingAudit.action;
                    auditDescription = routingAudit.description;
                } else if (req.body.data && req.body.data.value) {
                    // Velocity & Monitoring updates (velocity, manage_bin_range, etc.)
                    // Preserve an explicit Delete action sent by the client (e.g. Smart Routing
                    // Rule deletion, which posts value:"routing"); otherwise treat as an update.
                    req.body.action = req.body.action === 'Delete' ? 'Delete' : 'Update';
                }
            }

            // Get the document instance for logging if it has the logs method
            if (updated && typeof updated.logs === 'function') {
                // Manually set _original and _diff since findByIdAndUpdate bypasses Mongoose hooks
                updated._original = oldDoc || {};
                updated.newDocData = processedData;
                updated._diff = (function findUnmatchedData(obj1, obj2) {
                    const beforeValues = {};
                    const afterValues = {};
                    for (const key in obj2) {
                        if (!(key in obj1)) {
                            afterValues[key] = obj2[key];
                        } else if (JSON.stringify(obj1[key]) !== JSON.stringify(obj2[key])) {
                            beforeValues[key] = obj1[key];
                            afterValues[key] = obj2[key];
                        }
                    }
                    return { before: beforeValues, after: afterValues };
                })(updated._original, processedData);
                if (routingAudit) {
                    // Only the rule(s) this save touched, not the whole list
                    updated._diff = { before: { rules: routingAudit.before }, after: { rules: routingAudit.after } };
                }

                // Build action description based on the type of update
                let action_description = `Updated ${modelName}`;
                if (req.body.data && req.body.data.value === 'velocity') {
                    action_description = 'Updated Velocity & Monitoring settings';
                } else if (req.body.data && (req.body.data.value === 'manage_bin_range' || req.body.data.updatedata)) {
                    action_description = 'Updated Manage BIN Range';
                }

                updated.logs({
                    req,
                    module_name: activityLabel(req, modelName),
                    module_label: activityLabel(req, modelName),
                    action: req.body.action || (oldDoc ? "Update" : "Create"),
                    action_description: auditDescription || `${oldDoc ? "Updated" : "Created"} ${modelName}`,
                    created_by_id: req.user?.id || "",
                    created_by_name: req.user?.first_name || "",
                    user_role: req.user?.role || ""
                }).catch(err => console.error("Update audit log failed:", err.message));
            }

            // Merchant acquirer mapping email
            if (
                modelName === "merchant" &&
                processedData.value === "acq_mapping" &&
                ["manual", "both"].includes(processedData.allow_acq_mail)
            ) {
                const merchantData = await model.findById(processedData._id, { createdAt: 1, email: 1, name: 1, updatedAt: 1 });
                const acqNewList = processedData.change_acquirer || [];
                const idsToFind = acqNewList.map(item => item.name);
                const results = await acquirer.find({ _id: { $in: idsToFind } }, { name: 1 });
                const enrichedData = acqNewList.map(item => ({
                    ...item,
                    title: (results.find(doc => doc._id == item.name) || {}).name || null
                }));
                const date = new Date(merchantData.updatedAt);
                const formattedDate = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`;
                const emailData = {
                    acq_data: enrichedData.map(item => item.title),
                    timestamp: formattedDate,
                    Full_name: merchantData.name
                };
                await _this.sendEmail('ACQ_SWITCH', merchantData.email, emailData);

            } if (modelName === "merchant" && req.body.deleteBinData) {

                const findMid = await Merchant
                    .findOne({ _id: req.body.data._id })
                    .lean();

                const exists = await binlist
                    .findOne({ digits: req.body.deleteBinData.digits })
                    .lean();

                if (exists?._id) {
                    await merchant_bin_mapping.findOneAndUpdate(
                        { merchant_id: findMid._id },
                        {
                            $pull: {
                                allowed_list: exists._id,
                                blocked_list: exists._id
                            }
                        },
                        { new: true }
                    );
                }

                // ── Dual-write: remove from merchantBinConfig (if flag enabled) ──
                // This must run regardless of whether a binlist entry exists,
                // because BIN rules created via Masters → BIN Configuration are stored
                // directly in merchantBinConfig without a corresponding binlist entry.
                await dualDeleteFromBinConfig(findMid, req.body.deleteBinData);
            }

            if (modelName === "merchant" && req.body.data.updatedata) {
                const updatedata = req.body.data.updatedata;

                // Presence, format and BIN-overlap validation already ran in
                // validateBinRangeUpdate() before the document was written.
                const findMid = await Merchant.findOne({ _id: req.body.data._id }).lean();

                const exists = await binlist.findOne({ digits: updatedata.from }).lean();

                // Legacy binlist only supports Boolean status. Map 'inactive' → false (treated as blocked).
                // The 'inactive' state is preserved in merchantBinConfig via dualWriteToBinConfig.
                const legacyStatus = updatedata.status === true;

                if (exists?._id) {

                    let updateQuery = {};

                    if (legacyStatus) {
                        updateQuery = {
                            $addToSet: { allowed_list: exists._id },
                            $pull: { blocked_list: exists._id }
                        };

                    } else {
                        updateQuery = {
                            $addToSet: { blocked_list: exists._id },
                            $pull: { allowed_list: exists._id }
                        };
                    }
                    const binlistData = {
                        digits: updatedata.from,
                        card_type: updatedata.cardType || null,
                        status: legacyStatus,
                        scheme: updatedata.scheme || null,
                        type: updatedata.type || null,
                    }
                    await binlist.findOneAndUpdate(
                        { _id: exists._id },
                        binlistData,
                        { new: true }
                    );

                    await merchant_bin_mapping.findOneAndUpdate(
                        { merchant_id: findMid._id },
                        updateQuery,
                        { new: true, upsert: true }
                    );

                    // ── Dual-write to merchantBinConfig ──
                    await dualWriteToBinConfig(findMid, updatedata, req);

                    return res.success(updated);
                }
                const formatedData = {
                    digits: updatedata.from,
                    card_type: updatedata.cardType || null,
                    status: legacyStatus,
                    scheme: updatedata.scheme || null,
                    type: updatedata.type || null,
                }

                try {
                    const binData = await new binlist(formatedData).save();

                    if (binData && binData._id) {
                        let updateQuery = {};

                        if (legacyStatus) {
                            updateQuery = {
                                $addToSet: { allowed_list: binData._id },
                                $pull: { blocked_list: binData._id }
                            };
                        } else {
                            updateQuery = {
                                $addToSet: { blocked_list: binData._id },
                                $pull: { allowed_list: binData._id }
                            };
                        }

                        await merchant_bin_mapping.findOneAndUpdate(
                            { merchant_id: findMid._id },
                            updateQuery,
                            { new: true, upsert: true }
                        );
                    }
                } catch (binlistErr) {
                    // E11000 duplicate key or other binlist error — log but do not block.
                    // merchantBinConfig must still be updated below.
                    console.warn('[BinConfig] binlist save skipped (likely duplicate digits):', binlistErr.message);
                }

                // ── Always dual-write to merchantBinConfig regardless of binlist outcome ──
                await dualWriteToBinConfig(findMid, updatedata, req);

            }


            return res.success(updated);
        }
        // Create new document
      
        if (modelName === 'acquirer' && data.basecurrency !== undefined) {
            if (data.basecurrency && typeof data.basecurrency === 'object') {
                data.basecurrency = data.basecurrency.id || data.basecurrency.itemName || '';
            }
            if (typeof data.basecurrency !== 'string' || !data.basecurrency.trim()) {
                return res.badRequest('Base currency is required and must be a valid currency code');
            }
        }

        const created = await new model(data).save();

        // Log new-record creation for any model that supports audit logging.
        if (created && typeof created.logs === 'function') {
            // New roles are logged as "Role Assignment" rather than the generic
            // "Create" so the activity log reads as the actual admin action taken.
            const createAction = modelName === 'role' ? "Role Assignment" : "Create";
            created._original = {};
            created.newDocData = created.toObject();
            created._diff = { before: {}, after: created.toObject() };
            created.logs({
                req,
                module_name: activityLabel(req, modelName),
                module_label: activityLabel(req, modelName),
                action: createAction,
                action_description: `${createAction} — ${modelName}`,
                created_by_id: req.user?.id || "",
                created_by_name: req.user?.first_name || "",
                user_role: req.user?.role || ""
            }).catch(err => console.error("Create audit log failed:", err.message));
        }

        return res.success(created);
    } catch (e) { //NOSONAR
        console.error("create error:", e);
        res.error({ status: false, err: e.message });
    }
};

module.exports.delete = async function (req, res) {
    try {
        const { model: modelName, id } = req.body;

        if (!modelName || !id) {
            return res.error({ status: false, message: "Model name and ID are required" });
        }

        // Validate model name to prevent directory traversal
        if (!/^\w\w*$/.test(modelName)) {
            return res.error({ status: false, message: "Invalid model name format" });
        }

        // Activity logs are immutable — never allow deletion through the generic endpoint.
        if (isImmutableLogModel(modelName)) {
            return res.error({ status: false, message: "Activity logs are immutable and cannot be deleted" });
        }

        let model;
        try {
            model = loadModel(modelName);
        } catch (error) { //NOSONAR
            console.error(`Model not found: ${modelName}`, error.message);
            return res.error({ status: false, message: `Model '${modelName}' not found` });
        }
        try {
            await assertModelWriteAccess(req, modelName);
        } catch (policyErr) {
            return sendPolicyError(res, policyErr);
        }

        // Check if record exists
        const existingRecord = await model.findById(id);
        if (!existingRecord) {
            return res.error({ status: false, message: "Record not found" });
        }

        // Log the deletion before actually deleting (since we won't have the record afterwards)
        const deletionLog = {
            req,
            module_name: activityLabel(req, modelName),
            module_label: activityLabel(req, modelName),
            action: "Delete",
            action_description: `Deleted ${modelName}`,
            created_by_id: req.user?.id || "",
            created_by_name: req.user?.first_name || "",
            user_role: req.user?.role || "",
            record_id: id,
            deleted_data: existingRecord
        };

        // Perform hard delete - actually remove from database
        const deleteResult = await model.findByIdAndDelete(id);

        if (!deleteResult) {
            return res.error({ status: false, message: "Failed to delete record" });
        }

        // Log the deletion if the model supports logging
        if (existingRecord.logs && typeof existingRecord.logs === 'function') {
            existingRecord.logs(deletionLog).catch(err => console.error("Delete audit log failed:", err.message));
        }

        return res.success({
            status: true,
            message: "Record deleted successfully",
            data: deleteResult
        });

    } catch (e) { //NOSONAR
        console.error("delete error:", e);
        res.error({ status: false, err: e.message });
    }
};



// Collections whose image fields the admin UI previews (common-edit entityType,
// payment-method pages, business types).
const IMAGE_PREVIEW_MODELS = ['businesstypes', 'wallets', 'binsmapping', 'banks', 'cards', 'upi'];

module.exports.readimageFromDB = async function (req, res) {
    let model;
    try {
        if (!/^[A-Za-z0-9_]{1,64}$/.test(req.params.name) || !mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(400).send("");
        }
        model = loadAllowedModel(req.params.model, IMAGE_PREVIEW_MODELS);
    } catch (err) {
        return res.status(400).send("");
    }
    try {
        const fileinfo = await model.findById(req.params.id, {
            [req.params.name]: 1,
        });
        if (fileinfo && fileinfo[req.params.name]) {
            const imageData = fileinfo[req.params.name];
            if (imageData.data && imageData.contentType) {
                res.writeHead(200, {
                    "Content-Type": imageData.contentType,
                    "Cache-Control": "max-age=3600" // Cache for 1 hour
                });
                // Handle both Buffer and base64 data
                if (Buffer.isBuffer(imageData.data)) {
                    res.end(imageData.data);
                } else if (typeof imageData.data === 'string') {
                    // Convert base64 string to buffer if needed
                    const buffer = Buffer.from(imageData.data, 'base64');
                    res.end(buffer);
                } else {
                    res.status(404).send("");
                }
            } else {
                res.status(404).send("");
            }
        } else {
            res.status(404).send("");
        }
    } catch (e) { //NOSONAR
        console.error('Error fetching image:', e);
        res.status(500).send("");
    }
};

module.exports.createFormData = async function (req, res) {
    try {
        // Activity logs are immutable — never allow writes through the generic endpoint.
        if (isImmutableLogModel(req.params.model)) {
            return res.error({ status: false, message: "Activity logs are immutable and cannot be modified" });
        }
        let model;
        try {
            model = loadModel(req.params.model);
            await assertModelWriteAccess(req, req.params.model);
            assertNoAccountPassword(req.params.model, req.body);
        } catch (policyErr) {
            return sendPolicyError(res, policyErr);
        }
        if (req.body) {
            let formdata = req.body;
            if (req.files) {
                for await (let element of Object.keys(req.files)) {
                    formdata[element] = {
                        data: null,
                        contentType: ""
                    };
                    let logofile = await uploadfile(req.files[element]);
                    formdata[element].data = fs.readFileSync(logofile);
                    formdata[element].contentType = req.files[element].mimetype;
                }
            }
            if (formdata._id) {
                // Fetch old doc BEFORE update for audit diff
                const oldDoc = await model.findById(formdata._id).lean();
                let m = await model.findByIdAndUpdate(formdata._id, formdata);

                // Activity logging for models that support audit (same pattern as baseController.create)
                if (m && typeof m.logs === 'function') {
                    m._original = oldDoc || {};
                    m.newDocData = formdata;
                    // Compute diff between old state and new formdata
                    m._diff = (function findDiff(obj1, obj2) {
                        const before = {};
                        const after = {};
                        for (const key in obj2) {
                            if (!(key in obj1)) {
                                after[key] = obj2[key];
                            } else if (JSON.stringify(obj1[key]) !== JSON.stringify(obj2[key])) {
                                before[key] = obj1[key];
                                after[key] = obj2[key];
                            }
                        }
                        return { before, after };
                    })(m._original, formdata);

                    m.logs({
                        req,
                        module_name: activityLabel(req, req.params.model),
                        module_label: activityLabel(req, req.params.model),
                        action: oldDoc ? "Update" : "Create",
                        action_description: `${oldDoc ? "Updated" : "Created"} ${req.params.model}`,
                        created_by_id: req.user?.id || "",
                        created_by_name: req.user?.first_name || "",
                        user_role: req.user?.role || ""
                    }).catch(err => console.error("CreateFormData update audit log failed:", err.message));
                }

                res.send(m);
            } else {
                let m = await new model(formdata).save();

                // Activity logging for new-record creation
                if (m && typeof m.logs === 'function') {
                    m._original = {};
                    m.newDocData = m.toObject();
                    m._diff = { before: {}, after: m.toObject() };
                    m.logs({
                        req,
                        module_name: activityLabel(req, req.params.model),
                        module_label: activityLabel(req, req.params.model),
                        action: "Create",
                        action_description: `Created ${req.params.model}`,
                        created_by_id: req.user?.id || "",
                        created_by_name: req.user?.first_name || "",
                        user_role: req.user?.role || ""
                    }).catch(err => console.error("CreateFormData create audit log failed:", err.message));
                }

                res.send(m);
            }
        } else {
            res.send({
                status: false
            });
        }
    } catch (e) {
        console.error("createFormData error:", e);

        let errorMessage = 'An unexpected error occurred';
        let userFriendlyMessage = '';

        // Handle MongoDB duplicate key errors
        if (e.code === 11000) {
            const duplicateField = Object.keys(e.keyValue)[0];
            const duplicateValue = e.keyValue[duplicateField];
            errorMessage = `Duplicate entry found`;
            userFriendlyMessage = `A record with ${duplicateField} '${duplicateValue}' already exists. Please use a different ${duplicateField}.`;
        }
        // Handle validation errors
        else if (e.name === 'ValidationError') {
            const validationErrors = Object.values(e.errors).map(err => err.message);
            errorMessage = 'Validation failed';
            userFriendlyMessage = validationErrors.join(', ');
        }
        // Handle cast errors (invalid ObjectId, etc.)
        else if (e.name === 'CastError') {
            errorMessage = 'Invalid data format';
            userFriendlyMessage = `Invalid ${e.path}: ${e.value}`;
        }
        // Handle other MongoDB errors
        else if (e.name === 'MongoServerError') {
            errorMessage = 'Database operation failed';
            userFriendlyMessage = 'A database error occurred. Please try again or contact support.';
        }
        // Handle file processing errors
        else if (e.message.includes('ENOENT') || e.message.includes('file')) {
            errorMessage = 'File processing error';
            userFriendlyMessage = 'There was an error processing the uploaded file. Please try again with a different file.';
        }
        // Generic error fallback
        else {
            userFriendlyMessage = e.message || errorMessage;
        }

        res.send({
            status: false,
            error: errorMessage,
            message: userFriendlyMessage,
        });
    }
};

module.exports.upoadfile = async function (req, res) { };
// Collections that must never be readable through the generic single-record
// endpoints (credentials, tokens, OTPs, card data, sessions).
const GENERIC_READ_DENYLIST = new Set([
    'user_management', 'user', 'merchant_login', 'otp_store', 'golden_otp',
    'passwordHistory', 'merchantPasswordHistory', 'user_reset_password',
    'merchant_reset_password', 'user_session', 'login_attempts',
    'merchant_login_attempts', 'resendCount', 'smtp_config',
    'card_token_details', 'mrt_card_token_details', 'mst_card_token_details',
    'customer_card', 'integration_config'
]);

// Collections the unauthenticated-era GET /getpro/info/:model is allowed to serve.
const GETPRO_ALLOWED_MODELS = ['proration'];

module.exports.getOne = async function (req, res) {
    if (GENERIC_READ_DENYLIST.has(req.body && req.body.model)) {
        return res.status(403).send({ status: false, msg: 'Not allowed' });
    }
    let model;
    try {
        model = loadModel(req.body.model);
    } catch (err) {
        return res.status(400).send({ status: false, msg: 'Invalid model' });
    }
    let projection = {};
    if (req.body.fields && req.body.fields.length > 0) {
        req.body.fields.forEach((element) => {
            projection[element] = 1;
        });
    }
    let m = await model.findOne({}, projection);
    res.send({
        items: m
    });
};


module.exports.list = async function (req, res) {
    try {
        // Validate required parameters
        if (!req.body || !req.body.model) {
            return res.badRequest("Model name is required");
        }

        const { model: modelName, fields } = req.body;

        // Validate model name to prevent directory traversal
        if (!/^\w\w*$/.test(modelName)) {
            return res.badRequest("Invalid model name format");
        }
        let model;
        try {
            model = loadModel(modelName);
        } catch (error) {
            console.error(`Model not found: ${modelName}`, error);
            return res.notFound(`Model '${modelName}' not found`);
        }

        // Build projection object for field selection
        const projection = {};
        if (fields && Array.isArray(fields) && fields.length > 0) {
            fields.forEach((field) => {
                if (typeof field === 'string' && field.trim()) {
                    projection[field.trim()] = 1;
                }
            });
        }

        // Set status filter based on model type
        const statusFilter = modelName === "merchant" ? "A" : true;

        // Execute query
        const items = await model.find(
            { status: statusFilter },
            Object.keys(projection).length > 0 ? projection : {}
        );

        return res.success(
            { items },
            `${modelName} list retrieved successfully`,
            null
        );

    } catch (error) { //NOSONAR
        console.error("Error in list function:", error);
        return res.internalError(
            "Failed to retrieve list data",
            {
                code: 500,
                type: "DATABASE_ERROR",
                details: error.message
            }
        );
    }
};

module.exports.findById = async function (req, res) {
    try {
        let model = loadModel(req.body.model);
        // For orders, use aggregation with xlspoints lookup (aligns with /filter logic) and allow trans_id fallback
        if (req.body.model === 'order_model') {
            const match = {};
            if (req.body.id) {
                if (mongoose.Types.ObjectId.isValid(req.body.id)) {
                    match._id = new mongoose.Types.ObjectId(req.body.id);
                } else {
                    match.trans_id = req.body.id;
                }
            }

            const projection = {};
            if (req.body.fields && req.body.fields.length > 0) {
                req.body.fields.forEach((field) => {
                    projection[field] = 1;
                });
            }

            const projectStage = Object.keys(projection).length
                ? { $project: projection }
                : { $project: { pointsData: 0 } };

            let pipeline = [
                { $match: match },
                {
                    $lookup: {
                        from: 'xlspoints',
                        localField: '_id',
                        foreignField: 'orderId',
                        as: 'pointsData'
                    }
                },
                {
                    $addFields: {
                        numberofpointsredeemed: {
                            $ifNull: [ { $arrayElemAt: ['$pointsData.numberofpointsredeemed', 0] }, 0 ]
                        },
                        cancel_points: {
                            $ifNull: [ { $arrayElemAt: ['$pointsData.cancel_points', 0] }, 0 ]
                        },
                        remaining_cancel_points: {
                            $ifNull: [ { $arrayElemAt: ['$pointsData.remaining_cancel_points', 0] }, 0 ]
                        }
                    }
                },
                projectStage,
                { $limit: 1 }
            ];

            const results = await model.aggregate(pipeline);
            const m = results[0] || null;
            return res.send(m);
        }

        let m = await model.findById(req.body.id, req.body.fields);
        res.send(m);
    } catch (error) { //NOSONAR
        console.error('Error in findById:', error);
        return res.error(error);
    }
};

module.exports.updateById = async function (req, res) {
    // Activity logs are immutable — never allow updates through the generic endpoint.
    if (isImmutableLogModel(req.params.model)) {
        return res.error({ status: false, message: "Activity logs are immutable and cannot be modified" });
    }
    let model;
    try {
        model = loadModel(req.params.model);
        await assertModelWriteAccess(req, req.params.model);
    } catch (policyErr) {
        return sendPolicyError(res, policyErr);
    }

    // Fetch old doc BEFORE update for audit diff
    const oldDoc = await model.findById(req.params.id).lean();

    // Never let a generic update overwrite credentials or session tokens.
    let updates = req.body || {};
    if (['user_management', 'merchant_login'].includes(req.params.model)) {
        const { password, token, ref_token, is_deleted, deleted_at, deleted_by, status_before_delete, ...rest } = updates; // eslint-disable-line no-unused-vars
        updates = rest;
    }
    let m = await model.findByIdAndUpdate(req.params.id, updates, { new: true });

    // Activity logging for models that support audit (same pattern as baseController.create)
    if (m && typeof m.logs === 'function') {
        m._original = oldDoc || {};
        m.newDocData = req.body;
        // Compute diff between old state and new request body
        m._diff = (function findUnmatchedData(obj1, obj2) {
            const before = {};
            const after = {};
            for (const key in obj2) {
                if (!(key in obj1)) {
                    after[key] = obj2[key];
                } else if (JSON.stringify(obj1[key]) !== JSON.stringify(obj2[key])) {
                    before[key] = obj1[key];
                    after[key] = obj2[key];
                }
            }
            return { before, after };
        })(m._original, req.body);

        m.logs({
            req,
            module_name: activityLabel(req, req.params.model),
            module_label: activityLabel(req, req.params.model),
            action: oldDoc ? "Update" : "Create",
            action_description: `${oldDoc ? "Updated" : "Created"} ${req.params.model}`,
            created_by_id: req.user?.id || "",
            created_by_name: req.user?.first_name || "",
            user_role: req.user?.role || ""
        }).catch(err => console.error("UpdateById audit log failed:", err.message));
    }

    res.send(m);
};

module.exports.getAllCounties = async function (req, res) {
    res.send(countries);
};

module.exports.getStatusCodes = async function (req, res) {
    try {
        const StatusCodes = require('../models/status_codes');
        const items = await StatusCodes.find(
            { status: true },
            { abbreviation: 1, desc: 1, code: 1, _id: 0 }
        ).sort({ code: 1 });
        return res.success({ items }, 'Status codes retrieved successfully', null);
    } catch (error) { //NOSONAR
        console.error('Error in getStatusCodes:', error);
        return res.internalError('Failed to retrieve status codes', { code: 500 });
    }
};

/**
 * Returns acquirer integration info (payin) used by the
 * Acquirer Configuration > Status Coding Mapping screen.
 *
 * Dynamic status code flow:
 *   Payin status codes are normally defined statically in
 *   controllers/integrationconfig.js. To support adding new acquirer
 *   status codes (e.g. HyperPay) without a code deployment, this merges
 *   in any additional codes stored in the `integrationconfigs` DB
 *   collection (models/integration_config.js), matched by integration
 *   key (e.g. "hyperpay.seamless"). Static codes are always preserved;
 *   DB-managed codes are appended only when their `code` isn't already
 *   present, so existing behaviour for every other acquirer is unchanged.
 *
 * @route GET /base/acqinfo
 */
module.exports.getAcqInfo = async function (req, res) {
    try {
        const IntegrationConfig = require('../models/integration_config');
        const dbConfigs = await IntegrationConfig.find({}, { key: 1, statusCodes: 1, _id: 0 }).lean();

        const dbStatusCodesByKey = {};
        dbConfigs.forEach((doc) => {
            if (doc?.key) {
                dbStatusCodesByKey[doc.key] = doc.statusCodes || [];
            }
        });

        const mergedPayin = {};
        for (const [key, value] of Object.entries(integrationconfigCntr)) {
            const staticCodes = value.statusCodes || [];
            const dbCodes = dbStatusCodesByKey[key] || [];
            const existingCodes = new Set(staticCodes.map((c) => c.code));
            const extraCodes = dbCodes.filter((c) => c?.code && !existingCodes.has(c.code));

            mergedPayin[key] = extraCodes.length > 0
                ? { ...value, statusCodes: [...staticCodes, ...extraCodes] }
                : value;
        }

        res.send({
            payin: mergedPayin
        });
    } catch (error) { //NOSONAR
        console.error('Error in getAcqInfo:', error);
        // Fail-safe: fall back to static config so the mapping UI keeps working
        res.send({
            payin: integrationconfigCntr
        });
    }
};
module.exports.transactionsCount = async function (req, res) {
    let filters = {};
    if (!filters.createdAt) {
        filters.createdAt = {
            $gte: new Date(new Date().toISOString().substring(0, 10)),
        };
    }
    filters.status = "CAPTURED";
    const orders_data = await orders_model.aggregate([{
        $match: filters,
    },
    {
        $group: {
            _id: {
                $dateToString: {
                    format: "%m-%d %H",
                    date: "$createdAt",
                    timezone: "Asia/Kolkata",
                },
            },
            amount: {
                $sum: "$amount"
            },
            count: {
                $count: {}
            },
        },
    },
    ]);
    res.send(orders_data);
};

module.exports.filter = async function (req, res) { // NOSONAR
    try {
        if (req.body && req.body.model) {
            let model = loadModel(req.body.model);
            let pagesize = req.body.pagesize || 10;
            let sortby = req.body.sortby ? req.body.sortby : "_id";  // NOSONAR
            req.body.page = req.body.page ? req.body.page : 1;
            let skip = req.body.page ? req.body.page * pagesize - pagesize : 0;
            let projection = {};
            let sortdirection = req.body.sortdirection || -1;
            if (req.body.fields && req.body.fields.length > 0) {
                req.body.fields.forEach((element) => {
                    projection[element] = 1;
                });

                if (req.body.model == 'order_model') {
                    projection.failure_reason = 1;
                }
            }

            let filters = {};
            let userRoleNameFilter = null; // Store user_role_name filter separately for post-lookup filtering
            if (req.body.filters) {
                Object.keys(req.body.filters).forEach((key) => { // NOSONAR
                    if (req.body.filters) { // NOSONAR
                        if (
                            typeof req.body.filters[key] == "string" &&
                            req.body.filters[key].substring(0, 1) == "/"
                        ) {
                            // Create case-insensitive regex for individual filters
                            if (key === "user_role_name" && req.body.model === "adminLogs") {
                                // Store user_role_name filter separately for post-lookup filtering
                                userRoleNameFilter = new RegExp(
                                    req.body.filters[key].substring(
                                        1,
                                        req.body.filters[key].length - 1
                                    ),
                                    "i"
                                );
                            } else {
                                filters[key] = new RegExp(
                                    req.body.filters[key].substring(
                                        1,
                                        req.body.filters[key].length - 1
                                    ),
                                    "i" // Add case-insensitive flag
                                );
                            }
                        } else { // NOSONAR
                            if (key == "createdAt") { // NOSONAR
                                filters[key] = {};
                                if (req.body.filters[key]["$gte"]) {
                                    filters[key] = {
                                        ...filters[key],
                                        $gte: new Date(
                                            moment(req.body.filters[key]["$gte"]).tz(timezone)
                                                .startOf("day")
                                                .toISOString()
                                        ),
                                    };
                                }
                                if (req.body.filters[key]["$lte"]) { // NOSONAR
                                    filters[key] = {
                                        ...filters[key],
                                        $lte: new Date(
                                            moment(req.body.filters[key]["$lte"]).tz(timezone)
                                                .endOf("day")
                                                .toISOString()
                                        ),
                                    };
                                }
                            } else {
                                if (key == "$or") { // NOSONAR
                                    filters[key] = replaceData(
                                        req.body.filters[key]
                                    );
                                } else if (key !== "user_role_name") { // Skip user_role_name here, handled separately
                                    filters[key] = req.body.filters[key];
                                }
                            }
                        }
                    }
                });
            }
            if (filters._id) {
                try {
                    filters._id = new mongoose.Types.ObjectId(filters._id);
                } catch (e) {  // NOSONAR
                    // Invalid ObjectId, remove filter to avoid query errors
                }
            }
            // Soft-deleted users (merchant and admin) are hidden from every list unless
            // the caller explicitly asks for them.
            if (['merchant_login', 'user_management'].includes(req.body.model) && filters.is_deleted === undefined) {
                filters.is_deleted = { $ne: true };
            }
            // adminLogs.merchant_id is an ObjectId — aggregate $match does not
            // auto-cast, so cast the Activity Logs "Merchant" filter explicitly
            // (same pattern as _id above).
            if (req.body.model === 'adminLogs' && filters.merchant_id) {
                try {
                    filters.merchant_id = new mongoose.Types.ObjectId(filters.merchant_id);
                } catch (e) { // NOSONAR
                    // Invalid ObjectId, remove filter to avoid query errors
                    delete filters.merchant_id;
                }
            }
            // Card-token audit rows (the Card Token Logs grid) don't store the token
            // themselves — resolve card_token / card_id from mrt_card_token_details so
            // the logs can display and filter on them.
            const isCardTokenAudit = req.body.model === 'card_token_audit';
            const tokenLookupStages = isCardTokenAudit
                ? require("../services/cardtokendata").tokenLookupStages
                : [];

            // card_token / card_id don't exist on the audit documents, so they must
            // not take part in the pre-join $match (that would return 0 rows). Pull
            // them out and apply them after the lookup instead.
            const tokenFilters = {};
            if (isCardTokenAudit) {
                ["card_token", "card_id"].forEach((key) => {
                    if (filters[key] !== undefined) {
                        tokenFilters[key] = filters[key];
                        delete filters[key];
                    }
                });
            }

            let pipelineQuery = [{
                $match: filters
            }];

            if (Object.keys(tokenFilters).length) {
                // When filtering on the joined fields the lookup has to run before
                // $facet, so $skip/$limit and the totalCount facet all see the same
                // filtered set.
                pipelineQuery.push(...tokenLookupStages, { $match: tokenFilters });
            }

            // Per-row enrichment for orders (xlspoints/terminals/recon_txn_logs joins).
            // Deliberately NOT pushed into pipelineQuery here — that would run all 3
            // lookups against every matched order before pagination, only to discard
            // everything but one page of rows. Instead this is spliced into the
            // $facet `results` branch below, after $skip/$limit, so the joins only
            // ever run against the page actually being returned.
            let orderEnrichmentStages = [];
            if (req.body.model == 'order_model') {
                // Reusable amount expressions, also used for the CAPTURED status-card total:
                //   Points / Points + CARD -> prev_amount (fallback to amount when 0),
                //                             since `amount` holds only the card portion.
                //   POINT_TO_POINT          -> used * destination.point_aed_ratio from the
                //                             xlspoints join. The product is in AED while
                //                             other amounts are in fils (frontend divides by
                //                             100), so * 100 keeps it on the same path.
                //                             Missing used / ratio resolve to 0 via $ifNull.
                //   everything else         -> amount.
                const grossPointsAmount = { $cond: [{ $gt: ['$prev_amount', 0] }, '$prev_amount', '$amount'] };
                const ptpAmount = {
                    $multiply: [
                        { $ifNull: [{ $arrayElemAt: ['$pointsData.used', 0] }, 0] },
                        { $ifNull: [{ $arrayElemAt: ['$pointsData.destination.point_aed_ratio', 0] }, 0] },
                        100
                    ]
                };
                const effAmount = {
                    $switch: {
                        branches: [
                            { case: { $in: ['$payment_type', ['Points + CARD', 'Points']] }, then: grossPointsAmount },
                            { case: { $eq: ['$payment_type', 'POINT_TO_POINT'] }, then: ptpAmount }
                        ],
                        default: '$amount'
                    }
                };
                // Status-card amount: only CAPTURED orders are revalued with effAmount;
                // every other status keeps the original `amount`, so the other status
                // cards and all transaction counts are unaffected, because the
                // /filter status facet groups by status and reuses this single field.
                const amountForStatus = { $cond: [{ $eq: ['$status', 'CAPTURED'] }, effAmount, '$amount'] };

                orderEnrichmentStages = [
                    {
                        $lookup: {
                            from: 'xlspoints',
                            localField: '_id',
                            foreignField: 'orderId',
                            as: 'pointsData'
                        }
                    },
                    // Terminal name is only stored per-merchant/api_key in the terminals
                    // collection, not on the order itself.
                    {
                        $lookup: {
                            from: 'terminals',
                            localField: 'api_key',
                            foreignField: 'api_key',
                            as: 'terminalData'
                        }
                    },
                    // Recon status/timestamp live in recon_txn_logs, keyed by trans_id,
                    // not on the order itself.
                    {
                        $lookup: {
                            from: 'recon_txn_logs',
                            localField: 'trans_id',
                            foreignField: 'transaction_id',
                            as: 'reconData'
                        }
                    },
                    {
                        $addFields: {
                            numberofpointsredeemed: {
                                $ifNull: [
                                    { $arrayElemAt: ['$pointsData.numberofpointsredeemed', 0] },
                                    0
                                ]
                            },
                            cancel_points: {
                                $ifNull: [
                                    { $arrayElemAt: ['$pointsData.cancel_points', 0] },
                                    0
                                ]
                            },
                            remaining_cancel_points: {
                                $ifNull: [
                                    { $arrayElemAt: ['$pointsData.remaining_cancel_points', 0] },
                                    0
                                ]
                            },
                            LinkID_XLSTxnID: {
                                $ifNull: [
                                    { $arrayElemAt: ['$pointsData.refId', 0] },
                                    null
                                ]
                            },
                            point_amount: {
                                $ifNull: [
                                    { $arrayElemAt: ['$pointsData.pointValue', 0] },
                                    0
                                ]
                            },
                            ratio: {
                                $ifNull: [
                                    { $arrayElemAt: ['$pointsData.ratio', 0] },
                                    null
                                ]
                            },
                            terminal_name: {
                                $ifNull: [
                                    { $arrayElemAt: ['$terminalData.name', 0] },
                                    null
                                ]
                            },
                            recon_status: {
                                $ifNull: [
                                    { $arrayElemAt: ['$reconData.status', 0] },
                                    null
                                ]
                            },
                            amountForStatus: amountForStatus,
                            failure_reason: {
                                message: {
                                    $ifNull: ['$failure_reason.message', null]
                                },
                                step: {
                                    $ifNull: ['$failure_reason.step', null]
                                },
                                source: {
                                    $ifNull: ['$failure_reason.source', null]
                                },
                                code: {
                                    $ifNull: ['$failure_reason.code', null]
                                },
                                raw: {
                                    $ifNull: ['$failure_reason.raw', null]
                                }
                            }
                        }
                    },
                    {
                        $project: {
                            pointsData: 0,
                            terminalData: 0,
                            reconData: 0
                        }
                    }
                ];
            }

            // Resolve the actual login user id (email) for admin activity logs.
            // adminLogs only stores created_by (mst_user _id) + created_by_name,
            // so join mst_users to surface the login email in the list. Runs before
            // the projection so created_by_email survives the inclusion $project
            // (frontend must request created_by_email in `fields`).
            if (req.body.model == 'adminLogs') {
                pipelineQuery.push(
                    {
                        $lookup: {
                            from: 'mst_users',
                            localField: 'created_by',
                            foreignField: '_id',
                            as: 'created_by_user'
                        }
                    },
                    {
                        $addFields: {
                            created_by_email: {
                                $ifNull: [
                                    { $arrayElemAt: ['$created_by_user.email', 0] },
                                    null
                                ]
                            }
                        }
                    },
                    // user_role stores the role _id (as a string); convert it and join
                    // roles on _id to surface the role name (the id itself is already in user_role).
                    {
                        $addFields: {
                            user_role_oid: {
                                $convert: {
                                    input: '$user_role',
                                    to: 'objectId',
                                    onError: null,
                                    onNull: null
                                }
                            }
                        }
                    },
                    {
                        $lookup: {
                            from: 'roles',
                            localField: 'user_role_oid',
                            foreignField: '_id',
                            as: 'role_doc'
                        }
                    },
                    {
                        $addFields: {
                            user_role_name: {
                                $ifNull: [
                                    { $arrayElemAt: ['$role_doc.name', 0] },
                                    null
                                ]
                            }
                        }
                    },
                    {
                        $project: {
                            created_by_user: 0,
                            role_doc: 0,
                            user_role_oid: 0
                        }
                    }
                );
                
                // Add user_role_name filter after the lookup, if provided
                if (userRoleNameFilter) {
                    pipelineQuery.push({
                        $match: {
                            user_role_name: userRoleNameFilter
                        }
                    });
                }
            }

            // A caller-supplied `fields` whitelist used to be applied here, before
            // $facet — but for order_model that ran BEFORE the enrichment lookups
            // now live in (results branch, below), and would strip `api_key`/
            // `trans_id` before those lookups ever got to use them whenever a
            // caller asked for a narrow field list that didn't include them (e.g.
            // transaction-view's webhook-status query — fields: ["status",
            // "message", "createdAt"]). It's applied inside `results`, after the
            // enrichment stages, so the relative order (enrich full doc, then trim
            // to requested fields) matches pre-restructure behavior exactly.
            const fieldsProjectionStage = Object.keys(projection).length ? [{ $project: projection }] : [];

            // The `status` branch below ($group over the whole matched set, before
            // pagination) powers status-summary cards elsewhere; the plain
            // transactions list doesn't render it, so it can opt out via
            // skipStatusSummary and skip that full-set group-by entirely — on a
            // wide filter (e.g. a big date range) that group-by scans as many docs
            // as the $match itself, doubling the query cost for data nobody reads.
            const skipStatusSummary = req.body.skipStatusSummary === true;
            const facetStages = {
                results: [{
                    $sort: {
                        [sortby]: sortdirection,
                        // Fallback to _id if primary sort field doesn't exist
                        "_id": sortdirection
                    }
                },
                {
                    $skip: skip
                },
                {
                    $limit: pagesize
                },
                ...orderEnrichmentStages,
                ...(isCardTokenAudit && !Object.keys(tokenFilters).length ? tokenLookupStages : []),
                ...fieldsProjectionStage,
                {
                    $addFields: {
                        created_at: {
                            $ifNull: [
                                "$created_at",
                                {
                                    $dateToString: {
                                        format: "%d-%m-%Y %H:%M",
                                        date: "$createdAt",
                                        timezone: "Asia/Kolkata",
                                    },
                                },
                            ],
                        },
                    },
                }
                ],
                totalCount: [{
                    $count: "count"
                }],
            };
            if (!skipStatusSummary) {
                facetStages.status = [{
                    $group: {
                        _id: "$status",
                        // `amountForStatus` is only added for order_model (it
                        // recomputes CAPTURED POINT_TO_POINT amounts from xlspoints);
                        // every other model has no such field, so $ifNull falls back
                        // to the original `amount` and their totals stay identical.
                        amount: {
                            $sum: { $ifNull: ["$amountForStatus", "$amount"] }
                        },
                        count: {
                            $count: {}
                        },
                    },
                }];
            }

            const result = await model.aggregate([
                ...pipelineQuery,
                { $facet: facetStages },
                {
                    $unwind: "$totalCount"
                },
                {
                    $sort: {
                        _id: -1
                    }
                }
            ]);

            if (!result.length) {
                return res.success({
                    items: [],
                    total: 0,
                    total_pages: 0,
                    current_page: req.body.page,
                    status: [],
                }, "No records found");
            }

            let limit = result[0].totalCount.count;
            let total_pages =
                limit / pagesize > Math.floor(limit / pagesize) ?
                    Math.floor(limit / pagesize) + 1 :
                    Math.floor(limit / pagesize);

            const pagination = res.createPagination(req.body.page, total_pages, limit); //currpage,limit,totitems

            return res.success({ items: result[0].results, status: result[0].status || [] }, "Records fetched successfully", pagination);
        } else {
            return res.success({
                items: [],
                total: 0,
                total_pages: 0,
                current_page: 0,
                status: [],
            }, "No model specified");
        }
    } catch (error) { //NOSONAR
        console.error("Error in filter function:", error);
        // Provide more specific error handling
        if (error.message && error.message.includes('decrypt')) {
            return res.error({
                message: 'Data processing error occurred',
                code: 'DATA_PROCESSING_ERROR'
            });
        }
        return res.error({
            message: error.message || 'An unexpected error occurred',
            code: 'FILTER_ERROR'
        });
    }
};

module.exports.capturedTransactionsCount = async function (req, res) {
    let {
        fromDate,
        toDate
    } = req.query;
    let startDate = new Date(
        moment().tz(timezone).startOf("month").subtract(2, "month").toISOString()
    );

    if (fromDate) {
        fromDate = new Date(moment(fromDate).tz(timezone).startOf("day").toISOString());
    } else {
        fromDate = new Date(moment().tz(timezone).startOf("day").toISOString());
    }
    if (toDate) {
        toDate = new Date(moment(toDate).tz(timezone).endOf("day").toISOString());
    } else {
        toDate = new Date(moment().tz(timezone).endOf("day").toISOString());
    }
    if (moment(fromDate).tz(timezone).isBefore(startDate)) {
        startDate = fromDate;
    }

    const order_data = await orders_model.aggregate([{
        $match: {
            createdAt: {
                $gte: startDate,
            },
        },
    },
    {
        $facet: {
            dateRangeData: [{
                $match: {
                    createdAt: {
                        $gte: fromDate,
                        $lte: toDate,
                    },
                },
            },

            {
                $group: {
                    _id: null,
                    total_count: { $sum: 1 },  // Changed here to count every transaction
                    amount: {
                        $sum: {
                            $cond: [{ $eq: ["$status", "CAPTURED"] }, "$amount", 0],
                        },
                    },
                    count: {
                        $sum: { $cond: [{ $eq: ["$status", "CAPTURED"] }, 1, 0] },
                    },
                    commission: {
                        $sum: {
                            $cond: [{ $eq: ["$status", "CAPTURED"] }, "$fees_details.total_tdr", 0],
                        },
                    },
                },
            },
            {
                $addFields: {
                    success_rate: {
                        $cond: [
                            { $eq: ["$total_count", 0] },
                            0,
                            { $multiply: [{ $divide: ["$count", "$total_count"] }, 100] },
                        ],
                    },
                },
            },

            {
                $addFields: {
                    success_rate: {
                        $cond: [{
                            $eq: ["$total_count", 0]
                        },
                            0,
                        {
                            $multiply: [{
                                $divide: [
                                    "$count",
                                    "$total_count",
                                ],
                            },
                                100,
                            ],
                        },
                        ],
                    },
                },
            },
            ],
            status: [{
                $match: {
                    createdAt: {
                        $gte: fromDate,
                        $lte: toDate,
                    },
                },
            },
            {
                $group: {
                    _id: "$status",
                    amount: {
                        $sum: "$amount"
                    },
                    count: {
                        $count: {}
                    },
                },
            },
            ],
            merchant_collection: [{
                $match: {
                    createdAt: {
                        $gte: fromDate,
                        $lte: toDate,
                    },
                    status: "CAPTURED",
                },
            },
            {
                $group: {
                    _id: "$merchant.id",
                    name: {
                        $first: "$merchant.name"
                    },
                    amount: {
                        $sum: "$amount"
                    },
                    count: {
                        $sum: 1
                    }

                },
            },

            {
                $sort: {
                    amount: -1
                }
            },
            {
                $lookup: {
                    from: "merchants",
                    localField: "_id",
                    foreignField: "_id",
                    as: "merchant_data"

                }

            }, {
                $unwind: {
                    path: "$merchant_data",
                    preserveNullAndEmptyArrays: true,
                },
            }
            ],
            acquirer_collection: [{
                $match: {
                    createdAt: {
                        $gte: fromDate,
                        $lte: toDate,
                    },
                    status: "CAPTURED",
                },
            },
            {
                $group: {
                    _id: "$acquirer_id",
                    name: {
                        $first: "$acquirer_name"
                    },
                    amount: {
                        $sum: "$amount"
                    },
                    count: {
                        $count: {}
                    },
                },
            },
            {
                $sort: {
                    amount: -1
                }
            }
            ],
            paymentMethod: [{
                $match: {
                    createdAt: {
                        $gte: fromDate,
                        $lte: toDate,
                    },
                },
            },
            {
                $group: {
                    _id: "$payment_method_details.type",
                    count: {
                        $count: {}
                    },
                },
            },
            ],
            dateRangeStatisticsData: [{
                $match: {
                    createdAt: {
                        $gte: fromDate,
                        $lte: toDate,
                    },
                    status: "CAPTURED",
                },
            },
            {
                $group: {
                    _id: {
                        $dateToString: {
                            format: "%m-%d %H",
                            date: "$createdAt",
                            timezone: "Asia/Kolkata",
                        },
                    },
                    amount: {
                        $sum: "$amount"
                    },
                },
            },
            ],
            today: [{
                $match: {
                    createdAt: {
                        $gte: new Date(
                            moment().tz(timezone).startOf("day").toISOString()
                        ),
                    },
                },
            },
            {
                $group: {
                    _id: null,
                    total_count: {
                        $sum: {
                            $cond: [{
                                $and: [{
                                    $ne: ["$status", "PENDING"],
                                },
                                {
                                    $ne: ["$status", "CREATED"],
                                },
                                {
                                    $ne: [
                                        "$status",
                                        "INPROGRESS",
                                    ],
                                },
                                ],
                            },
                                1,
                                0,
                            ],
                        },
                    },
                    amount: {
                        $sum: {
                            $cond: [{
                                $eq: ["$status", "CAPTURED"],
                            },
                                "$amount",
                                0,
                            ],
                        },
                    },
                    count: {
                        $sum: {
                            $cond: [{
                                $eq: ["$status", "CAPTURED"],
                            },
                                1,
                                0,
                            ],
                        },
                    },
                    commission: {
                        $sum: {
                            $cond: [{
                                $eq: ["$status", "CAPTURED"],
                            },
                                "$fees_details.total_tdr",
                                0,
                            ],
                        },
                    },
                },
            },
            {
                $addFields: {
                    success_rate: {
                        $cond: [{
                            $eq: ["$total_count", 0]
                        },
                            0,
                        {
                            $multiply: [{
                                $divide: [
                                    "$count",
                                    "$total_count",
                                ],
                            },
                                100,
                            ],
                        },
                        ],
                    },
                },
            },
            ],
            yestarday: [{
                $match: {
                    createdAt: {
                        $gte: new Date(
                            moment().tz(timezone)
                                .subtract(1, "day")
                                .startOf("day")
                                .toISOString()
                        ),
                        $lte: new Date(
                            moment().tz(timezone)
                                .subtract(1, "day")
                                .endOf("day")
                                .toISOString()
                        ),
                    },
                    status: "CAPTURED",
                },
            },
            {
                $group: {
                    _id: null,
                    amount: {
                        $sum: "$amount",
                    },
                    commission: {
                        $sum: "$fees_details.total_tdr",
                    },
                    count: {
                        $count: {}
                    },
                },
            },
            ],
            dayBeforeYestarday: [{
                $match: {
                    createdAt: {
                        $gte: new Date(
                            moment().tz(timezone)
                                .subtract(2, "day")
                                .startOf("day")
                                .toISOString()
                        ),
                        $lte: new Date(
                            moment().tz(timezone)
                                .subtract(2, "day")
                                .endOf("day")
                                .toISOString()
                        ),
                    },
                    status: "CAPTURED",
                },
            },
            {
                $group: {
                    _id: null,
                    amount: {
                        $sum: "$amount",
                    },
                    count: {
                        $count: {}
                    },
                },
            },
            ],
            currentMonth: [{
                $match: {
                    createdAt: {
                        $gte: new Date(
                            moment().tz(timezone).startOf("month").toISOString()
                        ),
                    },
                    status: "CAPTURED",
                },
            },
            {
                $group: {
                    _id: null,
                    amount: {
                        $sum: "$amount",
                    },
                    count: {
                        $count: {}
                    },
                    tax: {
                        $sum: {
                            $ifNull: ["$fees_details.tax", 0],
                        },
                    },
                },
            },
            ],
            lastMonth: [{
                $match: {
                    createdAt: {
                        $gte: new Date(
                            moment().tz(timezone)
                                .subtract(1, "month")
                                .startOf("month")
                                .toISOString()
                        ),
                        $lte: new Date(
                            moment().tz(timezone)
                                .subtract(1, "month")
                                .endOf("month")
                                .toISOString()
                        ),
                    },
                    status: "CAPTURED",
                },
            },
            {
                $group: {
                    _id: null,
                    amount: {
                        $sum: "$amount",
                    },
                    count: {
                        $count: {}
                    },
                    tax: {
                        $sum: {
                            $ifNull: ["$fees_details.tax", 0],
                        },
                    },
                },
            },
            ],
            secondLastMonth: [{
                $match: {
                    createdAt: {
                        $gte: new Date(
                            moment().tz(timezone)
                                .subtract(2, "month")
                                .startOf("month")
                                .toISOString()
                        ),
                        $lte: new Date(
                            moment().tz(timezone)
                                .subtract(2, "month")
                                .endOf("month")
                                .toISOString()
                        ),
                    },
                    status: "CAPTURED",
                },
            },
            {
                $group: {
                    _id: null,
                    amount: {
                        $sum: "$amount",
                    },
                    count: {
                        $count: {}
                    },
                },
            },
            ],
            lastMonthStatisticsData: [{
                $match: {
                    createdAt: {
                        $gte: new Date(
                            moment().tz(timezone).startOf("month").toISOString()
                        ),
                    },
                    status: "CAPTURED",
                },
            },
            {
                $group: {
                    _id: {
                        $dateToString: {
                            format: "%m-%d",
                            date: "$createdAt",
                            timezone: "Asia/Kolkata",
                        },
                    },
                    amount: {
                        $sum: "$amount"
                    },
                },
            },
            ],
            lastMonthSuccessRateData: [{
                $match: {
                    createdAt: {
                        $gte: new Date(
                            moment().tz(timezone).startOf("month").toISOString()
                        ),
                    },
                },
            },
            {
                $group: {
                    _id: {
                        $dateToString: {
                            format: "%m-%d",
                            date: "$createdAt",
                            timezone: "Asia/Kolkata",
                        },
                    },
                    total_count: {
                        $sum: {
                            $cond: [{
                                $and: [{
                                    $ne: ["$status", "PENDING"],
                                },
                                {
                                    $ne: ["$status", "CREATED"],
                                },
                                {
                                    $ne: [
                                        "$status",
                                        "INPROGRESS",
                                    ],
                                },
                                ],
                            },
                                1,
                                0,
                            ],
                        },
                    },
                    count: {
                        $sum: {
                            $cond: [{
                                $eq: ["$status", "CAPTURED"],
                            },
                                1,
                                0,
                            ],
                        },
                    },
                },
            },
            {
                $addFields: {
                    success_rate: {
                        $cond: [{
                            $eq: ["$total_count", 0]
                        },
                            0,
                        {
                            $multiply: [{
                                $divide: [
                                    "$count",
                                    "$total_count",
                                ],
                            },
                                100,
                            ],
                        },
                        ],
                    },
                },
            },
            ],

        },
    },
    ]);

    res.send({
        today: order_data[0].dateRangeData,
        yesterday: order_data[0].yestarday,
        month: order_data[0].currentMonth,
        lastmonth: order_data[0].lastMonth,
        success_rate: order_data[0].dateRangeData && order_data[0].dateRangeData.length > 0 ? order_data[0].dateRangeData[0].success_rate : null,
        today_commission: order_data[0].dateRangeData && order_data[0].dateRangeData.length > 0 ? order_data[0].dateRangeData[0].commission : null,
        today_tax: order_data[0].currentMonth && order_data[0].currentMonth.length > 0 ? order_data[0].currentMonth[0].tax : null,
        dateRangeData: order_data[0].dateRangeData,
        status: order_data[0].status,
        merchant_collection: order_data[0].merchant_collection,
        acquirer_collection: order_data[0].acquirer_collection,
        paymentMethod: order_data[0].paymentMethod,
        todayData: order_data[0].today,
        dayBeforeYestarday: order_data[0].dayBeforeYestarday,
        secondLastMonth: order_data[0].secondLastMonth,
        dateRangeStatisticsData: order_data[0].dateRangeStatisticsData,
        lastMonthStatisticsData: order_data[0].lastMonthStatisticsData,
        lastMonthSuccessRateData: order_data[0].lastMonthSuccessRateData,
        currency: config.currency
    });
};

// ===================================================================
// Dashboard (redesign) — single aggregation powering the whole page:
// KPI counts, per-currency totals, and per-dimension breakdowns
// (status / merchant / acquirer / terminal / payment type / failure
// reason / card BIN), each ALSO split by currency so no section ever
// sums amounts across different currencies together.
//
// Filters: merchantId (orders.merchant.id), acquirerCode (orders.acquirer),
// fromDate/toDate (defaults to today, Asia/Kolkata). Every branch shares
// the same $match, so Merchant/Acquirer/Date always apply uniformly.
// ===================================================================
// Whether any order has ever been marked settled (by any of the three flags).
// Cached for 10 minutes: when nothing is settled this is a full scan, so it
// must not run on every dashboard load. Once true it stays true.
let settlementTrackedCache = { value: null, at: 0 };
async function isSettlementTracked() {
    const fresh = Date.now() - settlementTrackedCache.at < 10 * 60 * 1000;
    if (settlementTrackedCache.value === true || (fresh && settlementTrackedCache.value !== null)) {
        return settlementTrackedCache.value;
    }
    try {
        const found = await orders_model.exists({
            $or: [{ settlement_status: 'Settled' }, { is_settled: 'Y' }, { issettled: true }],
        });
        settlementTrackedCache = { value: !!found, at: Date.now() };
    } catch (e) { // NOSONAR — treat as tracked so figures are still shown
        settlementTrackedCache = { value: true, at: Date.now() };
    }
    return settlementTrackedCache.value;
}

// ---- Request parsing helpers ----
// Filters are plain strings only — an object here (e.g. {"$ne": null})
// would otherwise be read by MongoDB as a query operator.
const dashAsString = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
// Arrays of plain strings only (capped, de-duplicated).
const dashAsStringList = (v) => [...new Set((Array.isArray(v) ? v : [])
    .filter(x => typeof x === 'string' && x.trim())
    .map(x => x.trim()))].slice(0, 5000);
// Single-value legacy field + multi-select list, merged and de-duplicated.
const dashMergeFilter = (list, single) => [...new Set([...dashAsStringList(list), dashAsString(single)].filter(Boolean))];

// Dates arrive as IST calendar days ("YYYY-MM-DD"). Parse them *in* IST —
// moment(str).tz() would parse in the server's own zone first and can
// shift the day when the server isn't on UTC/IST.
const dashDay = (v) => {
    const m = typeof v === 'string' && v ? moment.tz(v, timezone) : moment().tz(timezone);
    return m.isValid() ? m : moment().tz(timezone);
};

function dashDateRange(body) {
    let startDay = dashDay(body.fromDate).startOf('day');
    let endDay = dashDay(body.toDate).endOf('day');
    if (startDay.isAfter(endDay)) {
        // Reversed range: treat it as the same range the right way round.
        [startDay, endDay] = [dashDay(body.toDate).startOf('day'), dashDay(body.fromDate).endOf('day')];
    }
    return { start: startDay.toDate(), end: endDay.toDate() };
}

// `merchant.id` isn't typed in the schema (merchant: Object), so older
// orders may hold it as a string and newer ones as an ObjectId — match
// both, or the filter silently drops one set.
function dashMerchantIdValues(merchantIds) {
    return merchantIds.flatMap(id => (mongoose.Types.ObjectId.isValid(id) ? [id, new mongoose.Types.ObjectId(id)] : [id]));
}

// 'N/A' / 'UNKNOWN' are the labels the dashboard shows for missing values.
function dashInOrMissing(field, values, missingLabel) {
    const real = values.filter(v => v !== missingLabel);
    const conds = [];
    if (real.length) conds.push({ [field]: { $in: real } });
    if (values.includes(missingLabel)) conds.push({ [field]: { $in: [null, ''] } });
    return conds.length === 1 ? conds[0] : { $or: conds };
}

// Acquirer: orders carry `acquirer_name` (e.g. "NGENIUS SL"); the `acquirer`
// code field is absent on current orders, so matching on it alone matched
// nothing and emptied the dashboard. Values are the acquirer *labels*
// shown in the dropdown (name, else code, else 'N/A'); both fields are
// checked so older orders that do have a code still match.
function dashAcquirerConds(acquirerCodes) {
    const real = acquirerCodes.filter(v => v !== 'N/A');
    const conds = [];
    if (real.length) conds.push({ acquirer_name: { $in: real } }, { acquirer: { $in: real } });
    if (acquirerCodes.includes('N/A')) conds.push({ acquirer_name: { $in: [null, ''] }, acquirer: { $in: [null, ''] } });
    return conds;
}

// Terminals are chosen by *name* — API keys never go to the browser.
// "Default" is both a real terminal name (many terminal records are
// literally named "Default") *and* the label for orders whose api_key
// matches no terminal — the dashboard groups both under "Default", so
// the filter must include both too.
async function dashTerminalKeys(query) {
    const docs = await terminalModel.find(query, { api_key: 1 }).lean();
    return docs.map(d => d.api_key).filter(Boolean);
}

async function dashDefaultTerminalConds() {
    const allKeys = (await terminalModel.distinct('api_key')).filter(Boolean);
    const conds = [{ api_key: { $nin: allKeys } }];
    // Unnamed terminal records are shown as "Default" too.
    const unnamedKeys = await dashTerminalKeys({ name: { $in: [null, ''] } });
    if (unnamedKeys.length) conds.push({ api_key: { $in: unnamedKeys } });
    return conds;
}

async function dashTerminalCond(terminals) {
    const conds = [];
    const keys = await dashTerminalKeys({ name: { $in: terminals } });
    if (keys.length) conds.push({ api_key: { $in: keys } });
    if (terminals.includes('Default')) conds.push(...await dashDefaultTerminalConds());
    if (!conds.length) conds.push({ _id: null }); // named terminal that doesn't exist → no match
    return conds.length === 1 ? conds[0] : { $or: conds };
}

// Builds every $match scope the dashboard needs from the request body.
async function dashBuildScope(body) {
    const merchantIds = dashMergeFilter(body.merchantIds, body.merchantId);
    const acquirerCodes = dashMergeFilter(body.acquirerCodes, body.acquirerCode);
    const { start, end } = dashDateRange(body);

    const matchStage = { createdAt: { $gte: start, $lte: end } };
    if (merchantIds.length) matchStage['merchant.id'] = { $in: dashMerchantIdValues(merchantIds) };
    const scopeNoAcquirer = { ...matchStage };
    if (acquirerCodes.length) matchStage.$or = dashAcquirerConds(acquirerCodes);

    // Base scope (dates + merchant + acquirer) — also what the filter
    // dropdown options are drawn from, so picking a currency doesn't make
    // the other currencies vanish from its own list.
    const baseMatch = { ...matchStage };

    // Optional multi-value filters (plain strings only).
    const currencies = dashAsStringList(body.currencies);
    const statuses = dashAsStringList(body.statuses);
    const paymentTypes = dashAsStringList(body.paymentTypes);
    const terminals = dashAsStringList(body.terminals);
    const andConds = [];
    if (currencies.length) andConds.push(dashInOrMissing('curr_code', currencies, 'N/A'));
    if (statuses.length) andConds.push(dashInOrMissing('status', statuses, 'UNKNOWN'));
    if (paymentTypes.length) andConds.push({ $expr: { $in: [DASH_PAYMENT_TYPE_EXPR, paymentTypes] } });
    if (terminals.length) andConds.push(await dashTerminalCond(terminals));
    if (andConds.length) matchStage.$and = andConds;

    // Merchant options: scoped by dates + acquirer, not by the merchant filter itself.
    const scopeNoMerchant = { ...matchStage };
    delete scopeNoMerchant['merchant.id'];
    delete scopeNoMerchant.$and;

    return {
        start, end, matchStage, baseMatch, scopeNoAcquirer, scopeNoMerchant,
        filters: { merchantIds, acquirerCodes, fromDate: start, toDate: end, currencies, statuses, paymentTypes, terminals },
    };
}

// ---- Shared aggregation building blocks ----
const dashCurrency = { $ifNull: ['$curr_code', 'N/A'] };
const dashSumIf = (cond, value = 1) => ({ $sum: { $cond: [cond, value, 0] } });
const dashNonEmpty = (field) => ({ $cond: [{ $in: [{ $ifNull: [field, ''] }, ['']] }, null, field] });
// null *and* '' → the label the filter understands as "missing".
const dashOrMissing = (field, label) => ({ $cond: [{ $in: [{ $ifNull: [field, ''] }, ['']] }, label, field] });
// Payment type = `payment_type` when non-empty, else 'Other'. $ifNull alone lets '' through,
// which became a blank option (and a blank-label pick breaks the select's
// chips). One expression is shared by the list, the filter and the options.
// Only `payment_type` is read — the same field the Transaction Report export,
// the notification emails use — so the dashboard's counts
// per payment type can be cross-checked against them. The old fallback to
// payment_method_details.type moved orders between types (and out of 'Other')
// in a way none of those reports do.
const DASH_PAYMENT_TYPE_EXPR = { $ifNull: [dashNonEmpty('$payment_type'), 'Other'] };
// Acquirer key: the acquirer CODE, else the name, else 'N/A' — the same value
// the filter takes. Keyed on the code (the Transaction Report filters on it
// too) so one acquirer is one row however its display name was spelled on
// individual orders; the name is carried alongside for display only.
const DASH_ACQUIRER_LABEL_EXPR = {
    $cond: [
        { $in: [{ $ifNull: ['$acquirer', ''] }, ['']] },
        { $cond: [{ $in: [{ $ifNull: ['$acquirer_name', ''] }, ['']] }, 'N/A', '$acquirer_name'] },
        '$acquirer',
    ],
};
// Status label for grouping: null / '' → 'UNKNOWN' (matches the status filter).
const DASH_STATUS_EXPR = dashOrMissing('$status', 'UNKNOWN');

// Every status value seen in the data belongs to exactly one group, so
// the KPI strip adds up to Transactions. Sent to the UI as `statusGroups`
// so both sides classify identically.
const DASH_STATUS_GROUPS = {
    captured: ['CAPTURED'],
    failed: ['FAILED', 'FAIL', 'DECLINED', 'ISSUER_DECLINE'],
    pending: ['PENDING'],
    inProgress: ['INPROGRESS', 'AUTHORIZED', 'SENT_FOR_CAPTURE'],
    created: ['CREATED', 'INIT'],
    cancelled: ['CANCELLED', 'CANCEL', 'CUSTOMER_CANCELLED', 'DROPPED', 'DROPED', 'ABANDONED', 'SESSION_EXPIRED'],
    refunded: ['REFUNDED', 'PARTIAL_REFUNDED', 'REFUND_PENDING', 'SENT_FOR_REFUND'],
};
const dashIsGroup = (name) => ({ $in: ['$status', DASH_STATUS_GROUPS[name]] });
const DASH_IS_CAPTURED = { $eq: ['$status', 'CAPTURED'] };
const DASH_IS_FAILED = dashIsGroup('failed');
// Settlement is recorded by three different flows, each with its own
// field: settlement_status 'Settled', is_settled 'Y', and issettled true
// (the last is what the other dashboards read). Any of them = settled.
const DASH_IS_SETTLED = {
    $and: [DASH_IS_CAPTURED, {
        $or: [
            { $eq: ['$settlement_status', 'Settled'] },
            { $eq: ['$is_settled', 'Y'] },
            { $eq: ['$issettled', true] },
        ],
    }],
};

// One counter per status value, so every breakdown row can show the same
// per-status counts as the overview. Rows carry them as `st_<STATUS>`;
// dashWithRate folds those into `statusCounts: { STATUS: n }`.
// Statuses outside DASH_STATUS_GROUPS still need their own counter, or they show in the
// overview tiles (grouped straight off the data) but as 0 in every breakdown and the trend.
const DASH_EXTRA_STATUSES = ['INITIATED', 'TIMEOUT'];
const DASH_ALL_STATUSES = [...new Set([...Object.values(DASH_STATUS_GROUPS).flat(), ...DASH_EXTRA_STATUSES])];
// Counter field name for a status. '.', '$', '%' and NUL can't sit in a Mongo field
// name, so they are %-encoded (and decoded again by dashFoldStatusCounts).
const dashStatusKey = (st) => 'st_' + st.replace(/[.%$\0]/g, c => '%' + c.charCodeAt(0).toString(16).padStart(2, '0'));
const dashStatusFromKey = (key) => key.slice(3).replace(/%([0-9a-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
// $literal: a status that starts with '$' must not be read as a field path.
const dashStatusIs = (st) => dashSumIf({ $eq: ['$status', { $literal: st }] });
const DASH_STATUS_SUMS = {
    ...Object.fromEntries(DASH_ALL_STATUSES.map(st => [dashStatusKey(st), dashStatusIs(st)])),
    // Orders with no status are labelled UNKNOWN in the overview (DASH_STATUS_EXPR); count them here too.
    st_UNKNOWN: dashSumIf({ $in: [{ $ifNull: ['$status', ''] }, ['', 'UNKNOWN']] }),
};
const dashFoldStatusCounts = (row) => {
    const statusCounts = {};
    const rest = {};
    for (const [k, v] of Object.entries(row)) {
        if (k.startsWith('st_')) { if (v) statusCounts[dashStatusFromKey(k)] = v; } else rest[k] = v;
    }
    return { ...rest, statusCounts };
};

const DASH_CURRENCY_GROUP_FIELDS = {
    ...DASH_STATUS_SUMS,
    count: { $sum: 1 },
    amount: { $sum: '$amount' },
    capturedCount: dashSumIf(DASH_IS_CAPTURED),
    capturedAmount: dashSumIf(DASH_IS_CAPTURED, '$amount'),
    failedCount: dashSumIf(DASH_IS_FAILED),
    failedAmount: dashSumIf(DASH_IS_FAILED, '$amount'),
    pendingCount: dashSumIf(dashIsGroup('pending')),
    inProgressCount: dashSumIf(dashIsGroup('inProgress')),
    cancelledCount: dashSumIf(dashIsGroup('cancelled')),
    refundedCount: dashSumIf(dashIsGroup('refunded')),
    refundedAmount: dashSumIf(dashIsGroup('refunded'), '$amount'),
};
// Same fields, re-summed from an earlier $group's output.
const DASH_RESUM_GROUP_FIELDS = Object.fromEntries(Object.keys(DASH_CURRENCY_GROUP_FIELDS).map(k => [k, { $sum: `$${k}` }]));

// The overview tiles and table columns list every status found on the orders, so
// every breakdown needs a counter for each of them — a status missing here would
// show as a column of zeros. Adds a counter for each status in range that has none
// (idempotent; the objects above are shared by all the dashboard pipelines).
async function dashRegisterStatuses(matchStage) {
    try {
        const found = await orders_model.distinct('status', matchStage);
        for (const st of found) {
            if (typeof st !== 'string' || !st.trim()) continue;
            const key = dashStatusKey(st);
            if (key in DASH_STATUS_SUMS) continue;
            DASH_STATUS_SUMS[key] = dashStatusIs(st);
            DASH_CURRENCY_GROUP_FIELDS[key] = DASH_STATUS_SUMS[key];
            DASH_RESUM_GROUP_FIELDS[key] = { $sum: `$${key}` };
        }
    } catch (error) { // NOSONAR
        console.error('dashRegisterStatuses failed, using the built-in status list:', error.message);
    }
}

// Count of every status bucket — shared by the KPI strip and its previous-period twin.
const dashKpiGroupFields = () => ({
    _id: null,
    total: { $sum: 1 },
    captured: dashSumIf(DASH_IS_CAPTURED),
    failed: dashSumIf(DASH_IS_FAILED),
    pending: dashSumIf(dashIsGroup('pending')),
    inProgress: dashSumIf(dashIsGroup('inProgress')),
    created: dashSumIf(dashIsGroup('created')),
    cancelled: dashSumIf(dashIsGroup('cancelled')),
    refunded: dashSumIf(dashIsGroup('refunded')),
});

const DASH_HAS_FAILURE_REASON = { 'failure_reason.message': { $exists: true, $nin: [null, ''] } };
const DASH_HAS_BIN = { 'mrt_card_bin.from': { $exists: true, $nin: [null, ''] } };
const DASH_BY_COUNT_DESC = [{ $sort: { count: -1, _id: 1 } }];

// Previous period of equal length, immediately before `start` — powers
// the "vs previous period" deltas on the KPI strip. Like-for-like: when the
// range runs into the future the previous period is cut at the same elapsed
// point ("Today" at 18:10 compares against yesterday 00:00–18:10).
function dashPreviousPeriod(start, end, now) {
    const periodMs = end.getTime() - start.getTime() + 1;
    const isPartial = end.getTime() > now.getTime();
    const elapsedMs = isPartial ? Math.max(now.getTime() - start.getTime(), 0) : periodMs - 1;
    const prevStart = new Date(start.getTime() - periodMs);
    return { prevStart, prevEnd: new Date(prevStart.getTime() + elapsedMs), isPartial };
}

const dashSortByCount = { $sort: { count: -1 } };
const dashGroupBy = (id, fields) => ({ $group: { _id: id, ...fields } });

// ---- Facets: each returns a group of related sub-pipelines ----
function dashOverviewFacets(trendFormat) {
    return {
        kpiCounts: [{ $group: dashKpiGroupFields() }],
        byCurrency: [
            dashGroupBy(dashCurrency, {
                ...DASH_CURRENCY_GROUP_FIELDS,
                // Settlement position of captured volume, in the order currency.
                settledCount: dashSumIf(DASH_IS_SETTLED),
                settledAmount: dashSumIf(DASH_IS_SETTLED, '$amount'),
                // Actual refunded value (partial refunds included), not the order amount.
                refundedValue: { $sum: { $ifNull: ['$refunded_amount', 0] } },
            }),
            dashSortByCount,
        ],
        byStatus: [
            dashGroupBy({ status: '$status', currency: dashCurrency }, { count: { $sum: 1 }, amount: { $sum: '$amount' } }),
            dashSortByCount,
        ],
        trend: [
            dashGroupBy(
                { $dateToString: { format: trendFormat, date: '$createdAt', timezone } },
                { ...DASH_STATUS_SUMS, count: { $sum: 1 }, capturedCount: dashSumIf(DASH_IS_CAPTURED), failedCount: dashSumIf(DASH_IS_FAILED) },
            ),
            { $sort: { _id: 1 } },
        ],
    };
}

function dashBreakdownFacets() {
    // $toString: ids may be stored as ObjectId or string — one merchant, one row
    const merchantId = { $toString: '$merchant.id' };
    return {
        byMerchant: [
            dashGroupBy({ id: merchantId, name: '$merchant.name', currency: dashCurrency }, DASH_CURRENCY_GROUP_FIELDS),
            dashSortByCount,
        ],
        byAcquirer: [
            dashGroupBy(
                { label: DASH_ACQUIRER_LABEL_EXPR, currency: dashCurrency },
                { ...DASH_CURRENCY_GROUP_FIELDS, acquirerName: { $max: '$acquirer_name' } },
            ),
            dashSortByCount,
        ],
        // Terminal name lives in `terminals`, keyed by api_key. Group by api_key
        // first, look the name up once per key instead of once per order, then
        // merge keys sharing a name.
        byTerminal: [
            dashGroupBy(
                { apiKey: '$api_key', currency: dashCurrency, merchantId, merchantName: '$merchant.name' },
                DASH_CURRENCY_GROUP_FIELDS,
            ),
            { $lookup: { from: 'terminals', localField: '_id.apiKey', foreignField: 'api_key', as: 'terminalData' } },
            dashGroupBy({
                name: { $ifNull: [{ $arrayElemAt: ['$terminalData.name', 0] }, 'Default'] },
                currency: '$_id.currency',
                merchantId: '$_id.merchantId',
                merchantName: '$_id.merchantName',
            }, DASH_RESUM_GROUP_FIELDS),
            dashSortByCount,
        ],
        byPaymentType: [
            dashGroupBy({ type: DASH_PAYMENT_TYPE_EXPR, currency: dashCurrency }, DASH_CURRENCY_GROUP_FIELDS),
            dashSortByCount,
        ],
    };
}

function dashFailureAndCardFacets() {
    return {
        // Only rows with a real failure reason.
        byFailureReason: [
            { $match: DASH_HAS_FAILURE_REASON },
            dashGroupBy({
                message: '$failure_reason.message',
                code: '$failure_reason.code',
                source: '$failure_reason.source',
                step: '$failure_reason.step',
                currency: dashCurrency,
            }, { count: { $sum: 1 }, amount: { $sum: '$amount' } }),
            dashSortByCount,
        ],
        // Card scheme & type (counts only — schemes span currencies).
        byCardScheme: [
            { $match: DASH_HAS_BIN },
            dashGroupBy(
                { scheme: '$mrt_card_bin.scheme', cardType: '$mrt_card_bin.cardType' },
                { ...DASH_STATUS_SUMS, count: { $sum: 1 }, capturedCount: dashSumIf(DASH_IS_CAPTURED), failedCount: dashSumIf(DASH_IS_FAILED) },
            ),
            dashSortByCount,
        ],
        // Coverage of the failure / BIN sections, so nothing is silently left out.
        failureReasonTotal: [{ $match: DASH_HAS_FAILURE_REASON }, { $count: 'n' }],
        failedWithoutReason: [
            { $match: { status: { $in: DASH_STATUS_GROUPS.failed }, 'failure_reason.message': { $in: [null, ''] } } },
            dashGroupBy(dashCurrency, { count: { $sum: 1 }, amount: { $sum: '$amount' } }),
            dashSortByCount,
        ],
        noBinCount: [{ $match: { 'mrt_card_bin.from': { $in: [null, ''] } } }, { $count: 'n' }],
    };
}

// Status re-check (reconciliation): transactions the scheduler had to
// re-query with the acquirer (cronjob.attempts > 0).
function dashRecheckFacets(now) {
    const rechecked = { $match: { 'cronjob.attempts': { $gt: 0 } } };
    const queueStatuses = [...DASH_STATUS_GROUPS.created, ...DASH_STATUS_GROUPS.pending, ...DASH_STATUS_GROUPS.inProgress];
    return {
        recheckByStatus: [
            rechecked,
            dashGroupBy(DASH_STATUS_EXPR, {
                count: { $sum: 1 },
                avgAttempts: { $avg: '$cronjob.attempts' },
                maxAttempts: { $max: '$cronjob.attempts' },
            }),
            dashSortByCount,
        ],
        recheckByAttempts: [
            rechecked,
            {
                $bucket: {
                    groupBy: '$cronjob.attempts',
                    boundaries: [1, 2, 6, 21, Number.MAX_SAFE_INTEGER],
                    default: 'other',
                    output: { count: { $sum: 1 }, capturedCount: dashSumIf(DASH_IS_CAPTURED), failedCount: dashSumIf(DASH_IS_FAILED) },
                },
            },
        ],
        recheckRecovered: [
            { $match: { 'cronjob.attempts': { $gt: 0 }, status: 'CAPTURED' } },
            dashGroupBy(dashCurrency, { count: { $sum: 1 }, amount: { $sum: '$amount' } }),
            dashSortByCount,
        ],
        recheckQueue: [
            {
                $match: {
                    status: { $in: queueStatuses },
                    'cronjob.skip_scheduler_status': { $ne: true },
                    'cronjob.next_scheduler_time': { $gte: now },
                },
            },
            { $count: 'n' },
        ],
    };
}

const dashCountIf = (cond) => ({ $sum: { $cond: [cond, 1, 0] } });

// Customer behaviour: aggregate counts only. Grouped by customer_email inside
// the pipeline; no email or other personal data ever leaves the database.
function dashCustomerFacets() {
    const failedGt0 = { $gt: ['$failed', 0] };
    const capturedGt0 = { $gt: ['$captured', 0] };
    return {
        customerStats: [
            { $match: { customer_email: { $nin: [null, ''] } } },
            dashGroupBy(
                // "A@x.com " and "a@x.com" are the same customer
                { $toLower: { $trim: { input: { $toString: '$customer_email' } } } },
                { n: { $sum: 1 }, captured: dashSumIf(DASH_IS_CAPTURED), failed: dashSumIf(DASH_IS_FAILED) },
            ),
            dashGroupBy(null, {
                customers: { $sum: 1 },
                transactions: { $sum: '$n' },
                repeat: dashCountIf({ $gt: ['$n', 1] }),
                payingCustomers: dashCountIf(capturedGt0),
                withFailure: dashCountIf(failedGt0),
                failedThenPaid: dashCountIf({ $and: [failedGt0, capturedGt0] }),
                onlyFailed: dashCountIf({ $and: [failedGt0, { $eq: ['$captured', 0] }] }),
                maxPerCustomer: { $max: '$n' },
                band1: dashCountIf({ $eq: ['$n', 1] }),
                band2to3: dashCountIf({ $and: [{ $gte: ['$n', 2] }, { $lte: ['$n', 3] }] }),
                band4to9: dashCountIf({ $and: [{ $gte: ['$n', 4] }, { $lte: ['$n', 9] }] }),
                band10plus: dashCountIf({ $gte: ['$n', 10] }),
            }),
        ],
        noCustomerEmail: [{ $match: { customer_email: { $in: [null, ''] } } }, { $count: 'n' }],
    };
}

// Distinct entity counts for the section subtitles ("132 merchants").
function dashEntityCountFacets() {
    return {
        merchantCount: [{ $group: { _id: { $toString: '$merchant.id' } } }, { $count: 'n' }],
        acquirerCount: [{ $group: { _id: DASH_ACQUIRER_LABEL_EXPR } }, { $count: 'n' }],
        terminalCount: [{ $group: { _id: '$api_key' } }, { $count: 'n' }],
        paymentTypeCount: [{ $group: { _id: DASH_PAYMENT_TYPE_EXPR } }, { $count: 'n' }],
        failureReasonCount: [
            { $match: DASH_HAS_FAILURE_REASON },
            { $group: { _id: '$failure_reason.message' } },
            { $count: 'n' },
        ],
        cardBinCount: [{ $match: DASH_HAS_BIN }, { $group: { _id: '$mrt_card_bin.from' } }, { $count: 'n' }],
    };
}

// ---- Aggregation runners ----
const dashAggregate = (pipeline) => orders_model.aggregate(pipeline).allowDiskUse(true);

// High-cardinality lists (terminal x payment type x currency, and BIN x
// scheme x type x currency) run as their own aggregations, in parallel,
// so the single $facet result document stays well under MongoDB's 16MB
// document limit now that no list is capped.
function dashByTerminalMethod(matchStage) {
    return dashAggregate([
        { $match: matchStage },
        dashGroupBy({ apiKey: '$api_key', type: DASH_PAYMENT_TYPE_EXPR, currency: dashCurrency }, {
            count: { $sum: 1 },
            amount: { $sum: '$amount' },
        }),
        // Lookup per api_key group, not per order.
        { $lookup: { from: 'terminals', localField: '_id.apiKey', foreignField: 'api_key', as: 'terminalData' } },
        dashGroupBy({
            terminal: { $ifNull: [{ $arrayElemAt: ['$terminalData.name', 0] }, 'Default'] },
            type: '$_id.type',
            currency: '$_id.currency',
        }, { count: { $sum: '$count' }, amount: { $sum: '$amount' } }),
    ]);
}

function dashByCardBin(matchStage) {
    return dashAggregate([
        { $match: matchStage },
        { $match: DASH_HAS_BIN },
        dashGroupBy({
            bin: '$mrt_card_bin.from',
            scheme: '$mrt_card_bin.scheme',
            cardType: '$mrt_card_bin.cardType',
            type: '$mrt_card_bin.type',
            description: '$mrt_card_bin.description',
            currency: dashCurrency,
        }, DASH_CURRENCY_GROUP_FIELDS),
        dashSortByCount,
    ]);
}

// Acquirer / supplier response texts, per acquirer and final status.
function dashSupplierResponses(matchStage) {
    return dashAggregate([
        { $match: matchStage },
        { $match: { supplier_message: { $nin: [null, ''] } } },
        dashGroupBy({
            message: '$supplier_message',
            acquirer: { $ifNull: ['$acquirer_name', { $ifNull: ['$acquirer', 'N/A'] }] },
            status: DASH_STATUS_EXPR,
        }, { count: { $sum: 1 } }),
        dashSortByCount,
    ]);
}

function dashPreviousKpi(matchStage, prevStart, prevEnd) {
    return orders_model.aggregate([
        { $match: { ...matchStage, createdAt: { $gte: prevStart, $lte: prevEnd } } },
        { $group: dashKpiGroupFields() },
    ]);
}

// Only the order fields the dashboard pipelines read. Orders are large
// documents (payment details, logs, …); projecting right after the $match keeps
// every later stage working on small rows instead of copying whole orders.
const DASH_PROJECT_FIELDS = {
    $project: {
        createdAt: 1, status: 1, curr_code: 1, amount: 1, refunded_amount: 1,
        'merchant.id': 1, 'merchant.name': 1, acquirer: 1, acquirer_name: 1, api_key: 1, payment_type: 1,
        settlement_status: 1, is_settled: 1, issettled: 1, customer_email: 1,
        'failure_reason.message': 1, 'failure_reason.code': 1, 'failure_reason.source': 1, 'failure_reason.step': 1,
        'mrt_card_bin.from': 1, 'mrt_card_bin.scheme': 1, 'mrt_card_bin.cardType': 1, 'mrt_card_bin.type': 1, 'mrt_card_bin.description': 1,
    },
};

// $facet pushes every row through all of its sub-pipelines one after another on
// a single thread. Splitting the sub-pipelines into three independent
// aggregations lets MongoDB run them side by side; the results are merged back
// into the one-document shape the rest of the handler expects.
function dashMainFacet(matchStage, trendFormat) {
    const run = (facets) => dashAggregate([{ $match: matchStage }, DASH_PROJECT_FIELDS, { $facet: facets }]);
    return Promise.all([
        run({ ...dashOverviewFacets(trendFormat), ...dashBreakdownFacets() }),
        run({ ...dashFailureAndCardFacets(), ...dashEntityCountFacets() }),
        run(dashCustomerFacets()),
    ]).then(parts => [Object.assign({}, ...parts.map(r => r[0] || {}))]);
}

// Dropdown options: distinct values in the base scope, most used first.
function dashFilterOptions(baseMatch) {
    const countBy = (id) => [{ $group: { _id: id, count: { $sum: 1 } } }, ...DASH_BY_COUNT_DESC];
    return dashAggregate([
        { $match: baseMatch },
        {
            $facet: {
                currencies: countBy(dashOrMissing('$curr_code', 'N/A')),
                statuses: countBy(DASH_STATUS_EXPR),
                paymentTypes: countBy(DASH_PAYMENT_TYPE_EXPR),
                terminals: [
                    { $group: { _id: '$api_key', count: { $sum: 1 } } },
                    { $lookup: { from: 'terminals', localField: '_id', foreignField: 'api_key', as: 't' } },
                    dashGroupBy(
                        { $ifNull: [dashNonEmpty({ $arrayElemAt: ['$t.name', 0] }), 'Default'] },
                        { count: { $sum: '$count' } },
                    ),
                    ...DASH_BY_COUNT_DESC,
                ],
            },
        },
    ]);
}

// Merchant options: merchants that actually have orders in the range —
// including inactive ones, which the active-only merchant list omits.
function dashMerchantOptions(scopeNoMerchant) {
    return dashAggregate([
        { $match: scopeNoMerchant },
        { $group: { _id: { $toString: '$merchant.id' }, name: { $last: '$merchant.name' }, count: { $sum: 1 } } },
        { $match: { _id: { $nin: [null, ''] } } },
        ...DASH_BY_COUNT_DESC,
    ]);
}

// Acquirer options come from the orders themselves (the acquirer master
// list's codes don't appear on orders), without the acquirer filter so
// picking one doesn't hide the others.
function dashAcquirerOptions(scopeNoAcquirer) {
    return dashAggregate([
        { $match: scopeNoAcquirer },
        { $group: { _id: DASH_ACQUIRER_LABEL_EXPR, name: { $max: '$acquirer_name' }, count: { $sum: 1 } } },
        ...DASH_BY_COUNT_DESC,
    ]);
}

// ---- Response shaping ----
const DASH_EMPTY_KPI = { total: 0, captured: 0, failed: 0, pending: 0, inProgress: 0, created: 0, cancelled: 0, refunded: 0 };
const DASH_KPI_BUCKETS = ['captured', 'failed', 'pending', 'inProgress', 'created', 'cancelled', 'refunded'];

const dashRate = (part, total) => (total > 0 ? (part / total) * 100 : 0);
const dashOptionList = (rows) => (rows || []).map(r => ({ value: String(r._id), count: r.count }));
const dashWithRate = (rows, extract) => (rows || []).map(r => {
    const { _id, ...row } = dashFoldStatusCounts(extract(r));
    return { ...row, successRate: dashRate(row.capturedCount, row.count) };
});
const dashStripId = (row, empty) => {
    const { _id, ...rest } = row || { _id: null, ...empty };
    return rest;
};
const dashCurrencyAmount = (r) => ({ currency: r._id, count: r.count, amount: r.amount });

function dashKpiSection(kpi) {
    const bucketed = DASH_KPI_BUCKETS.reduce((sum, key) => sum + (kpi[key] || 0), 0);
    return {
        ...kpi,
        other: Math.max((kpi.total || 0) - bucketed, 0),
        successRate: dashRate(kpi.captured, kpi.total),
    };
}

// Suspended / inactive / not-yet-live merchants and acquirers don't belong in
// the filter dropdowns. Merchant.status is a string ('Approved' is live;
// 'Suspended', 'Registered' ... are not); acquirer.status is a boolean, or the
// strings 'Active' / 'InActive' / 'Suspended' on older records. Only values that
// MATCH a master record in a non-active state are dropped — a label with no
// master record (e.g. 'N/A', or a legacy name) is kept so no order is unreachable.
const dashIsActiveAcquirer = (a) => a.status === true || String(a.status).toLowerCase() === 'active';
// Denylist, not allowlist: Merchant.status has no single vocabulary across records,
// so only values that clearly mean "not live" hide a merchant; anything else
// (including a missing status) stays selectable instead of emptying the dropdown.
const DASH_INACTIVE_MERCHANT_STATUSES = new Set([
    'suspended', 'inactive', 'blocked', 'registered', 'rejected', 'terminated', 'closed', 'deactivated', 'd',
]);
const dashIsActiveMerchant = (m) => !DASH_INACTIVE_MERCHANT_STATUSES.has(String(m.status ?? '').trim().toLowerCase());
async function dashInactiveEntities() {
    const [merchants, acquirers] = await Promise.all([
        Merchant.find({}, { status: 1 }).lean(),
        acquirer.find({}, { name: 1, code: 1, status: 1 }).lean(),
    ]);
    const inactiveMerchantIds = new Set(merchants.filter(m => !dashIsActiveMerchant(m)).map(m => String(m._id)));
    const norm = (v) => String(v ?? '').trim().toUpperCase();
    const inactiveAcquirers = new Set();
    const activeAcquirers = new Set();
    for (const a of acquirers) {
        const target = dashIsActiveAcquirer(a) ? activeAcquirers : inactiveAcquirers;
        [a.name, a.code].forEach(v => v && target.add(norm(v)));
    }
    // A name/code shared with an active acquirer stays selectable.
    activeAcquirers.forEach(v => inactiveAcquirers.delete(v));
    return {
        inactiveMerchantIds,
        isInactiveAcquirer: (label) => inactiveAcquirers.has(norm(label)),
    };
}

function dashFilterOptionsSection(opts, acquirerRows, merchantRows, inactive) {
    return {
        currencies: dashOptionList(opts.currencies),
        statuses: dashOptionList(opts.statuses),
        paymentTypes: dashOptionList(opts.paymentTypes),
        terminals: dashOptionList(opts.terminals),
        acquirers: (acquirerRows || []).filter(r => !inactive?.isInactiveAcquirer(r._id) && !inactive?.isInactiveAcquirer(r.name))
            .map(r => ({ value: String(r._id), name: r.name || null, count: r.count })),
        merchants: (merchantRows || [])
            .filter(r => !inactive?.inactiveMerchantIds.has(String(r._id)))
            .map(r => ({ value: String(r._id), name: r.name || 'N/A', count: r.count })),
    };
}

function dashRecheckSection(facets, countOf) {
    return {
        byStatus: (facets.recheckByStatus || []).map(r => ({
            status: r._id, count: r.count, avgAttempts: r.avgAttempts || 0, maxAttempts: r.maxAttempts || 0,
        })),
        byAttempts: (facets.recheckByAttempts || []).map(r => ({
            // $bucket _id is the lower bound: 1 | 2 | 6 | 21
            from: r._id, count: r.count, capturedCount: r.capturedCount, failedCount: r.failedCount,
        })),
        recovered: (facets.recheckRecovered || []).map(dashCurrencyAmount),
        inQueue: countOf('recheckQueue'),
    };
}

function dashCountsSection(countOf) {
    return {
        merchants: countOf('merchantCount'),
        acquirers: countOf('acquirerCount'),
        terminals: countOf('terminalCount'),
        paymentTypes: countOf('paymentTypeCount'),
        failureReasons: countOf('failureReasonCount'),
        cardBins: countOf('cardBinCount'),
        failureReasonTotal: countOf('failureReasonTotal'),
        noBinData: countOf('noBinCount'),
    };
}

function dashBreakdownSections(facets) {
    return {
        byCurrency: dashWithRate(facets.byCurrency, r => ({ currency: r._id, ...r })),
        byStatus: (facets.byStatus || []).map(r => ({ status: r._id.status, currency: r._id.currency, count: r.count, amount: r.amount })),
        byMerchant: dashWithRate(facets.byMerchant, r => ({ merchantId: r._id.id, name: r._id.name || 'N/A', currency: r._id.currency, ...r })),
        // `label` is what the Acquirer filter / drill-down takes.
        byAcquirer: dashWithRate(facets.byAcquirer, r => ({
            code: r._id.label, label: r._id.label, name: r.acquirerName || r._id.label, currency: r._id.currency, ...r,
        })),
        byTerminal: dashWithRate(facets.byTerminal, r => ({
            name: r._id.name, currency: r._id.currency,
            merchantId: r._id.merchantId || null, merchantName: r._id.merchantName || 'N/A',
            ...r,
        })),
        byTerminalMethod: (facets.byTerminalMethod || []).map(r => ({
            terminal: r._id.terminal, type: r._id.type, currency: r._id.currency, count: r.count, amount: r.amount,
        })),
        byPaymentType: dashWithRate(facets.byPaymentType, r => ({ type: r._id.type, currency: r._id.currency, ...r })),
    };
}

function dashFailureAndCardSections(facets) {
    return {
        byFailureReason: (facets.byFailureReason || []).map(r => ({
            message: r._id.message, code: r._id.code || null, source: r._id.source || null, step: r._id.step || null,
            currency: r._id.currency, count: r.count, amount: r.amount,
        })),
        byCardScheme: dashWithRate(facets.byCardScheme, r => ({
            scheme: r._id.scheme || 'Unknown', cardType: r._id.cardType || null, ...r,
        })),
        byCardBin: dashWithRate(facets.byCardBin, r => ({
            bin: r._id.bin, scheme: r._id.scheme || null, cardType: r._id.cardType || null,
            type: r._id.type || null, description: r._id.description || null, currency: r._id.currency, ...r,
        })),
    };
}

function dashTrendSection(facets, granularity) {
    return {
        granularity,
        points: (facets.trend || []).map(r => {
            const { statusCounts } = dashFoldStatusCounts(r);
            return { bucket: r._id, count: r.count, capturedCount: r.capturedCount, failedCount: r.failedCount, statusCounts };
        }),
    };
}

// Dashboard dropdown options, served separately from the summary so the
// pickers always list every merchant / terminal / acquirer / currency /
// status / payment type in the date range — never narrowed by the filters
// currently applied.
// No payment-type master exists, so the known codes are listed here and
// unioned with whatever the orders in range actually carry.
const DASH_KNOWN_PAYMENT_TYPES = [
    'CARD', 'CC', 'DC', 'UPI', 'NB', 'WL', 'EMI', 'POINTS', 'POINT_TO_POINT', 'Points', 'APPLEPAY', 'SAMSUNGPAY', 'Other',
];

// The dashboard's aggregation building blocks, shared with the Payment Transaction Report's
// dashboard-section templates (services/reportSections.service.js) so both screens use the same
// status groups, success-rate maths and field definitions for the same orders.
module.exports.dashboardPipelines = {
    timezone,
    dashRegisterStatuses, dashMainFacet, dashByCardBin, dashPreviousPeriod, dashPreviousKpi,
    dashKpiSection, dashBreakdownSections, dashFailureAndCardSections, dashTrendSection, dashCountsSection,
    dashStripId, dashRate, dashAggregate, dashGroupBy, dashSumIf, dashCurrency,
    DASH_EMPTY_KPI, DASH_IS_CAPTURED, DASH_IS_FAILED, DASH_PAYMENT_TYPE_EXPR, DASH_STATUS_GROUPS,
    DASH_CURRENCY_GROUP_FIELDS,
};

module.exports.getDashboardFilterOptions = async function (req, res) {
    try {
        const { baseMatch } = await dashBuildScope({ fromDate: req.body?.fromDate, toDate: req.body?.toDate });
        const [fromOrders, acquirerRows, merchantRows, merchantMaster, terminalMaster, acquirerMaster, currencyMaster] = await Promise.all([
            dashFilterOptions(baseMatch),
            dashAcquirerOptions(baseMatch),
            dashMerchantOptions(baseMatch),
            Merchant.find({}, { name: 1, status: 1 }).lean(),
            terminalModel.find({}, { name: 1 }).lean(),
            acquirer.find({}, { name: 1, code: 1, status: 1 }).lean(),
            currencies_model.find({}, { code: 1 }).lean(),
        ]);
        const inactive = await dashInactiveEntities();
        const opts = dashFilterOptionsSection(fromOrders?.[0] || {}, acquirerRows, merchantRows, inactive);

        // Masters list everything that exists; orders add values the masters
        // don't carry (inactive merchants, legacy labels). Distinct by value.
        const union = (...lists) => {
            const seen = new Set();
            return lists.flat().filter(o => o.value && !seen.has(o.value) && seen.add(o.value));
        };
        const byName = (a, b) => String(a.name ?? a.value).localeCompare(String(b.name ?? b.value));
        const named = (rows, key) => rows.map(r => ({ value: String(r[key] || '').trim(), count: 0 }));
        // Status options are the statuses that actually occur in the range —
        // nothing padded in from DASH_STATUS_GROUPS — trimmed and de-duplicated
        // case-insensitively.
        const uniqueStatuses = (list) => {
            const seen = new Set();
            return list
                .map(o => ({ ...o, value: String(o.value ?? '').trim() }))
                .filter(o => o.value && !seen.has(o.value.toUpperCase()) && seen.add(o.value.toUpperCase()));
        };

        return res.success({
            currencies: union(opts.currencies, named(currencyMaster, 'code')),
            statuses: uniqueStatuses(opts.statuses),
            paymentTypes: union(opts.paymentTypes, DASH_KNOWN_PAYMENT_TYPES.map(value => ({ value, count: 0 }))),
            terminals: union(opts.terminals, named(terminalMaster, 'name'), [{ value: 'Default', count: 0 }]),
            // Orders only: master codes that never appear on an order would filter to nothing.
            acquirers: opts.acquirers,
            merchants: union(
                opts.merchants,
                merchantMaster.filter(dashIsActiveMerchant).map(m => ({ value: String(m._id), name: m.name || 'N/A', count: 0 })),
            ).sort(byName),
        }, 'Dashboard filter options fetched successfully');
    } catch (error) { // NOSONAR
        console.error('Error in getDashboardFilterOptions:', error);
        return res.error({ status: false, message: error.message || 'Failed to load dashboard filter options' });
    }
};

module.exports.getDashboardSummary = async function (req, res) {
    try {
        const scope = await dashBuildScope(req.body || {});
        const { start, end, matchStage } = scope;

        // Trend granularity: hourly for a single-day range, daily otherwise.
        const granularity = moment(end).diff(moment(start), 'hours') <= 24 ? 'hour' : 'day';
        const trendFormat = granularity === 'hour' ? '%Y-%m-%d %H:00' : '%Y-%m-%d';

        const now = new Date();
        const { prevStart, prevEnd, isPartial } = dashPreviousPeriod(start, end, now);

        // Only what the dashboard renders. The dropdown lists come from
        // getDashboardFilterOptions, and the supplier-response, re-check and
        // settlement-tracking blocks have no consumer, so none of them is
        // computed here (each was a separate scan of the orders in range).
        await dashRegisterStatuses(matchStage);
        const [result, previous, byTerminalMethod, byCardBin] = await Promise.all([
            dashMainFacet(matchStage, trendFormat),
            dashPreviousKpi(matchStage, prevStart, prevEnd),
            dashByTerminalMethod(matchStage),
            dashByCardBin(matchStage),
        ]);
        const facets = { ...(result[0] || {}), byTerminalMethod, byCardBin };
        const countOf = (key) => facets[key]?.[0]?.n || 0;
        const kpi = dashStripId(facets.kpiCounts?.[0], DASH_EMPTY_KPI);
        const prevKpi = dashStripId(previous?.[0], DASH_EMPTY_KPI);

        return res.success({
            filters: scope.filters,
            kpi: dashKpiSection(kpi),
            previousKpi: {
                ...prevKpi,
                successRate: dashRate(prevKpi.captured, prevKpi.total),
                fromDate: prevStart,
                toDate: prevEnd,
                // true when both windows were cut at the current time of day
                partial: isPartial,
                currentToDate: isPartial ? now : end,
            },
            generatedAt: now,
            counts: dashCountsSection(countOf),
            failedWithoutReason: (facets.failedWithoutReason || []).map(dashCurrencyAmount),
            customers: { ...dashStripId(facets.customerStats?.[0], {}), withoutEmail: countOf('noCustomerEmail') },
            ...dashBreakdownSections(facets),
            ...dashFailureAndCardSections(facets),
            trend: dashTrendSection(facets, granularity),
        }, 'Dashboard summary fetched successfully');
    } catch (error) { // NOSONAR
        console.error('Error in getDashboardSummary:', error);
        return res.error({ status: false, message: error.message || 'Failed to load dashboard summary' });
    }
};


module.exports.merchantMonthlyStatistics = async function (req, res) {
    let { merchantId, fromDate, toDate } = req.query;

    if (fromDate) {
        fromDate = new Date(moment(fromDate).tz(timezone).startOf("day").toISOString());
    } else {
        fromDate = new Date(moment().tz(timezone).startOf("day").toISOString());
    }
    if (toDate) {
        toDate = new Date(moment(toDate).tz(timezone).endOf("day").toISOString());
    } else {
        toDate = new Date(moment().tz(timezone).endOf("day").toISOString());
    }
    try {
        const pipeline = [
            {
                $match: {
                    createdAt: {
                        $gte: fromDate,
                        $lte: toDate,
                    },
                    status: "CAPTURED",
                    "merchant.id": new mongoose.Types.ObjectId(merchantId) // Ensure conversion to ObjectId if needed
                },
            },
            {
                $group: {
                    _id: {
                        $dateToString: {
                            format: "%m-%d", // Group by day in month
                            date: "$createdAt",
                            timezone: timezone,
                        },
                    },
                    amount: { $sum: "$amount" },
                    count: { $sum: 1 },
                    commission: { $sum: "$fees_details.total_tdr" },
                },
            },
            { $sort: { _id: 1 } }
        ];
        const merchantData = await orders_model.aggregate(pipeline);

        res.send({
            merchantMonthlyStatisticsData: merchantData,
        });
    }
    catch (error) { //NOSONAR
        console.error("Error in merchantMonthlyStatistics", error);
        res.status(500).send({ error: "Internal Server Error" });
    }

}
// Distinct acquirer_name values present on orders. The acquirer master doesn't
// list every acquirer that orders carry (e.g. PAYGLOCAL), so the Transactions
// Acquirer filter merges these in to match what the list/export actually return.
module.exports.orderAcquirerNames = async function (req, res) {
    try {
        const names = (await orders_model.distinct('acquirer_name'))
            .filter(n => typeof n === 'string' && n.trim() !== '');
        res.send(names);
    } catch (error) { // NOSONAR
        console.error('Error in orderAcquirerNames:', error);
        res.status(500).send({ status: false, message: error.message || 'Failed to load acquirer names' });
    }
};

// Terminal dropdown options for the Transactions filter. The generic /filter
// endpoint ignores `fields` for non-order models, so asking it for terminals
// returned every full document (including the logo image buffers) — large
// enough to time out on slower connections. This returns only name + api_key.
module.exports.terminalOptions = async function (req, res) {
    try {
        const rows = await terminalModel.find({}, { name: 1, api_key: 1 }).sort({ name: 1 }).lean();
        res.send(rows.map(t => ({ name: t.name, api_key: t.api_key })));
    } catch (error) { // NOSONAR
        console.error('Error in terminalOptions:', error);
        res.status(500).send({ status: false, message: error.message || 'Failed to load terminals' });
    }
};

module.exports.transactionsStatusCount = async function (req, res) {
    let filters = {};

    const orders_data = await orders_model.aggregate([{
        $match: filters,
    },
    {
        $group: {
            _id: "$status",
            amount: {
                $sum: "$amount"
            },
            count: {
                $count: {}
            },
        },
    },
    ]);
    res.send(orders_data);
};
module.exports.createEmailSchedulerConfig = async (req, res) => {
    try {
        const {
            _id,
            name,
            combination_name,
            email_ids,
            is_multiple,
            merchant_id,
            merchant_ids,
            status,
            frequency,
            report_type,
            doc_format,
        } = req.body;
        const configName = name || combination_name;

        // 1. Required‐fields check
            if (!configName || !Array.isArray(email_ids) || email_ids.length === 0 || !status) {
            return res
                .status(400)
                .json({ message: "Missing required fields: name (or combination_name), email_ids[], status" });
        }

        // 2. Merchant validation
        const merchantError = await validateMerchants(is_multiple, merchant_id, merchant_ids);
        if (merchantError) {
            return res.status(merchantError.code).json({ message: merchantError.message });
        }

        // 3. Check if this is an update operation (has _id)
        if (_id) {
            // Update existing scheduler by _id
            const existing = await EmailSchedulerConfig.findById(_id);

            if (!existing) {
                return res.status(404).json({ message: "Scheduler config not found" });
            }

            const saved = await updateConfig(existing, configName, {
                email_ids,
                is_multiple,
                merchant_id,
                merchant_ids,
                combination_name,
                status,
                frequency,
                doc_format,
                report_type,
            });
            triggerScheduler(frequency);
            return res.status(200).json({
                message: "Email Scheduler Config updated successfully",
                data: saved,
            });
        }

        // 4. Create new scheduler (no _id provided)
        const saved = await createConfig(configName, {
            email_ids,
            is_multiple,
            merchant_id,
            merchant_ids,
            combination_name,
            status,
            frequency,
            report_type,
            doc_format,
        });
        triggerScheduler(frequency, 'SUMMARY_SCHEDULER');
        return res.status(201).json({
            message: "Email Scheduler Config created successfully",
            data: saved,
        });

    } catch (error) { //NOSONAR
        console.error("Error in createEmailSchedulerConfig:", error);
        return res
            .status(500)
            .json({ message: "Internal server error", error: error.message });
    }
};

// — Helpers —

async function validateMerchants(isMultiple, merchantId, merchantIds) {
    if (isMultiple) {
        if (!Array.isArray(merchantIds) || merchantIds.length === 0) {
            return { code: 400, message: "Missing or empty merchant_ids for multiple merchants" };
        }
        const count = await Merchant.countDocuments({ _id: { $in: merchantIds } });
        if (count !== merchantIds.length) {
            return { code: 400, message: "One or more merchant_ids are invalid" };
        }
    } else {
        if (!merchantId) {
            return { code: 400, message: "Missing required field: merchant_id" };
        }
        const exists = await Merchant.exists({ _id: merchantId });
        if (!exists) {
            return { code: 404, message: "Merchant not found" };
        }
    }
    return null;
}

function findConfig(name, isMultiple, merchantId) {
    const query = isMultiple
        ? { name }
        : { name, merchant_id: merchantId };
    return EmailSchedulerConfig.findOne(query);
}

async function updateConfig(existing, name, params) {
    Object.assign(existing, {
        name,
        email_ids: params.email_ids,
        is_multiple: !!params.is_multiple,
        combination_name: params.combination_name,
        status: params.status,
        frequency: params.frequency,
        doc_format: params.doc_format,
        merchant_id: params.is_multiple ? undefined : params.merchant_id,
        report_type: params.report_type,
    });
    return existing.save();
}

async function createConfig(name, params) {
    const data = {
        name,
        email_ids: params.email_ids,
        is_multiple: !!params.is_multiple,
        combination_name: params.combination_name,
        status: params.status,
        frequency: params.frequency,
        report_type: params.report_type,
        doc_format: params.doc_format,
        ...(params.is_multiple
            ? { merchant_ids: params.merchant_ids }
            : { merchant_id: params.merchant_id }),
    };
    return new EmailSchedulerConfig(data).save();
}

function triggerScheduler(frequency, tmp_code) {
    const payload = tmp_code
        ? { frequency, tmp_code }
        : { frequency };
    axios
        .post(`${config.email_location}/api/trigger-scheduler`, payload)
        .catch(err => console.error("Trigger error:", err.message));
}


module.exports.getAllEmailSchedulerConfigs = async function (req, res) {
    try {
        const filters = req.query || {}; // Allow filtering based on query parameters

        // Retrieve all email scheduler configurations and populate merchant details
        const configs = await EmailSchedulerConfig.find(filters).sort({ _id: -1 }).populate("merchant_id", "name email website");

        res.status(200).json({ message: "Email Scheduler Configs retrieved successfully", data: configs });
    } catch (error) { //NOSONAR
        console.error("Error fetching EmailSchedulerConfigs:", error);
        res.status(500).json({ message: "Internal server error", error: error.message });
    }
};


// Get a specific Email Scheduler Config by ID
module.exports.getEmailSchedulerConfigById = async function (req, res) {
    try {
        const { id } = req.params;

        // Validate ID
        if (!id) {
            return res.status(400).json({ message: "Missing ID parameter" });
        }

        const config = await EmailSchedulerConfig.findById(id);

        if (!config) {
            return res.status(404).json({ message: "Email Scheduler Config not found" });
        }

        res.status(200).json({ message: "Email Scheduler Config retrieved successfully", data: config });
    } catch (error) { //NOSONAR
        console.error("Error fetching EmailSchedulerConfig by ID:", error);
        res.status(500).json({ message: "Internal server error", error: error.message });
    }
};

// Delete Email Scheduler Config by ID
module.exports.deleteEmailSchedulerConfig = async function (req, res) {
    try {
        const { id } = req.params;

        // Validate ID
        if (!id) {
            return res.status(400).json({ message: "Missing ID parameter" });
        }

        const config = await EmailSchedulerConfig.findById(id);

        if (!config) {
            return res.status(404).json({ message: "Email Scheduler Config not found" });
        }

        // Delete the configuration
        await EmailSchedulerConfig.findByIdAndDelete(id);

        res.status(200).json({ message: "Email Scheduler Config deleted successfully" });
    } catch (error) { //NOSONAR
        console.error("Error deleting EmailSchedulerConfig:", error);
        res.status(500).json({ message: "Internal server error", error: error.message });
    }
};

// Helper function to transform a log to return only required fields
const transformLog = (log) => ({
    merchantName: log.emailSchedulerConfig && log.emailSchedulerConfig._id && log.emailSchedulerConfig.name
        ? log.emailSchedulerConfig.name
        : 'N/A',
    emailIds: log.emailIds,
    errorMessage: log.errorMessage,
    emailSchedulerConfig: log.emailSchedulerConfig
        ? { id: log.emailSchedulerConfig._id, name: log.emailSchedulerConfig.name }
        : null,
    attachments: (log.attachments || []).map(att => att.filename),
    sentAt: log.sentAt,
    status: log.status
});

module.exports.getDailyEmailLogs = async (req, res) => {
    try {
        const merchantName = req.params.merchantName;

        // Fetch all scheduler configs for the given merchant
        const schedulerConfigs = await EmailSchedulerConfig.find({ name: merchantName }).select('name');
        if (!schedulerConfigs.length) {
            return res.status(404).json({ message: "No scheduler configurations found for this merchant" });
        }
        const schedulerConfigIds = schedulerConfigs.map(config => config._id);

        // Query daily email logs
        const dailyLogs = await DailyEmailLog.find({ emailSchedulerConfig: { $in: schedulerConfigIds } })
            .populate({
                path: 'emailSchedulerConfig',
                select: 'name merchant_id',
                populate: { path: 'merchant_id', select: 'name' }
            });

        const transformedLogs = dailyLogs.map(transformLog);

        return res.status(200).json({
            message: "Daily email logs retrieved successfully",
            data: transformedLogs
        });
    } catch (error) { //NOSONAR
        console.error("Error fetching daily email logs:", error);
        return res.status(500).json({ message: "Internal server error", error: error.message });
    }
};

module.exports.getWeeklyEmailLogs = async (req, res) => {
    try {
        const merchantName = req.params.merchantName;

        // Fetch all scheduler configs for the given merchant
        const schedulerConfigs = await EmailSchedulerConfig.find({ name: merchantName }).select('name');
        if (!schedulerConfigs.length) {
            return res.status(404).json({ message: "No scheduler configurations found for this merchant" });
        }
        const schedulerConfigIds = schedulerConfigs.map(config => config._id);

        // Query weekly email logs
        const weeklyLogs = await WeeklyEmailLog.find({ emailSchedulerConfig: { $in: schedulerConfigIds } })
            .populate({
                path: 'emailSchedulerConfig',
                select: 'name merchant_id',
                populate: { path: 'merchant_id', select: 'name' }
            });

        const transformedLogs = weeklyLogs.map(transformLog);

        return res.status(200).json({
            message: "Weekly email logs retrieved successfully",
            data: transformedLogs
        });
    } catch (error) { //NOSONAR
        console.error("Error fetching weekly email logs:", error);
        return res.status(500).json({ message: "Internal server error", error: error.message });
    }
};

module.exports.getMonthlyEmailLogs = async (req, res) => {
    try {
        const merchantName = req.params.merchantName;

        // Fetch all scheduler configs for the given merchant
        const schedulerConfigs = await EmailSchedulerConfig.find({ name: merchantName }).select('name');
        if (!schedulerConfigs.length) {
            return res.status(404).json({ message: "No scheduler configurations found for this merchant" });
        }
        const schedulerConfigIds = schedulerConfigs.map(config => config._id);

        // Query monthly email logs
        const monthlyLogs = await MonthlyEmailLog.find({ emailSchedulerConfig: { $in: schedulerConfigIds } })
            .populate({
                path: 'emailSchedulerConfig',
                select: 'name merchant_id',
                populate: { path: 'merchant_id', select: 'name' }
            });

        const transformedLogs = monthlyLogs.map(transformLog);

        return res.status(200).json({
            message: "Monthly email logs retrieved successfully",
            data: transformedLogs
        });
    } catch (error) { //NOSONAR
        console.error("Error fetching monthly email logs:", error);
        return res.status(500).json({ message: "Internal server error", error: error.message });
    }
};

module.exports.getEmailLogs = async (req, res) => {
    try {
        const merchantId = req.params.merchantId;

        // First, get all scheduler configurations for the given merchant
        const schedulerConfigs = await EmailSchedulerConfig.find({ merchant_id: merchantId }).select('_id');
        if (!schedulerConfigs.length) {
            return res.status(404).json({ message: "No scheduler configurations found for this merchant" });
        }
        const schedulerConfigIds = schedulerConfigs.map(config => config._id);

        // Query each log collection filtering by the scheduler config IDs
        const [dailyLogs, weeklyLogs, monthlyLogs] = await Promise.all([
            DailyEmailLog.find({ emailSchedulerConfig: { $in: schedulerConfigIds } })
                .populate({
                    path: 'emailSchedulerConfig',
                    select: 'name merchant_id',
                    populate: { path: 'merchant_id', select: 'name' }
                }),
            WeeklyEmailLog.find({ emailSchedulerConfig: { $in: schedulerConfigIds } })
                .populate({
                    path: 'emailSchedulerConfig',
                    select: 'name merchant_id',
                    populate: { path: 'merchant_id', select: 'name' }
                }),
            MonthlyEmailLog.find({ emailSchedulerConfig: { $in: schedulerConfigIds } })
                .populate({
                    path: 'emailSchedulerConfig',
                    select: 'name merchant_id',
                    populate: { path: 'merchant_id', select: 'name' }
                })
        ]);

        // Helper function to extract only the required fields
        const transformLog = (log) => ({
            merchantName: log.emailSchedulerConfig && log.emailSchedulerConfig.merchant_id
                ? log.emailSchedulerConfig.merchant_id.name
                : "N/A",
            emailIds: log.emailIds,
            errorMessage: log.errorMessage,
            emailSchedulerConfig: log.emailSchedulerConfig ? { id: log.emailSchedulerConfig._id, name: log.emailSchedulerConfig.name } : null,
            attachments: (log.attachments || []).map(att => att.filename),
            sentAt: log.sentAt,
            status: log.status,
            scheduleType: log.scheduleType
        });

        // Combine and transform logs from all three collections
        const allLogs = [
            ...dailyLogs.map(transformLog),
            ...weeklyLogs.map(transformLog),
            ...monthlyLogs.map(transformLog)
        ];

        // Optionally, sort logs by sentAt (descending order)
        allLogs.sort((a, b) => new Date(b.sentAt) - new Date(a.sentAt));

        return res.status(200).json({
            message: "Email logs retrieved successfully",
            data: allLogs
        });

    } catch (error) { //NOSONAR
        console.error("Error fetching email logs:", error);
        return res.status(500).json({ message: "Internal server error", error: error.message });
    }
};

module.exports.getInstantEmailLogsByMerchant = async (req, res) => {
    const merchantName = req.params.merchantName;
    try {
        // Find logs where the merchantNames array contains the provided merchant name
        const logs = await InstantEmailLog.find({ merchantNames: merchantName }).sort({ sentAt: -1 });
        return res.status(200).json({ logs });
    } catch (error) { //NOSONAR
        console.error("Error fetching instant email logs:", error);
        return res.status(500).json({ message: "Internal server error", error: error.message });
    }
};

module.exports.getAllEmailLogs = async (req, res) => {
    try {
        // Extract pagination parameters from query
        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 10;
        const sortBy = req.query.sortBy || 'sentAt';
        const sortOrder = req.query.sortOrder === 'asc' ? 1 : -1;

        // Calculate skip value for pagination
        const skip = (page - 1) * limit;

        // Create sort object
        const sortObj = {};
        sortObj[sortBy] = sortOrder;

        // Get total counts (lightweight operations)
        const [dailyCount, weeklyCount, monthlyCount, instantCount] = await Promise.all([
            DailyEmailLog.countDocuments(),
            WeeklyEmailLog.countDocuments(),
            MonthlyEmailLog.countDocuments(),
            InstantEmailLog.countDocuments()
        ]);

        const totalRecords = dailyCount + weeklyCount + monthlyCount + instantCount;

        // Calculate how many records to fetch from each collection for this page
        const recordsPerCollection = Math.ceil(limit / 4);
        const skipPerCollection = Math.floor(skip / 4);

        // Fetch limited data from each collection separately to avoid memory issues
        const [dailyLogs, weeklyLogs, monthlyLogs, instantLogs] = await Promise.all([
            DailyEmailLog.find()
                .populate({
                    path: 'emailSchedulerConfig',
                    populate: { path: 'merchant_id', model: 'merchant', select: 'name' }
                })
                .sort(sortObj)
                .skip(skipPerCollection)
                .limit(recordsPerCollection)
                .lean(), // Use lean() for better performance

            WeeklyEmailLog.find()
                .populate({
                    path: 'emailSchedulerConfig',
                    populate: { path: 'merchant_id', model: 'merchant', select: 'name' }
                })
                .sort(sortObj)
                .skip(skipPerCollection)
                .limit(recordsPerCollection)
                .lean(),

            MonthlyEmailLog.find()
                .populate({
                    path: 'emailSchedulerConfig',
                    populate: { path: 'merchant_id', model: 'merchant', select: 'name' }
                })
                .sort(sortObj)
                .skip(skipPerCollection)
                .limit(recordsPerCollection)
                .lean(),

            InstantEmailLog.find()
                .sort(sortObj)
                .skip(skipPerCollection)
                .limit(recordsPerCollection)
                .lean()
        ]);

        // Add schedule type and merge all logs
        const allLogs = [
            ...dailyLogs.map(log => ({ ...log, scheduleType: 'daily' })),
            ...weeklyLogs.map(log => ({ ...log, scheduleType: 'weekly' })),
            ...monthlyLogs.map(log => ({ ...log, scheduleType: 'monthly' })),
            ...instantLogs.map(log => ({ ...log, scheduleType: 'instant' }))
        ];

        // Sort merged logs by the specified criteria
        allLogs.sort((a, b) => {
            const aValue = new Date(a[sortBy]);
            const bValue = new Date(b[sortBy]);

            if (sortOrder === -1) {
                return bValue - aValue;
            } else {
                return aValue - bValue;
            }
        });

        // Take only the requested number of records
        const paginatedLogs = allLogs.slice(0, limit);

        // Normalize logs for the front-end
        const normalizedLogs = paginatedLogs.map(log => {
            // Use the log's scheduleType
            const logType = log.scheduleType || "instant";

            // Get email IDs (handles both "emailIDs" and "emailIds")
            const emailIds = log.emailIDs || log.emailIds || [];

            // For merchant names: if they don't exist, try to get it from the populated config
            let merchantNames = log.merchantNames || [];
            if ((!merchantNames || merchantNames.length === 0) && log.emailSchedulerConfig && log.emailSchedulerConfig.name) {
                merchantNames = [log.emailSchedulerConfig.name];
            }

            // Normalize attachments
            let attachments = [];
            if (Array.isArray(log.attachments)) {
                if (log.attachments.length > 0 && typeof log.attachments[0] === 'object' && log.attachments[0].filename) {
                    attachments = log.attachments.map(att => att.filename);
                } else {
                    attachments = log.attachments;
                }
            }

            return {
                ...log,
                logType,
                emailIds,
                merchantNames,
                attachments,
            };
        });

        return res.status(200).json({
            data: {
                logs: normalizedLogs,
                total: totalRecords
            }
        });
    } catch (error) { //NOSONAR
        console.error("Error fetching email logs:", error);
        return res.status(500).json({
            message: "Internal server error",
            error: error.message,
        });
    }
};

module.exports.sendInstantEmailReport = async (req, res) => {
    let data = req.body;
    try {
        const response = await axios.post(`${config.email_location}/api/instant-report-combined`, {
            data: data,
            tmp_code: "TRANSACTION_SUMMARY_SCHEDULER"
        });
        res.send({ status: 200, data: response.data });
    } catch (error) { //NOSONAR
        console.error("Error calling external API (update):", error.message);
        res.status(500).send({ status: 500, error: error.message });
    }
};

module.exports.generateReports = async function (req, res) {

    try {

        let filter = JSON.stringify(req.query);

        const resp = await new reports({
            filter,
            channel: "ADMIN"
        }).save()


        const ls = require("../services/reports");

        let report = await ls.generateOrderReports({
            ...req.query,
            id: resp._id
        });
        if (report) {
            res.json({
                data: resp,
                report
            })
        } else {
            res.json({
                data: resp
            })
        }
    } catch (error) { //NOSONAR
        console.log("error", error)
        res.status(500)
    }
};

module.exports.getReports = async function (req, res) {
    try {
        let id = req.body.id; // NOSONAR
        let pagesize = req.body.pagesize || 10;
        let sortby = req.body.sortby ? req.body.sortby : "_id";  // NOSONAR
        req.body.page = req.body.page ? req.body.page : 1;
        let skip = req.body.page ? req.body.page * pagesize - pagesize : 0;
        let sortdirection = req.body.sortdirection | -1;
        const data = await reports.aggregate([
            {
                $match: {
                    channel: "ADMIN"
                }
            },
            {
                $facet: {
                    paginated_result: [{
                        $sort: {
                            [sortby]: sortdirection
                        }
                    },
                    {
                        $skip: skip
                    },
                    {
                        $limit: pagesize
                    }

                    ],
                    totalCount: [{
                        $count: 'count'
                    }]


                }
            },

            {
                $unwind: "$totalCount"
            },



        ])


        let limit = data[0].totalCount.count;
        let total_pages =
            limit / pagesize > Math.floor(limit / pagesize) ?
                Math.floor(limit / pagesize) + 1 :
                Math.floor(limit / pagesize);

        res.send({
            items: data[0].paginated_result,
            total: limit,
            total_pages,
            current_page: req.body.page,
            status: data[0].status,
        });
    } catch (error) { //NOSONAR
        res.status(500)
    }
};

module.exports.showFile = async function (req, res) {
    try {

        const uploadDir = path.join(config.dirpath, '../uploads');
        // ---- if upload directory doesn't exist then create new directory  ----
        if (!fs.existsSync(uploadDir)) {
            fs.mkdirSync(uploadDir, {
                recursive: true
            });
        }
        const filePath = resolveInside(uploadDir, req.params.name);
        if (!filePath) {
            return res.status(400).send("Invalid file name");
        }
        const file = fs.readFileSync(filePath);
        res.writeHead(200, {
            "Content-Type": minetype(req.params.name)
        });

        res.end(file, "binary");
    } catch (error) { //NOSONAR
        res.status(404).end();
    }
};

module.exports.pdfReport = async function (req, res) {
    try {
        let jsonfile = req.params.name.split('.')[0];
        jsonfile = jsonfile + '.json';

        const uploadDir = path.join(config.dirpath, '../uploads');
        // ---- if upload directory doesn't exist then create new directory  ----
        if (!fs.existsSync(uploadDir)) {
            fs.mkdirSync(uploadDir, {
                recursive: true
            });
        }
        const filePath = resolveInside(uploadDir, jsonfile);
        if (!filePath) {
            return res.status(400).send("Invalid file name");
        }
        const file = fs.readFileSync(filePath);
        let reportdata = JSON.parse(file);
        res.render('pdfreport', {
            data: reportdata
        })


    } catch (error) { //NOSONAR
        res.status(500)
    }
};
module.exports.createScheduler = async function (req, res) {
    let model = loadModel(req.body.model);
    if (req.body && req.body.data) {

        const {
            success_flag,
            fail_flag,
            rows
        } = req.body.data
        const m = await model.updateOne({
            type: "scheduler_config",
        }, {
            success_flag,
            fail_flag,
            rows,
            type: "scheduler_config",
        }, {
            upsert: true
        });

        res.send(m);
    } else {
        res.send({
            status: false
        });
    }
}
module.exports.transactionUpdate = async function (req, res) {
    let model = loadModel(req.body.model);
    if (req.body && req.body.data) {
        const m = await model.updateOne({
            trans_id: req.body.data.order_id,
        }, {
            status: req.body.data.status ? "CAPTURED" : "FAIL",
            message: req.body.data.status ? "Manual Capture" : "Manual Fail"
        });
        res.send(m);
    } else {
        res.send({
            status: false
        });
    }
}

function replaceDate(obj) {
    for (let d of Object.keys(obj)) {
        if (typeof obj[d] == "object") {
            replaceData(obj[d]);
        } else {
            obj[d] = new Date(obj[d]);
        }
    }
    return obj;
}

function replaceData(obj) {
    for (let d of Object.keys(obj)) {
        if (typeof obj[d] == "object") {
            replaceData(obj[d]);
        } else {
            // Handle case-insensitive regex patterns
            if (typeof obj[d] === "string" && obj[d].startsWith("/") && obj[d].endsWith("/")) { // NOSONAR
                // Create case-insensitive regex for search patterns
                obj[d] = new RegExp(obj[d].substring(1, obj[d].length - 1), "i");
            }
        }
    }
    return obj;
}

function amountCalculation(result) {
    for (let data in result) {
        let order = result[data];
        order.amount = order.amount / 100;
    }
    return result;
}

function uploadfile(file) {
    return new Promise((resolve, reject) => {
        file.mv(file.name, function (err) {
            if (err) {
                resolve(null);
            }
            resolve(file.name);
        });
    });
}

function minetype(name) {
    name = name.substring(name.length - 3, name.length).toLowerCase();
    if (name == "gif") {
        return "image/gif";
    } else if (name == "peg") {
        return "image/jpeg";
    } else if (name == "png") {
        return "image/png";
    } else if (name == "jpg") {
        return "image/jpg";
    } else if (name == "mov") {
        return "video/quicktime ";
    } else if (name == "mp4") {
        return "video/mp4";
    } else if (name == "flv") {
        return "video/x-flv";
    } else if (name == "pdf") {
        return "application/pdf";
    } else if (name == "doc") {
        return "application/vnd.ms-xpsdocument";
    } else if (name == "docx") {
        return "application/vnd.ms-xpsdocument";
    } else if (name == "xls") {
        return "application/vnd.ms-excel";
    } else if (name == "csv") {
        return "text/csv";
    } else if (name == "aac") {
        return "application/octet-stream";
    }
}
module.exports.createDocument = async function (req, res) {
    let model = loadModel(req.params.model);
    if (req.body) {
        try {
            // A-quality audit writer: produces before→after old_data/new_data so
            // activity-log entries show the previous values (not null).
            const { logChange } = require("../utils/auditWrite");
            const fallbackName = req.params.model;

            if (req.body._id) {
                // Fetch the OLD document BEFORE the update so the audit trail
                // records the real previous values.
                const oldDoc = await model.findById(req.body._id).lean();
                if (!oldDoc) {
                    return res.send({ status: false, message: "Document not found" });
                }

                let m = await model.findByIdAndUpdate(req.body._id, req.body, { new: true });
                logChange({
                    req,
                    action: "Update",
                    fallbackName,
                    before: oldDoc || {},
                    after: m
                });
                return res.send({ status: true, data: m });
            } else {
                const existing = await model.findOne({ business_type: req.body.business_type }).lean();
                if (existing) {
                    let m = await model.findByIdAndUpdate(existing._id, req.body, { new: true });
                    logChange({
                        req,
                        action: "Update",
                        fallbackName,
                        before: existing,
                        after: m
                    });
                    return res.send({ status: true, data: m });
                } else {
                    let m = await new model(req.body).save();
                    logChange({
                        req,
                        action: "Create",
                        fallbackName,
                        before: {},
                        after: m
                    });
                    return res.send({ status: true, data: m });
                }
            }
        } catch (error) {
            return res.send({
                status: false,
                message: error.message
            });
        }
    } else {
        return res.send({
            status: false,
            message: "No data provided"
        });
    }
};

module.exports.updateSatus = async function (req, res) {
    const order_status = await orders_model.updateOne({
        _id: req.body.id
    }, {
        status: req.body.status,
        message: req.body.message
    });
    if (req.body.webhook == true) { // NOSONAR
        callWebhook(req.body.id);
    }
    res.send(order_status)
}

module.exports.updateUTRSatus = async function (req, res) {
    const utr_status = await utr_confirmation.updateOne({
        orderid: req.body.id
    }, {
        status: true
    });
    await orders_model.updateOne({
        orderid: req.body.id
    }, {
        acquirer_name: 'In House UPI QR'
    });
    res.send(utr_status)
}

module.exports.resendWebhook = async function (req, res) {
    if (req.body.id) {
        callWebhook(req.body.id);
    }
}

async function callWebhook(id) {
    const order_detail = await orders_model.findOne({
        _id: id
    })
    let merchantData = await merchant.findById(order_detail.merchant.id, {
        webhook: 1
    })

    if (merchantData) {
        merchantData = JSON.parse(JSON.stringify(merchantData));
        if (merchantData?.webhook?.url) {
            let respdata = {
                "amount": order_detail.amount / 100,
                "currency": "INR",
                "transactionId": order_detail.trans_id,
                "customer_details": {
                    "email": order_detail.customer_email,
                    "mobile": order_detail.customer_mobile
                },
                "orderId": order_detail.merchant_order_token,
                "payment_details": order_detail.payment_method_details,
                "status": order_detail.status,
                "message": order_detail.supplier_message,
            }
            let wd = {};
            try {
                const webhookresp = await axios.post(merchantData.webhook.url, respdata, {
                    timeout: 10000
                })
                wd = {
                    order_id: order_detail.trans_id,
                    data: respdata,
                    prev_status: {
                        status: order_detail.status
                    },
                    webhook_resp: webhookresp.data,
                    webhook_id: "",
                    status: true
                }
                new webhook_data(wd).save();
            } catch (e) { //NOSONAR
                console.log("Error in webhook post call: ", e);
                wd = {
                    order_id: order_detail.trans_id,
                    data: resp.data,
                    prev_status: {
                        status: order_detail.status
                    },
                    webhook_resp: e.message,
                    webhook_id: "",
                    status: false
                }
                new webhook_data(wd).save();
            }
            return wd;
        }

    }

}


module.exports.generateProfitandLoss = async function (req, res) {
    try {
        let pagesize = req.body.pagesize || 10;
        let sortby = req.body.sortby ? req.body.sortby : "_id";  // NOSONAR
        req.body.page = req.body.page ? req.body.page : 1;
        let skip = req.body.page ? req.body.page * pagesize - pagesize : 0;
        let sortdirection = req.body.sortdirection | -1;

        const {
            from_date,
            to_date,
            mrt_id
        } = req.body


        if (!from_date) {
            return res.status(400).json({
                message: "from_date is required"
            })
        }
        if (!to_date) {
            return res.status(400).json({
                message: "to_date is required"
            })
        }
        let matchQuery = {}


        if (from_date) {
            matchQuery["createdAt"] = {
                ...matchQuery["createdAt"],
                $gte: new Date(moment(from_date).tz(timezone).startOf("day").toISOString())
            }
        }

        if (to_date) {
            matchQuery["createdAt"] = {
                ...matchQuery["createdAt"],
                $lte: new Date(moment(to_date).tz(timezone).endOf("day").toISOString())
            }
        }


        if (mrt_id) {
            matchQuery["merchant.id"] = new mongoose.Types.ObjectId(mrt_id)
        }

        matchQuery["status"] = "CAPTURED"

        const order_data = await orders_model.aggregate(
            [{
                $match: matchQuery
            },

            {
                "$facet": {
                    result: [{
                        $sort: {
                            "createdAt": sortdirection
                        }
                    },
                    {
                        $skip: skip
                    },
                    {
                        $limit: pagesize
                    }
                    ],
                    totalCount: [{
                        $count: "count"
                    }],

                }

            },


            ]
        )




        let limit = order_data[0].totalCount;
        let total_pages = limit / pagesize > Math.floor(limit / pagesize) ?
            Math.floor(limit / pagesize) + 1 :
            Math.floor(limit / pagesize);





        if (!order_data.length) {
            return res.status(404).json({
                message: "No record found"
            })



        }

        res.json({
            items: order_data[0].result,
            total: limit,
            total_pages,
            current_page: req.body.page
        })


    } catch (error) { // NOSONAR
        console.log("Error in generateSettlement: ", error)
        res.sendStatus(500)
    }
};

module.exports.getMerchantMrtSummary = async function (req, res) { // NOSONAR
    try {
        let pagesize = req.body.pagesize || 5;
        let sortby = req.body.sortby ? req.body.sortby : "_id";  // NOSONAR
        req.body.page = req.body.page ? req.body.page : 1;
        let skip = req.body.page ? req.body.page * pagesize - pagesize : 0;
        let sortdirection = req.body.sortdirection | -1;

        const {
            from_date,
            to_date,
            mrt_id
        } = req.body
        let matchQuery = {}


        if (!from_date) {
            return res.status(400).json({
                message: "from_date is required"
            })
        }
        if (!to_date) {
            return res.status(400).json({
                message: "to_date is required"
            })
        }


        if (from_date) {
            matchQuery["createdAt"] = {
                ...matchQuery["createdAt"],
                $gte: new Date(moment(from_date).tz(timezone).startOf("day").toISOString())
            }
        }

        if (to_date) {
            matchQuery["createdAt"] = {
                ...matchQuery["createdAt"],
                $lte: new Date(moment(to_date).tz(timezone).endOf("day").toISOString())
            }
        }

        if (mrt_id) {
            matchQuery["merchant.id"] = new mongoose.Types.ObjectId(mrt_id)
        }

        matchQuery["status"] = "CAPTURED"



        const order_data = await orders_model.aggregate(
            [{
                $match: matchQuery
            },

            {
                "$facet": {
                    result: [{
                        $sort: {
                            "createdAt": sortdirection
                        }
                    },
                    {
                        $skip: skip
                    },
                    {
                        $limit: pagesize
                    }

                    ],
                    merch_group: [{
                        "$group": {
                            _id: "$merchant.id",
                            total_amount: {
                                "$sum": "$amount"
                            },
                            count: {
                                $count: {}
                            },
                            txn_id: {
                                $first: '$trans_id'
                            },
                            merchant_name: {
                                $first: '$merchant.name'
                            },
                            total_tdr: {
                                $sum: {
                                    $cond: [{
                                        $and: [{
                                            $ne: ["$fees_details.total_tdr", NaN]
                                        }, {
                                            $ne: ["$fees_details.total_tdr", null]
                                        }]
                                    }, "$fees_details.total_tdr", 0]
                                }
                            }


                        },


                    },
                    {
                        "$group": {
                            _id: null,
                            total_tdr: {
                                $sum: "$total_tdr"
                            },
                            data: {
                                $push: "$$ROOT"
                            },
                            tot_count: {
                                $count: {}
                            }


                        }
                    }

                    ],



                }

            }

            ]
        )






        let limit = 0;
        let total_pages = 0
        if (order_data && order_data.length > 0 && order_data[0].merch_group && order_data[0].merch_group.length > 0) {
            limit = order_data[0].merch_group[0].tot_count
            total_pages = limit / pagesize > Math.floor(limit / pagesize) ?
                Math.floor(limit / pagesize) + 1 :
                Math.floor(limit / pagesize);



            if (!order_data[0].result.length) {
                return res.status(404).json({
                    message: "No record found"
                })
            }

            let final_obj = {};
            final_obj.data = order_data[0].merch_group[0].data;
            final_obj.total_mer = order_data[0].merch_group[0].tot_count;
            final_obj.tdr_total_mer = order_data[0].merch_group[0].total_tdr;
            final_obj.limit = limit;
            final_obj.total_pages = total_pages;



            res.json({
                final_obj
            })
        } else {
            return res.status(404).json({
                message: "No record found"
            })
        }

    } catch (error) { // NOSONAR
        console.log("Error in generateSettlement: ", error)
        res.sendStatus(500)
    }
};



module.exports.getAcquirerMrtSummary = async function (req, res) { // NOSONAR
    try {

        let pagesize = req.body.pagesize || 5; // NOSONAR
        let sortby = req.body.sortby ? req.body.sortby : "_id";  // NOSONAR
        req.body.page = req.body.page ? req.body.page : 1; // NOSONAR
        let skip = req.body.page ? req.body.page * pagesize - pagesize : 0; // NOSONAR
        let sortdirection = req.body.sortdirection | -1; // NOSONAR

        const {
            from_date,
            to_date,
            mrt_id
        } = req.body
        let matchQuery = {}


        if (!from_date) {
            return res.status(400).json({
                message: "from_date is required"
            })
        }
        if (!to_date) {
            return res.status(400).json({
                message: "to_date is required"
            })
        }


        if (from_date) {
            matchQuery["createdAt"] = {
                ...matchQuery["createdAt"],
                $gte: new Date(moment(from_date).tz(timezone).startOf("day").toISOString())
            }
        }

        if (to_date) {
            matchQuery["createdAt"] = {
                ...matchQuery["createdAt"],
                $lte: new Date(moment(to_date).tz(timezone).endOf("day").toISOString())
            }
        }

        if (mrt_id) {
            matchQuery["merchant.id"] = new mongoose.Types.ObjectId(mrt_id)
        }

        matchQuery["status"] = "CAPTURED"



        const order_data = await orders_model.aggregate(
            [{
                $match: matchQuery
            },

            {
                "$facet": {
                    result: [{
                        $sort: {
                            "createdAt": sortdirection
                        }
                    },
                    {
                        $skip: skip
                    },
                    {
                        $limit: pagesize
                    }

                    ],
                    acq_group: [{
                        "$group": {
                            _id: "$acquirer_id",
                            total_amount: {
                                "$sum": "$amount"
                            },
                            count: {
                                $count: {}
                            },
                            txn_id: {
                                $first: '$trans_id'
                            },
                            acq_name: {
                                $first: '$acquirer_name'
                            },
                            total_tdr: {
                                $sum: {
                                    $cond: [{
                                        $ne: ["$acq_fees_details.total_tdr", NaN]
                                    }, "$acq_fees_details.total_tdr", 0]
                                }
                            }


                        },

                    },
                    {
                        "$group": {
                            _id: null,
                            total_tdr: {
                                $sum: "$total_tdr"
                            },
                            data: {
                                $push: "$$ROOT"
                            },
                            tot_count: {
                                $count: {}
                            }


                        }
                    }
                    ],


                }

            }

            ]
        )





        let limit = 0;
        let total_pages = 0;
        if (order_data && order_data.length > 0 && order_data[0].acq_group.length > 0) {
            limit = order_data[0].acq_group[0].tot_count;
            total_pages = limit / pagesize > Math.floor(limit / pagesize) ?
                Math.floor(limit / pagesize) + 1 :
                Math.floor(limit / pagesize);



            if (!order_data[0].result.length) {
                return res.status(404).json({
                    message: "No record found"
                })
            }


            let final_obj = {};
            final_obj.acq_data = order_data[0].acq_group[0].data;
            final_obj.total_acq = order_data[0].acq_group[0].tot_count;
            final_obj.tdr_total_acq = order_data[0].acq_group[0].total_tdr;
            final_obj.limit = limit;
            final_obj.total_pages = total_pages;


            res.json({
                final_obj
            })
        } else {
            return res.status(404).json({
                message: "No record found"
            })
        }

    } catch (error) { // NOSONAR
        console.log("Error in generateSettlement: ", error)
        res.sendStatus(500)
    }
};




module.exports.generatepandlReports = async function (req, res) {

    try {
        const ls = require("../services/profitandloss_report");

        let csv_data = await ls.generatepandlReports({
            ...req.query
        });

        const uploadDir = path.join(config.dirpath, '../uploads');
        // ---- if upload directory doesn't exist then create new directory  ----
        if (!fs.existsSync(uploadDir)) {
            fs.mkdirSync(uploadDir, {
                recursive: true
            });
        }
        const filePath = path.resolve(uploadDir + "/" + csv_data.fileName);
        const file = fs.readFileSync(filePath);
        res.writeHead(200, {
            "Content-Type": minetype(csv_data.fileName)
        });

        res.end(file, "binary");

    } catch (error) { // NOSONAR
        console.log("error", error)
        res.status(500)
    }
};

module.exports.webanalysisReports = async function (req, res) {

    try {
        const ls = require("../services/web_analysis");

        let csv_data = await ls.webAnalysisReports({
            ...req.query
        });

        const uploadDir = path.join(config.dirpath, '../uploads');
        // ---- if upload directory doesn't exist then create new directory  ----
        if (!fs.existsSync(uploadDir)) {
            fs.mkdirSync(uploadDir, {
                recursive: true
            });
        }
        const filePath = path.resolve(uploadDir + "/" + csv_data.fileName);
        const file = fs.readFileSync(filePath);
        res.writeHead(200, {
            "Content-Type": minetype(csv_data.fileName)
        });

        res.end(file, "binary");

    } catch (error) { // NOSONAR
        console.log("error", error)
        res.status(500)
    }
};



module.exports.createProration = async function (req, res) {
    try {
        let model = loadModel(req.params.model);

        if (!req.body) {
            return res.status(400).json({
                status: false,
                message: "Request body is required"
            });
        }

        let formdata = req.body;

        if (formdata._id) {
            // Update existing proration
            let m = await model.findByIdAndUpdate(
                formdata._id,
                formdata,
                { new: true } // Return updated document
            );

            if (!m) {
                return res.status(404).json({
                    status: false,
                    message: "Proration not found"
                });
            }

            return res.status(200).json({
                status: true,
                message: "Proration updated successfully",
                data: m
            });
        } else {
            // Create new proration
            let m = await new model(formdata).save();
            return res.status(201).json({
                status: true,
                message: "Proration created successfully",
                data: m
            });
        }
    } catch (error) { // NOSONAR
        console.error("Error in createProration:", error);
        return res.status(500).json({
            status: false,
            message: error.message || "Internal server error"
        });
    }
};


// Payment Transaction Report with Report Config templates selected: one sheet per template, holding
// that template's columns or, for a summary, its group-by rows (see Reports Server > Report Config).
async function exportTransactionsByTemplates(req, res, templateCodes, sortby, sortdirection) {
    // Column sets and summaries are exported; dashboard-section templates are on-screen only.
    const templates = (await reportTemplateService.findActiveByCodes('payment-transactions', templateCodes))
        .filter(t => t.kind !== 'section');
    if (!templates.length) {
        return res.badRequest('The selected templates are no longer available. Refresh the page and try again.');
    }
    if (!(await transactionsExportService.hasTransactions(req.body.filters))) {
        return res.notFound('No transactions found for the selected filters');
    }
    res.setHeader('Content-Disposition', `attachment; filename=transactions_${Date.now()}.xlsx`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    await transactionsExportService.writeTemplatedWorkbook(req.body.filters, templates, res, sortby, sortdirection);
}

// Exports the transactions list (Transactions page) to .xlsx, honoring the
// same filters/sort the table is currently showing. The filter/pipeline/row/sheet
// logic lives in services/transactionsExport.service.js so the Reports Server
// "Payment Transaction Report" schedule produces the identical workbook.
module.exports.exportTransactionsExcel = async function (req, res) {
    let cursor;
    try {
        const sortby = req.body.sortby || "createdAt";
        const sortdirection = req.body.sortdirection || -1;

        const templateCodes = Array.isArray(req.body.templateCodes) ? req.body.templateCodes.slice(0, 20) : [];
        if (templateCodes.length > 0) {
            return await exportTransactionsByTemplates(req, res, templateCodes, sortby, sortdirection);
        }

        // Rows are streamed from a cursor straight into the response, so a year of
        // transactions never has to sit in memory as documents, as sheet cells and as a buffer.
        cursor = transactionsExportService.openTransactionsCursor(req.body.filters, sortby, sortdirection);
        const first = await cursor.next();
        if (!first) {
            return res.status(404).json({
                status: false,
                message: 'No transactions found for the selected filters'
            });
        }

        res.setHeader('Content-Disposition', `attachment; filename=transactions_${Date.now()}.xlsx`);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        await transactionsExportService.writeTransactionsWorkbook(cursor, first, res);
    } catch (error) {
        console.error('Error exporting transactions to Excel:', error);
        // Once the file has started streaming the status line is gone; cut the connection so the
        // browser reports a failed download instead of saving a truncated workbook.
        if (res.headersSent) return res.destroy(error);
        return res.status(500).json({
            status: false,
            message: error.message || 'Internal server error'
        });
    } finally {
        try { await cursor?.close(); } catch { /* already closed */ }
    }
};

module.exports.getProOne = async function (req, res) {
    let model;
    try {
        model = loadAllowedModel(req.params.model, GETPRO_ALLOWED_MODELS);
    } catch (err) {
        return res.status(400).send({ status: false, msg: 'Invalid model' });
    }


    let m = await model.findOne({}, {
        data: 1
    });
    res.send({
        items: m
    });
};



module.exports.sendEmail = async function (tmpcode, emailto, data) {
    try {
        const response = await axios.post(config.email_location + '/api/sendmail', {
            tempcode: tmpcode,
            email_to: emailto,
            data: data
        }, {
            headers: { 'Content-Type': 'application/json' }
        });
        return response.data;
    } catch (error) { // NOSONAR
        console.error("Error sending email:", error.message);
        return;
    }
};


module.exports.transChargebackUpdate = async function (req, res) {
    let model = loadModel(req.body.model);
    if (req.body && req.body.data) {
        const m = await model.updateOne({
            trans_id: req.body.data.order_id,
        }, {
            chargeback_note: req.body.data.chargeback_note ? req.body.data.chargeback_note : "NA"
        });
        res.send(m);
    } else {
        res.send({
            status: false
        });
    }
}

module.exports.createWorkflow = async function (req, res) {
    let model = loadModel(req.body.model);
    if (req.body && req.body.data) {

        const m = await model.updateOne({
            type: "workflow_override",
        }, {
            nodes: req.body.data.nodes,
            connections: req.body.data.connections,
            type: "workflow_override",
        }, {
            upsert: true
        });

        res.send(m);
    } else {
        res.send({
            status: false
        });
    }
}



module.exports.sendmailOTPVerify = async function (req, res) { // NOSONAR
    // Plain strings only (blocks {"$ne": null}-style operator injection).
    if (!req.body || typeof req.body.email !== 'string' || typeof req.body.password !== 'string') {
        return res.send({ status: false, msg: "Wrong password" });
    }
    if (req.body) { // NOSONAR
        let model = require("../models/user_management");
        let m = await model.findOne({
            email: req.body.email
        });
        if (m) { // NOSONAR
            // Respect the account lockout set by /auth/login, so this endpoint
            // cannot be used to keep guessing passwords on a locked account.
            if (m.lockoutEnd && new Date(m.lockoutEnd).getTime() > Date.now()) {
                return res.send({
                    status: false,
                    msg: "locked",
                    lockTimeMinutes: config.loginLockTimeMinutes
                });
            }
            const sid = CryptoJS.SHA1(req.body.email + req.body.password).toString();
            let result = typeof req.body.password === 'string' && await bcrypt.compare(req.body.password, m.password);
            if (result) { // NOSONAR
                // Suspended or deleted users get no OTP. Checked only after the
                // password is proven, so account state can't be probed.
                if (isAdminUserInactive(m)) {
                    return res.send({ status: false, msg: inactiveUserMessage(m) });
                }
                // No session tokens are issued here: the password step alone
                // must not grant access. /auth/login issues them after the
                // OTP has been verified (see checkOtp / login ticket).


                // Server-side OTP send limit (the UI pre-check can be skipped).
                // if (await otpSendsInWindow(req.body.email) >= Number(config.resend_count)) {
                //     return res.send({
                //         status: false,
                //         msg: otpSendLimitMessage()
                //     });
                // }

                const useDefaultOtp = isDefaultOtpEnabled();
                const sent = useDefaultOtp
                    ? await issueDefaultOtp(req.body.email)
                    : await requestOtpEmail(req.body.email);
                if (sent.result === 'failed') {
                    return res.send({ status: false, code: 'OTP_SEND_FAILED', msg: OTP_SEND_FAILED_MSG });
                }

                // Count every OTP email sent (initial and resends) toward the
                // limit, including ones that are only slow to confirm.
                await new resendCount({ email: req.body.email }).save();

                // Sign-in initiated: email the owner (login-initiated, or
                // new-device alert). Not awaited; never blocks sign-in.
                // Skipped with DEFAULT_OTP: sign-in then sends no email.
                if (!useDefaultOtp) sendLoginInitiatedAlert(m, req, req.body.deviceId);

                return res.send({
                    status: true,
                    msg: "Login Successfully",
                    sid: sid,
                    otpExpiryMinutes: Number(config.otp_expiry) || 5,
                    // The email service was slow to confirm; the code is
                    // usually already saved and on its way.
                    ...(sent.result === 'delayed' ? { otpDelayed: true } : {})
                });

            } else {
                // Wrong password: counts toward account lockout, same as /auth/login.
                return res.send(await recordFailedLogin(req, m.email, true));
            }
        } else {
            // Same answer (and similar timing) as a wrong password, so this
            // endpoint can't be used to find out which emails have accounts.
            await bcrypt.compare(String(req.body.password || ''), DUMMY_BCRYPT_HASH);
            return res.send(await recordFailedLogin(req, String(req.body.email || ''), false));
        }
    }
};

// ─────────────────────────────────────────────────────────────────────────────
// OTP verification (login MFA)
// ─────────────────────────────────────────────────────────────────────────────
const OtpStore = require("../models/otp_store");
const { issueLoginTicket } = require("../services/loginTicket");
const { hashOTP } = require("../services/otpHash");
const { recordFailedLogin } = require("../services/loginLockout");
const { sendLoginInitiatedAlert } = require("../services/loginAlerts");
const { isAdminUserInactive, inactiveUserMessage } = require("../utils/adminUserStatus");
const OTP_SEND_FAILED_MSG = "We couldn't send the OTP email right now. Please try again in a minute.";
const OTP_EXPIRED_MSG = "This OTP has expired. Please request a new one.";
const OTP_EMAIL_TIMEOUT_MS = 20000;

/**
 * Ask the email service to create and email an OTP for an admin user.
 * result: 'sent' | 'delayed' (no answer in time; the service saves the OTP
 * before sending, so the code usually still arrives) | 'failed'.
 */
async function requestOtpEmail(email) {
    try {
        const response = await axios.post(config.email_location + '/api/sendmailOTPVerify', {
            tempcode: "EMAIL_OTP",
            email_to: email,
            panel: 'admin'
        }, {
            headers: { 'Content-Type': 'application/json' },
            timeout: OTP_EMAIL_TIMEOUT_MS
        });
        return { result: response.data && response.data.status ? 'sent' : 'failed' };
    } catch (error) {
        const timedOut = error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT'
            || /timeout/i.test(String(error.message || ''));
        console.error(`OTP email ${timedOut ? 'timed out' : 'failed'}:`, error.code || '', error.message);
        return { result: timedOut ? 'delayed' : 'failed' };
    }
}
const OTP_FORMAT_RE = /^\d{6}$/;

/** DEFAULT_OTP replaces emailed codes, in SIT/DEVELOPMENT only. */
function isDefaultOtpEnabled() {
    return isSitEnvironment() && OTP_FORMAT_RE.test(config.default_otp || '');
}

/**
 * Store DEFAULT_OTP as this user's code, as the email service would, without
 * sending an email. checkOtp then applies its usual expiry and attempt limits.
 */
async function issueDefaultOtp(email) {
    try {
        await OtpStore.updateOne(
            { email },
            {
                $set: { otpHash: hashOTP(email, config.default_otp) },
                $unset: { otp: 1 },
                // Issue time from the database clock, like the email service.
                $currentDate: { expiresAt: true }
            },
            { upsert: true }
        );
        return { result: 'sent' };
    } catch (error) {
        console.error('Default OTP could not be saved:', error.message);
        return { result: 'failed' };
    }
}
// Used to spend the same bcrypt time for unknown emails as for real ones.
const DUMMY_BCRYPT_HASH = bcrypt.hashSync('payflow-timing-equaliser', config.bcrypt_rounds);
const OTP_MAX_FAILED_ATTEMPTS = 5;

function otpEquals(a, b) {
    const x = Buffer.from(String(a));
    const y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/**
 * Expired only when BOTH clocks agree: the database clock (otpAgeMs; the
 * current email service stamps the issue time with $$NOW) and this server's
 * clock (older email service builds stamp it with their own clock). During a
 * rollout, or with drift between machines, one of them can be off by minutes;
 * requiring both stops valid codes from showing "OTP expired".
 */
function isOtpExpired(record, issuedAt, expiryMs) {
    const dbAgeMs = typeof record.otpAgeMs === 'number' ? record.otpAgeMs : Infinity;
    const serverAgeMs = Date.now() - issuedAt.getTime();
    return dbAgeMs > expiryMs && serverAgeMs > expiryMs;
}

function maskEmail(email) {
    return String(email).replace(/^(.{2}).*(.@.*)$/, '$1***$2');
}

/**
 * Hash first. Older email service builds also stored the plain code; while
 * such records exist, a plain match is accepted (exactly what those builds
 * did) and a hash that does not match its plain code is logged: it means
 * ENCRYPT_PASSWORD differs between the email service and this server.
 */
function otpMatches(record, email, otp) {
    if (record.otpHash && otpEquals(hashOTP(email, otp), record.otpHash)) return true;
    if (record.otp && otpEquals(otp, record.otp)) {
        if (record.otpHash) {
            console.warn(`[otp] ${maskEmail(email)}: OTP hash did not match but the legacy plain OTP did. `
                + 'ENCRYPT_PASSWORD likely differs between email_service and this server; fix it before the '
                + 'email service stops storing plain OTPs.');
        }
        return true;
    }
    return false;
}

/**
 * POST /api/base/checkotp
 *
 * Verifies the emailed OTP. Security rules:
 *  - always checks the otp_store collection (the request cannot choose it);
 *  - OTP must be exactly 6 digits, compared in constant time;
 *  - expires config.otp_expiry minutes after issue;
 *  - at most OTP_MAX_FAILED_ATTEMPTS wrong guesses per issued OTP, then it is burned;
 *  - burned after one successful use;
 *  - does NOT return session tokens. It returns a one-time `otpTicket` that
 *    /auth/login requires before it creates the session.
 */
module.exports.checkOtp = async function (req, res) {
    try {
        const body = req.body || {};
        const email = typeof body.email === 'string' ? body.email.trim() : '';
        const otp = typeof body.otp === 'string' || typeof body.otp === 'number' ? String(body.otp).trim() : '';

        if (!email || !OTP_FORMAT_RE.test(otp)) {
            return res.send({ status: false, msg: "Invalid OTP" });
        }

        // Golden OTP: SIT/DEV only, configured per-email in the DB.
        if (await isGoldenOtpMatch(email, otp)) {
            const otpTicket = await issueLoginTicket(email);
            return res.send({ status: true, msg: "verified", otpTicket });
        }

        // otpAgeMs is computed with the DATABASE clock, the same clock the
        // email service uses to stamp the issue time, so server clock drift
        // can't expire a code early.
        const [record] = await OtpStore.aggregate([
            { $match: { email } },
            { $limit: 1 },
            { $addFields: { otpAgeMs: { $subtract: ['$$NOW', '$expiresAt'] } } }
        ]);
        // New records hold only `otpHash`; `otp` is the legacy plain value
        // (kept so either service can be deployed first).
        if (!record || (!record.otpHash && !record.otp) || !record.expiresAt) {
            return res.send({ status: false, msg: "Invalid OTP" });
        }

        const issuedAt = new Date(record.expiresAt);
        const expiryMs = (Number(config.otp_expiry) || 5) * 60 * 1000;
        if (isNaN(issuedAt.getTime()) || isOtpExpired(record, issuedAt, expiryMs)) {
            return res.send({ status: false, code: 'OTP_EXPIRED', msg: OTP_EXPIRED_MSG });
        }

        // Reserve one attempt atomically BEFORE comparing, so parallel guesses
        // can't share a single count. The counter belongs to the OTP issued at
        // `issuedAt`; a newly issued OTP starts again from zero.
        const reserveAttempt = async () => {
            let doc = await OtpStore.findOneAndUpdate(
                { email, expiresAt: record.expiresAt, otpFailedFor: issuedAt, otpFailedCount: { $lt: OTP_MAX_FAILED_ATTEMPTS } },
                { $inc: { otpFailedCount: 1 } },
                { new: true }
            );
            if (doc) return doc;
            doc = await OtpStore.findOneAndUpdate(
                { email, expiresAt: record.expiresAt, otpFailedFor: { $ne: issuedAt } },
                { $set: { otpFailedFor: issuedAt, otpFailedCount: 1 } },
                { new: true }
            );
            return doc;
        };
        let reserved = await reserveAttempt();
        if (!reserved) reserved = await reserveAttempt(); // lost a first-attempt race
        if (!reserved) {
            return res.send({ status: false, msg: "Too many incorrect attempts. Please request a new OTP." });
        }

        const isMatch = otpMatches(record, email, otp);

        if (isMatch) {
            // Claim atomically so two parallel requests cannot both succeed.
            const claimFilter = record.otpHash
                ? { email, otpHash: record.otpHash, expiresAt: record.expiresAt }
                : { email, otp: record.otp, expiresAt: record.expiresAt };
            const claimed = await OtpStore.findOneAndUpdate(
                claimFilter,
                { $unset: { otp: 1, otpHash: 1 } }
            );
            if (!claimed) {
                return res.send({ status: false, msg: "Invalid OTP" });
            }
            const otpTicket = await issueLoginTicket(email);
            return res.send({ status: true, msg: "verified", otpTicket });
        }

        const used = reserved.otpFailedCount || 0;
        if (used >= OTP_MAX_FAILED_ATTEMPTS) {
            // Last allowed attempt failed: burn the OTP.
            await OtpStore.updateOne({ email, expiresAt: record.expiresAt }, { $unset: { otp: 1, otpHash: 1 } });
            return res.send({ status: false, msg: "Too many incorrect attempts. Please request a new OTP." });
        }
        return res.send({
            status: false,
            msg: "Invalid OTP",
            remainingAttempts: OTP_MAX_FAILED_ATTEMPTS - used
        });
    } catch (err) {
        console.error('checkOtp failed:', err.message);
        return res.send({ status: false, msg: "Unable to verify OTP. Please try again." });
    }
}

/**
 * OTP send limit: at most config.resend_count OTP emails per email address in
 * any config.resend_time_limit_minutes window (the first send counts).
 * Enforced inside sendmailOTPVerify; checkResendCount only lets the UI ask.
 */
async function otpSendsInWindow(email) {
    const windowStart = new Date(Date.now() - Number(config.resend_time_limit_minutes) * 60 * 1000);
    return resendCount.countDocuments({ email, createdAt: { $gte: windowStart } });
}

function otpSendLimitMessage() {
    return `Resend Limit Exceeds! Please try again after ${config.resend_time_limit_minutes} minutes`;
}

module.exports.checkResendCount = async function (req, res) {
    try {
        const email = req.body && typeof req.body.email === 'string' ? req.body.email : '';
        if (!email) {
            return res.send({ status: false, msg: 'Unable to resend OTP. Please try again later.' });
        }
        const sent = await otpSendsInWindow(email);
        if (sent < Number(config.resend_count)) {
            return res.send({ status: true });
        }
        return res.send({ status: false, msg: otpSendLimitMessage() });
    } catch (err) {
        console.error('checkResendCount failed:', err.message);
        return res.send({ status: false, msg: 'Unable to resend OTP. Please try again later.' });
    }
}

//get timezone list from DB
module.exports.getTimezoneList = async function (req, res) {
    try {
        const timezones = await timezonelist.getAllTimezones();

        res.status(200).json({
            success: true,
            items: timezones,
            message: 'Timezones fetched successfully'
        });
    } catch (error) { // NOSONAR
        console.error('Error fetching timezones:', error);
        res.status(500).json({
            success: false,
            message: 'Error fetching timezones',
            error: error.message
        });
    }
};

module.exports.generateSubscriptionReports = async function (req, res) {
    try {
        let filter = JSON.stringify(req.body);
        const resp = await new subscription_reports({
            filter,
            channel: "ADMIN"
        }).save()
        let subscriptionLogsFile = require('../services/subscription_report');

        let csv_data = await subscriptionLogsFile.generateSubscriptionReports({
            ...req.body.subReq,
            id: resp._id
        });

        if (csv_data) {
            res.json({
                data: resp,
                csv_data
            })
        } else {
            res.json({
                data: resp
            })
        }
    } catch (error) { // NOSONAR
        console.log("error", error)
        res.status(500)
    }

}

module.exports.getSubscriptionReports = async function (req, res) {
    try {
        let id = req.body.id; // NOSONAR
        let pagesize = req.body.pagesize || 10;
        let sortby = req.body.sortby ? req.body.sortby : "_id";  // NOSONAR
        req.body.page = req.body.page ? req.body.page : 1;
        let skip = req.body.page ? req.body.page * pagesize - pagesize : 0;
        let sortdirection = req.body.sortdirection | -1;
        const data = await subscription_reports.aggregate([

            {
                $match: {
                    channel: "ADMIN"
                }
            },
            {
                $facet: {
                    paginated_result: [{
                        $sort: {
                            [sortby]: sortdirection
                        }
                    },
                    {
                        $skip: skip
                    },
                    {
                        $limit: pagesize
                    }

                    ],
                    totalCount: [{
                        $count: 'count'
                    }]


                }
            },

            {
                $unwind: "$totalCount"
            },



        ])



        let limit = data[0].totalCount.count;
        let total_pages =
            limit / pagesize > Math.floor(limit / pagesize) ?
                Math.floor(limit / pagesize) + 1 :
                Math.floor(limit / pagesize);

        res.send({
            items: data[0].paginated_result,
            total: limit,
            total_pages,
            current_page: req.body.page,
            status: data[0].status,
        });
    } catch (error) { // NOSONAR
        res.status(500)
    }
};

module.exports.showSubscriptionFile = async function (req, res) {
    try {

        const uploadDir = path.join(config.dirpath, '../subReports');
        // ---- if upload directory doesn't exist then create new directory  ----
        if (!fs.existsSync(uploadDir)) {
            fs.mkdirSync(uploadDir, {
                recursive: true
            });
        }
        const filePath = resolveInside(uploadDir, req.params.name);
        if (!filePath) {
            return res.status(400).send("Invalid file name");
        }
        const file = fs.readFileSync(filePath);
        res.writeHead(200, {
            "Content-Type": minetype(req.params.name)
        });

        res.end(file, "binary");
    } catch (error) { // NOSONAR
        res.status(500)
    }
};

module.exports.cardTokenData = async function (req, res) {

    try {
        const ls = require("../services/cardtokendata");


        let csv_data = await ls.cardTokenDataReports({
            ...req.query
        });

        const uploadDir = path.join(config.dirpath, '../uploads');
        // ---- if upload directory doesn't exist then create new directory  ----
        if (!fs.existsSync(uploadDir)) {
            fs.mkdirSync(uploadDir, {
                recursive: true
            });
        }
        const filePath = path.resolve(uploadDir + "/" + csv_data.fileName);
        const file = fs.readFileSync(filePath);
        res.writeHead(200, {
            "Content-Type": minetype(csv_data.fileName)
        });

        res.end(file, "binary");

    } catch (error) { // NOSONAR
        console.log("error", error)
        res.status(500)
    }
};

module.exports.getCardTokenLogs = async function (req, res) {

    try {
        const ls = require("../services/cardtokendata");


        let csv_data = await ls.cardTokenLogs({
            ...req.query
        });

        const uploadDir = path.join(config.dirpath, '../uploads');
        // ---- if upload directory doesn't exist then create new directory  ----
        if (!fs.existsSync(uploadDir)) {
            fs.mkdirSync(uploadDir, {
                recursive: true
            });
        }
        const filePath = path.resolve(uploadDir + "/" + csv_data.fileName);
        const file = fs.readFileSync(filePath);
        res.writeHead(200, {
            "Content-Type": minetype(csv_data.fileName)
        });

        res.end(file, "binary");

    } catch (error) { // NOSONAR
        console.log("error", error)
        res.status(500)
    }
};

module.exports.getMstCardTokenLogs = async function (req, res) {
    try {
        const ls = require("../services/cardtokendata");

        let csv_data = await ls.getMstCardTokenLogs({
            ...req.query
        });

        const uploadDir = path.join(config.dirpath, '../uploads');
        // ---- if upload directory doesn't exist then create new directory  ----
        if (!fs.existsSync(uploadDir)) {
            fs.mkdirSync(uploadDir, {
                recursive: true
            });
        }
        const filePath = path.resolve(uploadDir + "/" + csv_data.fileName);
        const file = fs.readFileSync(filePath);
        res.writeHead(200, {
            "Content-Type": minetype(csv_data.fileName)
        });

        res.end(file, "binary");
    } catch (error) { // NOSONAR
        console.log("error", error)
        res.status(500)
    }
}


function generateAccessToken(user) {
    return jwt.sign({
        id: user.id,
        first_name: user.name
    }, config.JWT_KEY, {
        expiresIn: '1h'
    });
}

// Generate refresh token
function generateRefreshToken(user) {
    return jwt.sign({
        id: user.id,
        first_name: user.name
    }, config.JWT_KEY, {
        expiresIn: '1h'
    });
}

module.exports.get_Contries = async function (req, res) {
    let countries = require("../database/countries.json");
    res.send(countries);
}
module.exports.get_States = async function (req, res) {
    let states = require("../database/states.json");
    let filterstates = states.filter((item) => {
        return item.country_code == req.params.data
    })
    res.send(filterstates);
}
module.exports.get_City = async function (req, res) {
    let cities = require("../database/cities.json");
    let filtercities = cities.filter((item) => {
        return item.state_code == req.body.state_code && item.country_code == req.body.country_code
    })
    res.send(filtercities);
}

module.exports.usercreate = async function (req, res) {
    try {
        if (!req.body || !req.body.model || !req.body.data) {
            return res.badRequest("Invalid request data. Model and data are required.");
        }

        const { logChange } = require("../utils/auditWrite");
        let model;
        try {
            model = loadModel(req.body.model);
            await assertModelWriteAccess(req, req.body.model);
        } catch (policyErr) {
            return sendPolicyError(res, policyErr);
        }
        req.body.data.merchant = req.body.data.rid;

        // Validate required fields
        if (!req.body.data.email) {
            return res.send({ status: false, message: "Email is required" });
        }

        if (!req.body.data.name) {
            return res.send({ status: false, message: "Name is required" });
        }

        // Hash password if present
        if (req.body.data.password) {
            const { name, last_name, email } = req.body.data;
            const passwordCheck = validatePassword(req.body.data.password, [name, last_name, email]);
            if (!passwordCheck.valid) {
                return res.send({ status: false, message: passwordCheck.message });
            }
            const salt = await bcrypt.genSalt(config.bcrypt_rounds);
            req.body.data.password = await bcrypt.hash(req.body.data.password, salt);
            // A newly set password starts a fresh expiry window.
            req.body.data.passwordExpiration = require('../utils/passwordExpiry').newPasswordExpiry();
        }

        // Soft-delete fields are only changed by deleteMerchantUser, never
        // through the add/edit form.
        delete req.body.data.is_deleted;
        delete req.body.data.deleted_at;
        delete req.body.data.deleted_by;
        delete req.body.data.status_before_delete;

        // Update if _id exists
        if (req.body.data._id) {

            if (req.body.data.locked === false) {
                const user = await model.findById(req.body.data._id);
                if (user && user.lockoutEnd) {
                    const newLockoutEnd = new Date(user.lockoutEnd);
                    newLockoutEnd.setDate(newLockoutEnd.getDate() - 1);
                    await model.findByIdAndUpdate(
                        req.body.data._id,
                        {
                            locked: false,
                            lockoutEnd: newLockoutEnd
                        },
                        { new: true }
                    );
                    await merchant_login_attempts.deleteMany({ email: req.body.data.email, success: false });

                }
            }

            const beforeUser = await model.findById(req.body.data._id).lean();

            const updated = await model.findByIdAndUpdate(
                req.body.data._id,
                req.body.data,
                { new: true }
            );

            if (!updated) {
                return res.notFound("User not found for update");
            }

            logChange({ req, action: "Update", fallbackName: req.body.model, before: beforeUser || {}, after: updated });
            return res.success(updated, "User updated successfully");
        }

        // Check for existing email
        const existingUser = await model.findOne({ email: req.body.data.email });
        if (existingUser) {
            const message = existingUser.is_deleted
                ? 'Email belongs to a deleted user and cannot be reused.'
                : 'Email already exists.';
            return res.send({ status: false, message });
        }

        // Check for unique name
        const existingName = await model.findOne({ name: req.body.data.name, last_name: req.body.data.last_name });
        if (existingName) {
            return res.send({ status: false, message: 'Name must be unique.' });
        }

        // Create new user
        const newUser = await new model(req.body.data).save();

        logChange({ req, action: "Create", fallbackName: req.body.model, before: {}, after: newUser });
        return res.success(newUser, "User created successfully");

    } catch (error) { // NOSONAR
        console.error("usercreate error:", error);

        // Handle mongoose validation errors
        if (error.name === 'ValidationError') {
            const validationErrors = Object.values(error.errors).map(err => ({
                field: err.path,
                message: err.message
            }));

            return res.badRequest("Validation failed", { validationErrors });
        }

        // Handle duplicate key errors
        if (error.code === 11000) {
            const field = Object.keys(error.keyPattern)[0];
            return res.badRequest(`${field} already exists`);
        }

        return res.internalError("Internal Server Error");
    }
};

// ===================== USER SOFT DELETE / RESTORE =====================
// Shared by Merchant User Management (merchant_login) and User Management
// (user_management, admin users). Records are kept for audit: delete marks
// is_deleted, suspends, and clears session tokens; restore puts back the
// status held before the delete.

const USER_BULK_LIMIT = 100;

const SOFT_DELETE_TARGETS = {
    merchant: { model: 'merchant_login', page: 'Merchant User Management', adminUser: false },
    admin: { model: 'user_management', page: 'User Management', adminUser: true },
};

/** Accepts { id } or { ids: [] }; returns de-duplicated valid ObjectId strings, or null. */
function parseUserIds(body) {
    const raw = Array.isArray(body && body.ids) ? body.ids : [body && body.id];
    const ids = [...new Set(raw.filter((v) => typeof v === 'string' && mongoose.Types.ObjectId.isValid(v)))];
    if (!ids.length || ids.length !== raw.length || ids.length > USER_BULK_LIMIT) return null;
    return ids;
}

/**
 * Model write access plus the role's "Delete" action on the target page.
 * Returns the model, or null after sending the error response.
 */
async function userDeleteGuard(req, res, target) {
    let model;
    try {
        model = loadModel(target.model);
        await assertModelWriteAccess(req, target.model);
    } catch (policyErr) {
        sendPolicyError(res, policyErr);
        return null;
    }
    const { hasMenuAction } = require('../middleware/roleAccessCheck');
    if (!(await hasMenuAction(req.user && req.user.id, target.page, ['Delete']))) {
        res.status(403).json({ status: false, message: 'You do not have permission to delete or restore users.', code: 'ACCESS_DENIED' });
        return null;
    }
    return model;
}

/**
 * One activity-log entry per changed user, without blocking the caller:
 * re-reads the updated docs in one query, then logs each.
 */
function logUserChanges(req, model, target, action, befores) {
    const { logChange } = require("../utils/auditWrite");
    model.find({ _id: { $in: befores.map((b) => b._id) } }).lean()
        .then((afters) => {
            const afterById = new Map(afters.map((a) => [String(a._id), a]));
            for (const before of befores) {
                const after = afterById.get(String(before._id));
                if (after) logChange({ req, action, fallbackName: target.model, before, after });
            }
        })
        .catch((err) => console.error(`${target.model} ${action} audit log failed:`, err.message));
}

/** Admin users: end live sessions now and drop cached permissions. */
async function endAdminUserAccess(userIds) {
    try {
        const SessionService = require('../services/sessionService');
        const { invalidateAccessCache } = require('../middleware/roleAccessCheck');
        await Promise.all(userIds.map((id) => SessionService.revokeActiveSessions(id, 'USER_DELETED')));
        userIds.forEach((id) => invalidateAccessCache(id));
    } catch (err) {
        console.error('end admin user access failed:', err.message);
    }
}

function bulkMessage(verb, done, total, skippedWhy) {
    if (total === 1) return `User ${verb} successfully`;
    const skipped = total - done;
    return `${done} user(s) ${verb}` + (skipped ? `, ${skipped} skipped (${skippedWhy})` : '');
}

function softDeleteUsers(targetKey) {
    const target = SOFT_DELETE_TARGETS[targetKey];
    return async function (req, res) {
        try {
            const ids = parseUserIds(req.body);
            if (!ids) {
                return res.send({ status: false, message: `Select between 1 and ${USER_BULK_LIMIT} valid users.` });
            }
            const actorId = String((req.user && (req.user.id || req.user._id)) || '');
            if (target.adminUser && ids.includes(actorId)) {
                return res.send({ status: false, message: 'You cannot delete your own account.' });
            }
            const model = await userDeleteGuard(req, res, target);
            if (!model) return;

            // Fixed number of round trips however many users are selected
            // (the DB is remote; a per-user loop timed out on bulk deletes).
            const deletedAt = new Date();
            const befores = await model.find({ _id: { $in: ids }, is_deleted: { $ne: true } }).lean();
            let deleted = 0;
            if (befores.length) {
                const result = await model.bulkWrite(befores.map((before) => ({
                    updateOne: {
                        filter: { _id: before._id, is_deleted: { $ne: true } },
                        update: {
                            $set: {
                                is_deleted: true,
                                status: false,
                                status_before_delete: before.status,
                                deleted_at: deletedAt,
                                deleted_by: actorId,
                            },
                            $unset: { token: 1, ref_token: 1 },
                        },
                    },
                })), { ordered: false });
                deleted = result.modifiedCount || 0;
                if (target.adminUser) await endAdminUserAccess(befores.map((b) => String(b._id)));
                logUserChanges(req, model, target, "Delete", befores);
            }

            if (!deleted) {
                return res.send({ status: false, message: ids.length > 1 ? 'None of the selected users could be deleted.' : 'User not found or already deleted.' });
            }
            return res.success(
                { deleted, skipped: ids.length - deleted },
                bulkMessage('deleted', deleted, ids.length, 'not found or already deleted')
            );
        } catch (error) { // NOSONAR
            console.error(`softDeleteUsers(${targetKey}) error:`, error);
            return res.internalError("Internal Server Error");
        }
    };
}

function restoreUsers(targetKey) {
    const target = SOFT_DELETE_TARGETS[targetKey];
    return async function (req, res) {
        try {
            const ids = parseUserIds(req.body);
            if (!ids) {
                return res.send({ status: false, message: `Select between 1 and ${USER_BULK_LIMIT} valid users.` });
            }
            const model = await userDeleteGuard(req, res, target);
            if (!model) return;

            const befores = await model.find({ _id: { $in: ids }, is_deleted: true }).lean();
            let restored = 0;
            if (befores.length) {
                const result = await model.bulkWrite(befores.map((before) => ({
                    updateOne: {
                        filter: { _id: before._id, is_deleted: true },
                        update: {
                            $set: {
                                is_deleted: false,
                                status: typeof before.status_before_delete === 'boolean' ? before.status_before_delete : true,
                            },
                            $unset: { deleted_at: 1, deleted_by: 1, status_before_delete: 1 },
                        },
                    },
                })), { ordered: false });
                restored = result.modifiedCount || 0;
                if (target.adminUser) {
                    const { invalidateAccessCache } = require('../middleware/roleAccessCheck');
                    befores.forEach((b) => invalidateAccessCache(String(b._id)));
                }
                logUserChanges(req, model, target, "Restore", befores);
            }

            if (!restored) {
                return res.send({ status: false, message: ids.length > 1 ? 'None of the selected users could be restored.' : 'User not found or not deleted.' });
            }
            return res.success(
                { restored, skipped: ids.length - restored },
                bulkMessage('restored', restored, ids.length, 'not found or not deleted')
            );
        } catch (error) { // NOSONAR
            console.error(`restoreUsers(${targetKey}) error:`, error);
            return res.internalError("Internal Server Error");
        }
    };
}

module.exports.deleteMerchantUser = softDeleteUsers('merchant');
module.exports.restoreMerchantUser = restoreUsers('merchant');
module.exports.deleteAdminUser = softDeleteUsers('admin');
module.exports.restoreAdminUser = restoreUsers('admin');

module.exports.getAcquirerDowntimeStatus = async function (req, res) {
    try {
        const acquirerDowntime = require("../models/acquirerDowntime");
        const acquirer = require("../models/acquirer");

        // Get all acquirer downtime records with count
        const downtimeRecords = await acquirerDowntime.find({}, { acquirer_id: 1, count: 1, _id: 1 });

        // Create a map of acquirer_id to downtime status
        const downtimeStatus = {};

        // Check each downtime record against the acquirer's maxDowntimeCount
        for (const record of downtimeRecords) {
            try {
                // Get the acquirer details to fetch maxDowntimeCount
                const acquirerDetails = await acquirer.findById(record.acquirer_id, { maxDowntimeCount: 1 });

                if (acquirerDetails) {
                    const maxDowntimeCount = acquirerDetails.maxDowntimeCount || 5; // Default to 5 if not set or null/undefined
                    const currentCount = record.count || 0;

                    // Only mark as down if current count >= maxDowntimeCount
                    if (currentCount >= maxDowntimeCount) {
                        downtimeStatus[record.acquirer_id.toString()] = true;
                    }

                } else {
                    // If acquirer not found in DB, use static value of 5
                    console.warn(`Acquirer not found for ID: ${record.acquirer_id}, using static maxDowntimeCount = 5`);
                    const maxDowntimeCount = 5;
                    const currentCount = record.count || 0;

                    // Only mark as down if current count >= static maxDowntimeCount (5)
                    if (currentCount >= maxDowntimeCount) {
                        downtimeStatus[record.acquirer_id.toString()] = true;
                    }

                }
            } catch (acquirerError) {
                console.error(`Error fetching acquirer details for ID ${record.acquirer_id}:`, acquirerError);
                // Continue processing other records
            }
        }

        // Business Logic Updated:
        // - Switch OFF (disabled/down): Create/update record with count = maxDowntimeCount + 1
        // - Switch ON (enabled/up): Delete the record entirely from database
        // - If acquirer downtime record exists and count >= maxDowntimeCount → it's DOWN (switch disabled/off)
        // - If no acquirer downtime record exists → it's UP (switch enabled/on)
        // The frontend will check: if acquirer exists in downtimeStatus, it's down; otherwise, it's up

        res.success({
            downtimeStatus
        }, "Acquirer downtime status retrieved successfully");
    } catch (error) {
        console.error("Error fetching acquirer downtime status:", error);
        res.error({
            status: false,
            message: "Failed to fetch acquirer downtime status",
            error: error.message
        });
    }
};
module.exports.toggleAcquirerDowntimeStatus = async function (req, res) {
    try {
        const { acquirer_id, merchantId, isDown, acquirerData } = req.body;

        if (!acquirer_id || !merchantId) {
            return res.badRequest("acquirer_id and merchantId are required");
        }

        const acquirerDowntime = require("../models/acquirerDowntime");
        const acquirer = require("../models/acquirer");

        // Get acquirer details to populate the downtime record
        const acquirerDetails = await acquirer.findById(acquirer_id);
        if (!acquirerDetails) {
            return res.notFound("Acquirer not found");
        }

        const maxDowntimeCount = acquirerDetails.maxDowntimeCount || 5; // Default to 5 if not set

        if (isDown) {
            // Switch OFF (disabled/down) - create record with count = maxDowntimeCount + 1
            const existingDowntime = await acquirerDowntime.findOne({ acquirer_id });

            if (!existingDowntime) {
                // Create new downtime record with count set to maxDowntimeCount + 1
                const downtimeCount = maxDowntimeCount + 1;
                const downtimeData = {
                    code: acquirerDetails.code || acquirerData?.code || 'UNKNOWN',
                    name: acquirerDetails.name || acquirerData?.name || 'Unknown Acquirer',
                    type: acquirerDetails.type || acquirerData?.type || 'unknown.type',
                    acquirer_id: acquirer_id,
                    count: downtimeCount, // Set to maxDowntimeCount + 1
                    error: acquirerData?.error || "{\"status\":[\"Manually switched off by merchant.\"]}"
                };

                await new acquirerDowntime(downtimeData).save();

                res.success({
                    action: 'added_to_downtime',
                    acquirer_id,
                    count: downtimeCount,
                    maxDowntimeCount: maxDowntimeCount,
                    message: `Acquirer switched off/down (count: ${downtimeCount}/${maxDowntimeCount})`
                }, "Acquirer downtime status updated successfully");
            } else {
                // Update existing record to maxDowntimeCount + 1
                const downtimeCount = maxDowntimeCount + 1;
                existingDowntime.count = downtimeCount;
                existingDowntime.updatedAt = new Date();
                if (acquirerData?.error) {
                    existingDowntime.error = acquirerData.error;
                }
                await existingDowntime.save();

                res.success({
                    action: 'updated_downtime',
                    acquirer_id,
                    count: downtimeCount,
                    maxDowntimeCount: maxDowntimeCount,
                    message: `Acquirer switched off/down (count: ${downtimeCount}/${maxDowntimeCount})`
                }, "Acquirer downtime status updated successfully");
            }
        } else {
            // Switch ON (enabled/up) - delete the record entirely
            const existingDowntime = await acquirerDowntime.findOne({ acquirer_id });

            if (existingDowntime) {
                // Delete the downtime record entirely
                await acquirerDowntime.deleteOne({ acquirer_id });

                res.success({
                    action: 'removed_from_downtime',
                    acquirer_id,
                    count: 0,
                    maxDowntimeCount: maxDowntimeCount,
                    message: 'Acquirer switched on/up (record deleted)'
                }, "Acquirer downtime status updated successfully");
            } else {
                res.success({
                    action: 'no_change',
                    acquirer_id,
                    count: 0,
                    maxDowntimeCount: maxDowntimeCount,
                    message: 'Acquirer was already switched on/up'
                }, "No changes needed");
            }
        }
    } catch (error) {
        console.error("Error toggling acquirer downtime status:", error);
        res.error({
            status: false,
            message: "Failed to update acquirer downtime status",
            error: error.message
        });
    }
};

module.exports.getCronJobs = async (req, res) => {
    try {
        const page = parseInt(req.query.page) || 1;
        const pageSize = parseInt(req.query.pageSize) || 10;
        const skip = (page - 1) * pageSize;

        // Build filter object
        const filters = {};

        if (req.query.name) {
            filters.name = { $regex: req.query.name, $options: 'i' };
        }

        if (req.query.status) {
            filters.status = req.query.status;
        }

        if (req.query.job_date_from || req.query.job_date_to) {
            filters.job_date = {};
            if (req.query.job_date_from) {
                filters.job_date.$gte = new Date(req.query.job_date_from);
            }
            if (req.query.job_date_to) {
                const toDate = new Date(req.query.job_date_to);
                toDate.setHours(23, 59, 59, 999);
                filters.job_date.$lte = toDate;
            }
        }

        // Query
        const cronJobs = await CronJob.find(filters)
            .sort({ job_date: -1, created_at: -1 })
            .skip(skip)
            .limit(pageSize)
            .lean();

        const total = await CronJob.countDocuments(filters);

        res.json({
            success: true,
            data: cronJobs,
            total,
            page,
            pageSize,
            totalPages: Math.ceil(total / pageSize)
        });
    } catch (error) {
        console.error('Error fetching cron jobs:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to fetch cron jobs',
            error: error.message
        });
    }
};

/**
 * Get a specific cron job by ID
 */
module.exports.getCronJobById = async (req, res) => {
    try {
        const { jobId } = req.params;

        const cronJob = await CronJob.findById(jobId);

        if (!cronJob) {
            return res.status(404).json({
                success: false,
                message: 'Cron job not found'
            });
        }

        res.json({
            success: true,
            data: cronJob
        });
    } catch (error) {
        console.error('Error fetching cron job:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to fetch cron job',
            error: error.message
        });
    }
};

/**
 * Get scheduler journey logs for a specific job
 */
module.exports.getSchedulerJourneyLogs = async (req, res) => {
    try {
        const { jobId } = req.params;

        // Verify job exists
        const cronJob = await CronJob.findById(jobId);
        if (!cronJob) {
            return res.status(404).json({
                success: false,
                message: 'Cron job not found'
            });
        }

        // Get journey logs
        const journeyLogs = await SchedulerJourneyLog.find({ job_id: jobId })
            .sort({ started_at: 1 })
            .lean();

        res.json({
            success: true,
            data: journeyLogs,
            jobId: jobId,
            jobName: cronJob.name
        });
    } catch (error) {
        console.error('Error fetching journey logs:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to fetch journey logs',
            error: error.message
        });
    }
};

/**
 * Retry a failed cron job
 */
module.exports.retryCronJob = async (req, res) => {
    try {
        const { jobId } = req.params;

        const cronJob = await CronJob.findById(jobId);
        if (!cronJob) {
            return res.status(404).json({
                success: false,
                message: 'Cron job not found'
            });
        }

        // Check if job can be retried
        if (!['failed', 'completed_with_errors'].includes(cronJob.status)) {
            return res.status(400).json({
                success: false,
                message: `Cannot retry job with status: ${cronJob.status}`
            });
        }

        // Reset job status to pending for retry
        cronJob.status = 'pending';
        cronJob.started_at = new Date();
        cronJob.completed_at = undefined;
        cronJob.error_message = undefined;
        await cronJob.save();

        // Clear previous journey logs
        await SchedulerJourneyLog.deleteMany({ job_id: jobId });

        res.json({
            success: true,
            message: 'Job retry initiated',
            data: cronJob
        });
    } catch (error) {
        console.error('Error retrying job:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to retry job',
            error: error.message
        });
    }
};

/**
 * Delete a cron job
 */
module.exports.deleteCronJob = async (req, res) => {
    try {
        const { jobId } = req.params;

        const cronJob = await CronJob.findByIdAndDelete(jobId);
        if (!cronJob) {
            return res.status(404).json({
                success: false,
                message: 'Cron job not found'
            });
        }

        // Delete associated journey logs
        await SchedulerJourneyLog.deleteMany({ job_id: jobId });

        res.json({
            success: true,
            message: 'Job deleted successfully',
            data: cronJob
        });
    } catch (error) {
        console.error('Error deleting job:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to delete job',
            error: error.message
        });
    }
};

/**
 * POST /api/base/order-transaction-report/generate
 * Creates a queued report record (INITIATED) then generates the CSV asynchronously.
 */
module.exports.generateOrderTransactionReport = async function (req, res) {
    try {
        const filter = JSON.stringify(req.query);

        const reportRecord = await new orderTransactionReports({
            filter,
            channel: 'ADMIN'
        }).save();

        // Fire-and-forget: generate CSV in background, update status when done
        orderTransactionReportService
            .generateOrderTransactionReport({ ...req.query, id: reportRecord._id })
            .catch((err) => console.error('[OrderTransactionReport] Background error:', err));

        return res.success(
            { data: reportRecord },
            'Order transaction report generation initiated',
            null
        );
    } catch (error) {
        console.error('[OrderTransactionReport] generateOrderTransactionReport error:', error);
        return res.internalError('Failed to initiate order transaction report', {
            code: 500,
            type: 'SERVER_ERROR',
            details: error.message
        });
    }
};

/**
 * POST /api/base/order-transaction-report/list
 * Returns paginated list of queued order transaction reports.
 */
module.exports.getOrderTransactionReports = async function (req, res) {
    try {
        const pagesize = Number(req.body.pagesize) > 0 ? Number(req.body.pagesize) : 10;
        const page = Number(req.body.page) > 0 ? Number(req.body.page) : 1;
        const sortby = req.body.sortby || '_id';
        const sortdirection = Number(req.body.sortdirection) === 1 ? 1 : -1;
        const skip = (page - 1) * pagesize;

        const [items, total] = await Promise.all([
            orderTransactionReports
                .find({ channel: 'ADMIN' })
                .sort({ [sortby]: sortdirection })
                .skip(skip)
                .limit(pagesize)
                .lean(),
            orderTransactionReports.countDocuments({ channel: 'ADMIN' })
        ]);

        const totalPages =
            total / pagesize > Math.floor(total / pagesize)
                ? Math.floor(total / pagesize) + 1
                : Math.floor(total / pagesize);

        return res.success(
            {
                items,
                pagination: {
                    totalItems: total,
                    totalPages,
                    currentPage: page,
                    pageSize: pagesize
                }
            },
            'Order transaction reports fetched successfully',
            null
        );
    } catch (error) {
        console.error('[OrderTransactionReport] getOrderTransactionReports error:', error);
        return res.internalError('Failed to fetch order transaction reports', {
            code: 500,
            type: 'DATABASE_ERROR',
            details: error.message
        });
    }
};

// Order Transaction Report - CSV Export (VP-2766)

// Dedicated download endpoint — reads from the same UPLOAD_DIR our service writes to,
// independent of config.dirpath (which may point to a different environment's path).
const ORDER_TXN_UPLOAD_DIR = require('path').resolve(__dirname, '../../uploads');

module.exports.downloadOrderTransactionReport = async function (req, res) {
    try {
        const fileName = req.params.name;

        // Basic validation — only allow safe filenames (alphanumeric, _, -, .)
        if (!fileName || !/^[\w\-\.]+$/.test(fileName)) {
            return res.status(400).json({ success: false, message: 'Invalid file name' });
        }

        // Prevent path traversal — the resolved path must be directly inside UPLOAD_DIR
        const filePath = resolveInside(ORDER_TXN_UPLOAD_DIR, fileName);
        if (!filePath) {
            return res.status(400).json({ success: false, message: 'Invalid file path' });
        }

        if (!require('fs').existsSync(filePath)) {
            return res.status(404).json({ success: false, message: 'File not found' });
        }

        res.setHeader('Content-Type', 'text/csv');
        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
        res.sendFile(filePath);

    } catch (error) {
        console.error('[OrderTransactionReport] Download error:', error);
        if (!res.headersSent) {
            return res.status(500).json({ success: false, message: 'Failed to download file' });
        }
    }
};

module.exports.exportOrderTransactionReport = async function (req, res) {
    try {
        const { from_date, to_date, status, merchant, acquirer } = req.query || {};

        const filters = {};

        if (from_date || to_date) {
            filters.createdAt = {};
            if (from_date) filters.createdAt.$gte = moment(from_date).tz(timezone).startOf('day').toDate();
            if (to_date)   filters.createdAt.$lte = moment(to_date).tz(timezone).endOf('day').toDate();
        }
        if (status)   filters.status = status;
        if (merchant) filters['merchant.mid'] = merchant;
        if (acquirer) filters.acquirer_id = acquirer;

        const items = await orders_model
            .find(filters)
            .sort({ createdAt: -1, _id: -1 })
            .lean()
            .allowDiskUse(true);

        const { flattenDocument, toHeaderLabel } = orderTransactionReportService;

        if (items.length === 0) {
            // Return a header-only CSV from schema paths when no data matches
            const schemaPaths = Object.keys(orders_model.schema.paths).filter(
                (p) => p !== '__v'
            );
            const headers = schemaPaths.map(toHeaderLabel);
            res.writeHead(200, {
                'Content-Type': 'text/csv',
                'Content-Disposition': `attachment; filename="order_transaction_report_${Date.now()}.csv"`,
                'X-Record-Count': '0'
            });
            return res.end(headers.join(','), 'binary');
        }

        // Pass 1: flatten all documents
        const flattenedRows = items.map((doc) => flattenDocument(doc));

        // Pass 2: discover all keys (union across all rows, first-doc order preserved)
        const keySet = new Set();
        for (const row of flattenedRows) {
            for (const key of Object.keys(row)) keySet.add(key);
        }
        const allKeys = [...keySet];

        // CSV escape helper
        const escapeCsv = (value) => {
            if (value === null || value === undefined || String(value).trim() === '') return '';
            const s = String(value);
            if (s.includes(',') || s.includes('"') || s.includes('\n')) {
                return `"${s.replace(/"/g, '""')}"`;
            }
            return s;
        };

        // Pass 3: build CSV rows
        const csvRows = [allKeys.map(toHeaderLabel).join(',')];
        for (const row of flattenedRows) {
            csvRows.push(allKeys.map((k) => escapeCsv(row[k] !== undefined ? row[k] : '')).join(','));
        }

        const fileName = `order_transaction_report_${Date.now()}.csv`;
        res.writeHead(200, {
            'Content-Type': 'text/csv',
            'Content-Disposition': `attachment; filename="${fileName}"`,
            'X-Record-Count': items.length.toString()
        });
        res.end(csvRows.join('\n'), 'binary');

    } catch (error) {
        console.error('Error exporting order transaction report:', error);
        if (!res.headersSent) {
            return res.status(500).json({
                success: false,
                message: 'Failed to export order transaction report'
            });
        }
    }
};

// ─── Funnel Report ───────────────────────────────────────────────────────────

function buildFunnelBaseMatch(query) {
    const moment = require('moment-timezone');
    const { from_date, to_date, merchant_id, acquirer_id, payment_type, curr_code } = query;
    const funnelTimezone = 'Asia/Kolkata';

    const startDate = from_date
        ? moment.tz(from_date, funnelTimezone).startOf('day').toDate()
        : moment.tz(funnelTimezone).startOf('day').toDate();
    const endDate = to_date
        ? moment.tz(to_date, funnelTimezone).endOf('day').toDate()
        : moment.tz(funnelTimezone).endOf('day').toDate();

    const baseMatch = { createdAt: { $gte: startDate, $lte: endDate } };
    if (merchant_id && mongoose.Types.ObjectId.isValid(merchant_id)) {
        baseMatch['merchant.id'] = new mongoose.Types.ObjectId(merchant_id);
    }
    if (acquirer_id) {
        baseMatch['acquirer_id'] = acquirer_id;
    }
    if (payment_type) {
        baseMatch['payment_type'] = payment_type;
    }
    if (curr_code) {
        baseMatch['curr_code'] = curr_code;
    }

    return { baseMatch, startDate, endDate, from_date, to_date };
}

module.exports.getFunnelFailureMetrics = async function (req, res) {
    try {
        const { baseMatch, startDate, endDate, from_date, to_date } = buildFunnelBaseMatch(req.query);

        if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
            return res.status(400).json({ status: false, message: 'Invalid date format.' });
        }

        const pipeline = [
            { $match: baseMatch },
            {
                $facet: {
                    failure_reason_metrics: [
                        {
                            $addFields: {
                                statusBucket: {
                                    $cond: [{ $eq: ['$status', 'FAIL'] }, 'FAIL', '$status']
                                }
                            }
                        },
                        { $match: { statusBucket: 'FAIL' } },
                        {
                            $addFields: {
                                failureReasonLabel: {
                                    $let: {
                                        vars: {
                                            reason: {
                                                $ifNull: [
                                                    '$failure_reason.step',
                                                    {
                                                        $ifNull: [
                                                            '$failure_reason.message',
                                                            {
                                                                $ifNull: [
                                                                    '$failure_reason.code',
                                                                    { $ifNull: ['$message', 'UNKNOWN'] }
                                                                ]
                                                            }
                                                        ]
                                                    }
                                                ]
                                            }
                                        },
                                        in: {
                                            $cond: [
                                                {
                                                    $eq: [
                                                        { $strLenCP: { $trim: { input: { $toString: '$$reason' } } } },
                                                        0
                                                    ]
                                                },
                                                'UNKNOWN',
                                                { $toString: '$$reason' }
                                            ]
                                        }
                                    }
                                }
                            }
                        },
                        {
                            $group: {
                                _id: '$failureReasonLabel',
                                totalTransactionCount: { $sum: 1 },
                                totalTransactionAmountMinor: { $sum: { $ifNull: ['$amount', 0] } }
                            }
                        },
                        { $sort: { totalTransactionCount: -1, _id: 1 } }
                    ]
                }
            }
        ];

        const [result] = await orders_model.aggregate(pipeline);
        const toMajorAmount = (minor) => Math.round(((minor || 0) / 100) * 100) / 100;

        const failureReasonMetrics = (result.failure_reason_metrics || []).map((item) => ({
            failureReason: item._id || 'UNKNOWN',
            totalTransactionCount: item.totalTransactionCount || 0,
            totalTransactionAmount: toMajorAmount(item.totalTransactionAmountMinor || 0)
        }));

        return res.json({
            status: true,
            from_date: from_date || startDate.toISOString().split('T')[0],
            to_date: to_date || endDate.toISOString().split('T')[0],
            failureReasonMetrics
        });

    } catch (error) {
        console.error('getFunnelFailureMetrics error:', error);
        return res.status(500).json({ status: false, message: error.message || 'Internal server error' });
    }
};

module.exports.getFunnelStageReport = async function (req, res) {
    try {
        const { baseMatch, startDate, endDate, from_date, to_date } = buildFunnelBaseMatch(req.query);

        if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
            return res.status(400).json({ status: false, message: 'Invalid date format.' });
        }

        const pipeline = [
            { $match: baseMatch },
            {
                $facet: {
                    s2_metrics: [
                        { $match: { acquirer_id: { $exists: true, $nin: [null, ''] } } },
                        {
                            $group: {
                                _id: null,
                                totalTransactionCount: { $sum: 1 },
                                totalTransactionAmountMinor: { $sum: { $ifNull: ['$amount', 0] } }
                            }
                        }
                    ],
                    s3_metrics: [
                        { $match: { acquirer_transaction_id: { $exists: true, $nin: [null, ''] } } },
                        {
                            $group: {
                                _id: null,
                                totalTransactionCount: { $sum: 1 },
                                totalTransactionAmountMinor: { $sum: { $ifNull: ['$amount', 0] } }
                            }
                        }
                    ],
                    s6_metrics: [
                        {
                            $addFields: {
                                normalizedStatus: {
                                    $cond: [{ $eq: ['$status', 'CAPURED'] }, 'CAPTURED', '$status']
                                }
                            }
                        },
                        { $match: { normalizedStatus: 'CAPTURED' } },
                        {
                            $group: {
                                _id: null,
                                totalTransactionCount: { $sum: 1 },
                                totalTransactionAmountMinor: { $sum: { $ifNull: ['$amount', 0] } }
                            }
                        }
                    ],
                    s5_metrics: [
                        {
                            $addFields: {
                                statusBucket: {
                                    $cond: [{ $eq: ['$status', 'FAIL'] }, 'FAIL', '$status']
                                }
                            }
                        },
                        { $match: { statusBucket: 'FAIL' } },
                        {
                            $group: {
                                _id: null,
                                totalTransactionCount: { $sum: 1 },
                                totalTransactionAmountMinor: { $sum: { $ifNull: ['$amount', 0] } }
                            }
                        }
                    ],
                    s7_metrics: [
                        { $match: { status: 'REFUNDED' } },
                        {
                            $group: {
                                _id: null,
                                totalTransactionCount: { $sum: 1 },
                                totalTransactionAmountMinor: { $sum: { $ifNull: ['$amount', 0] } }
                            }
                        }
                    ],
                    s8_metrics: [
                        { $match: { status: 'PARTIAL_REFUNDED' } },
                        {
                            $group: {
                                _id: null,
                                totalTransactionCount: { $sum: 1 },
                                totalTransactionAmountMinor: { $sum: { $ifNull: ['$amount', 0] } }
                            }
                        }
                    ],
                    s9_metrics: [
                        { $match: { issettled: true } },
                        {
                            $group: {
                                _id: null,
                                totalTransactionCount: { $sum: 1 },
                                totalTransactionAmountMinor: { $sum: { $ifNull: ['$amount', 0] } }
                            }
                        }
                    ],
                    s10_metrics: [
                        { $match: { status: 'DROPED' } },
                        {
                            $group: {
                                _id: null,
                                totalTransactionCount: { $sum: 1 },
                                totalTransactionAmountMinor: { $sum: { $ifNull: ['$amount', 0] } }
                            }
                        }
                    ],
                    overall: [
                        {
                            $group: {
                                _id: null,
                                totalTransactions: { $sum: 1 },
                                totalAmountMinor: { $sum: { $ifNull: ['$amount', 0] } }
                            }
                        }
                    ]
                }
            }
        ];

        const [result] = await orders_model.aggregate(pipeline);

        const toMajorAmount = (minor) => Math.round(((minor || 0) / 100) * 100) / 100;
        const pick = (arr) => (arr && arr.length > 0)
            ? arr[0]
            : { totalTransactionCount: 0, totalTransactionAmountMinor: 0 };

        const overall = pick(result.overall);
        const s2 = pick(result.s2_metrics);
        const s3 = pick(result.s3_metrics);
        const s6 = pick(result.s6_metrics);
        const s5 = pick(result.s5_metrics);
        const s7 = pick(result.s7_metrics);
        const s8 = pick(result.s8_metrics);
        const s9 = pick(result.s9_metrics);
        const s10 = pick(result.s10_metrics);

        const stageMetrics = [
            {
                status: 'S1',
                statusName: 'S1 Orders Created',
                totalTransactionCount: overall.totalTransactions || 0,
                totalTransactionAmount: toMajorAmount(overall.totalAmountMinor || 0)
            },
            {
                status: 'S2',
                statusName: 'S2 Payment Initiated',
                totalTransactionCount: s2.totalTransactionCount || 0,
                totalTransactionAmount: toMajorAmount(s2.totalTransactionAmountMinor || 0)
            },
            {
                status: 'S3',
                statusName: 'S3 Sent to Acquirer',
                totalTransactionCount: s3.totalTransactionCount || 0,
                totalTransactionAmount: toMajorAmount(s3.totalTransactionAmountMinor || 0)
            },
            {
                status: 'S6',
                statusName: 'S6 Captured',
                totalTransactionCount: s6.totalTransactionCount || 0,
                totalTransactionAmount: toMajorAmount(s6.totalTransactionAmountMinor || 0)
            },
            {
                status: 'S5',
                statusName: 'S5 Failed',
                totalTransactionCount: s5.totalTransactionCount || 0,
                totalTransactionAmount: toMajorAmount(s5.totalTransactionAmountMinor || 0)
            },
            {
                status: 'S7',
                statusName: 'S7 Refunded',
                totalTransactionCount: s7.totalTransactionCount || 0,
                totalTransactionAmount: toMajorAmount(s7.totalTransactionAmountMinor || 0)
            },
            {
                status: 'S8',
                statusName: 'S8 Partial Refunded',
                totalTransactionCount: s8.totalTransactionCount || 0,
                totalTransactionAmount: toMajorAmount(s8.totalTransactionAmountMinor || 0)
            },
            {
                status: 'S9',
                statusName: 'S9 Settled',
                totalTransactionCount: s9.totalTransactionCount || 0,
                totalTransactionAmount: toMajorAmount(s9.totalTransactionAmountMinor || 0)
            },
            {
                status: 'S10',
                statusName: 'S10 Droped',
                totalTransactionCount: s10.totalTransactionCount || 0,
                totalTransactionAmount: toMajorAmount(s10.totalTransactionAmountMinor || 0)
            }
        ];

        return res.json({
            status: true,
            from_date: from_date || startDate.toISOString().split('T')[0],
            to_date: to_date || endDate.toISOString().split('T')[0],
            stageMetrics
        });

    } catch (error) {
        console.error('getFunnelStageReport error:', error);
        return res.status(500).json({ status: false, message: error.message || 'Internal server error' });
    }
};

module.exports.getFunnelReport = async function (req, res) {
    try {
        const moment = require('moment-timezone');

        const { from_date, to_date, merchant_id, acquirer_id, payment_type, curr_code } = req.query;

        // Build date range (default: today UTC)
        const startDate = from_date
            ? moment.utc(from_date).startOf('day').toDate()
            : moment.utc().startOf('day').toDate();
        const endDate = to_date
            ? moment.utc(to_date).endOf('day').toDate()
            : moment.utc().endOf('day').toDate();

        if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
            return res.status(400).json({ status: false, message: 'Invalid date format.' });
        }

        // Base match — date range + optional filters
        const baseMatch = { createdAt: { $gte: startDate, $lte: endDate } };
        if (merchant_id && mongoose.Types.ObjectId.isValid(merchant_id)) {
            baseMatch['merchant.id'] = new mongoose.Types.ObjectId(merchant_id);
        }
        if (acquirer_id) {
            baseMatch['acquirer_id'] = acquirer_id;
        }
        if (payment_type) {
            baseMatch['payment_type'] = payment_type;
        }
        if (curr_code) {
            baseMatch['curr_code'] = curr_code;
        }

        const trackedStatuses = [
            'CREATED',
            'CAPTURED',
            'PENDING',
            'FAIL',
            'DROPED',
            'REFUNDED',
            'PARTIAL_REFUNDED'
        ];

        const pipeline = [
            { $match: baseMatch },
            {
                $facet: {
                    status_metrics: [
                        {
                            $addFields: {
                                statusBucket: {
                                    $cond: [{ $eq: ['$status', 'FAIL'] }, 'FAIL', '$status']
                                }
                            }
                        },
                        { $match: { statusBucket: { $in: trackedStatuses } } },
                        {
                            $group: {
                                _id: '$statusBucket',
                                totalTransactionCount: { $sum: 1 },
                                totalTransactionAmountMinor: { $sum: { $ifNull: ['$amount', 0] } }
                            }
                        },
                        { $sort: { _id: 1 } }
                    ],
                    failure_reason_metrics: [
                        {
                            $addFields: {
                                statusBucket: {
                                    $cond: [{ $eq: ['$status', 'FAIL'] }, 'FAIL', '$status']
                                }
                            }
                        },
                        { $match: { statusBucket: 'FAIL' } },
                        {
                            $addFields: {
                                failureReasonLabel: {
                                    $let: {
                                        vars: {
                                            reason: {
                                                $ifNull: [
                                                    '$failure_reason.step',
                                                    {
                                                        $ifNull: [
                                                            '$failure_reason.message',
                                                            {
                                                                $ifNull: [
                                                                    '$failure_reason.code',
                                                                    { $ifNull: ['$message', 'UNKNOWN'] }
                                                                ]
                                                            }
                                                        ]
                                                    }
                                                ]
                                            }
                                        },
                                        in: {
                                            $cond: [
                                                {
                                                    $eq: [
                                                        { $strLenCP: { $trim: { input: { $toString: '$$reason' } } } },
                                                        0
                                                    ]
                                                },
                                                'UNKNOWN',
                                                { $toString: '$$reason' }
                                            ]
                                        }
                                    }
                                }
                            }
                        },
                        {
                            $group: {
                                _id: '$failureReasonLabel',
                                totalTransactionCount: { $sum: 1 },
                                totalTransactionAmountMinor: { $sum: { $ifNull: ['$amount', 0] } }
                            }
                        },
                        { $sort: { totalTransactionCount: -1, _id: 1 } }
                    ],
                    issettled_metrics: [
                        { $match: { issettled: true } },
                        {
                            $group: {
                                _id: null,
                                totalTransactionCount: { $sum: 1 },
                                totalTransactionAmountMinor: { $sum: { $ifNull: ['$amount', 0] } }
                            }
                        }
                    ],
                    overall: [
                        {
                            $group: {
                                _id: null,
                                totalTransactions: { $sum: 1 },
                                totalAmountMinor: { $sum: { $ifNull: ['$amount', 0] } }
                            }
                        }
                    ]
                }
            }
        ];

        const [result] = await orders_model.aggregate(pipeline);

        const toMajorAmount = (minor) => Math.round(((minor || 0) / 100) * 100) / 100;
        const statusNameMap = {
            CREATED: 'CREATED',
            CAPTURED: 'CAPTURED',
            PENDING: 'PENDING',
            FAIL: 'FAIL',
            DROPED: 'DROPED',
            REFUNDED: 'REFUNDED',
            PARTIAL_REFUNDED: 'PARTIAL_REFUNDED',
            ISSETTLED: 'ISSETTLED'
        };

        const statusMetricMap = (result.status_metrics || []).reduce((acc, item) => {
            acc[item._id] = {
                totalTransactionCount: item.totalTransactionCount || 0,
                totalTransactionAmountMinor: item.totalTransactionAmountMinor || 0
            };
            return acc;
        }, {});

        const overall = (result.overall && result.overall.length > 0)
            ? result.overall[0]
            : { totalTransactions: 0, totalAmountMinor: 0 };

        const statusMetrics = trackedStatuses.map((statusCode) => {
            if (statusCode === 'CREATED') {
                return {
                    status: statusCode,
                    statusName: statusNameMap[statusCode],
                    totalTransactionCount: overall.totalTransactions || 0,
                    totalTransactionAmount: toMajorAmount(overall.totalAmountMinor || 0)
                };
            }
            const metric = statusMetricMap[statusCode] || { totalTransactionCount: 0, totalTransactionAmountMinor: 0 };
            return {
                status: statusCode,
                statusName: statusNameMap[statusCode],
                totalTransactionCount: metric.totalTransactionCount,
                totalTransactionAmount: toMajorAmount(metric.totalTransactionAmountMinor)
            };
        });

        const settledRaw = (result.issettled_metrics && result.issettled_metrics.length > 0)
            ? result.issettled_metrics[0]
            : { totalTransactionCount: 0, totalTransactionAmountMinor: 0 };

        const settledMetric = {
            status: 'ISSETTLED',
            statusName: statusNameMap.ISSETTLED,
            totalTransactionCount: settledRaw.totalTransactionCount || 0,
            totalTransactionAmount: toMajorAmount(settledRaw.totalTransactionAmountMinor || 0)
        };

        const failureReasonMetrics = (result.failure_reason_metrics || []).map((item) => ({
            failureReason: item._id || 'UNKNOWN',
            totalTransactionCount: item.totalTransactionCount || 0,
            totalTransactionAmount: toMajorAmount(item.totalTransactionAmountMinor || 0)
        }));

        return res.json({
            status: true,
            from_date: from_date || startDate.toISOString().split('T')[0],
            to_date:   to_date   || endDate.toISOString().split('T')[0],
            statusMetrics: [...statusMetrics, settledMetric],
            failureReasonMetrics,
            summary: {
                totalTransactions: overall.totalTransactions || 0,
                totalTransactionAmount: toMajorAmount(overall.totalAmountMinor || 0),
                settledTransactionCount: settledMetric.totalTransactionCount,
                settledTransactionAmount: settledMetric.totalTransactionAmount
            }
        });

    } catch (error) {
        console.error('getFunnelReport error:', error);
        return res.status(500).json({ status: false, message: error.message || 'Internal server error' });
    }
};

module.exports.exportFunnelReport = async function (req, res) {
    try {
        const orders_model = require('../models/order_model');
        const moment = require('moment-timezone');
        const funnelTimezone = 'Asia/Kolkata';

        const { from_date, to_date, merchant_id, acquirer_id, payment_type, curr_code } = req.query;

        const startDate = from_date
            ? moment.tz(from_date, funnelTimezone).startOf('day').toDate()
            : moment.tz(funnelTimezone).startOf('day').toDate();
        const endDate = to_date
            ? moment.tz(to_date, funnelTimezone).endOf('day').toDate()
            : moment.tz(funnelTimezone).endOf('day').toDate();

        const baseMatch = { createdAt: { $gte: startDate, $lte: endDate } };
        if (merchant_id && mongoose.Types.ObjectId.isValid(merchant_id)) {
            baseMatch['merchant.id'] = new mongoose.Types.ObjectId(merchant_id);
        }
        if (acquirer_id)   baseMatch['acquirer_id']   = acquirer_id;
        if (payment_type)  baseMatch['payment_type']  = payment_type;
        if (curr_code)     baseMatch['curr_code']      = curr_code;

        const trackedStatuses = [
            'CREATED',
            'CAPTURED',
            'PENDING',
            'FAIL',
            'DROPED',
            'REFUNDED',
            'PARTIAL_REFUNDED'
        ];

        const pipeline = [
            { $match: baseMatch },
            {
                $facet: {
                    status_metrics: [
                        {
                            $addFields: {
                                statusBucket: {
                                    $cond: [{ $eq: ['$status', 'FAIL'] }, 'FAIL', '$status']
                                }
                            }
                        },
                        { $match: { statusBucket: { $in: trackedStatuses } } },
                        {
                            $group: {
                                _id: '$statusBucket',
                                totalTransactionCount: { $sum: 1 },
                                totalTransactionAmountMinor: { $sum: { $ifNull: ['$amount', 0] } }
                            }
                        },
                        { $sort: { _id: 1 } }
                    ],
                    issettled_metrics: [
                        { $match: { issettled: true } },
                        {
                            $group: {
                                _id: null,
                                totalTransactionCount: { $sum: 1 },
                                totalTransactionAmountMinor: { $sum: { $ifNull: ['$amount', 0] } }
                            }
                        }
                    ],
                    overall: [
                        {
                            $group: {
                                _id: null,
                                totalTransactions: { $sum: 1 },
                                totalAmountMinor: { $sum: { $ifNull: ['$amount', 0] } }
                            }
                        }
                    ]
                }
            }
        ];

        const [result] = await orders_model.aggregate(pipeline);

        const toMajorAmount = (minor) => Math.round(((minor || 0) / 100) * 100) / 100;
        const statusNameMap = {
            CREATED: 'CREATED',
            CAPTURED: 'CAPTURED',
            PENDING: 'PENDING',
            FAIL: 'FAIL',
            DROPED: 'DROPED',
            REFUNDED: 'REFUNDED',
            PARTIAL_REFUNDED: 'PARTIAL_REFUNDED',
            ISSETTLED: 'ISSETTLED'
        };

        const escapeCsv = (value) => {
            if (value === null || value === undefined) return '';
            const s = String(value);
            return s.includes(',') || s.includes('"') || s.includes('\n')
                ? `"${s.replace(/"/g, '""')}"` : s;
        };

        const statusMetricMap = (result.status_metrics || []).reduce((acc, item) => {
            acc[item._id] = {
                totalTransactionCount: item.totalTransactionCount || 0,
                totalTransactionAmountMinor: item.totalTransactionAmountMinor || 0
            };
            return acc;
        }, {});

        const overall = (result.overall && result.overall.length > 0)
            ? result.overall[0]
            : { totalTransactions: 0, totalAmountMinor: 0 };

        const statusRows = trackedStatuses.map((statusCode) => {
            if (statusCode === 'CREATED') {
                return [
                    statusNameMap[statusCode],
                    overall.totalTransactions || 0,
                    toMajorAmount(overall.totalAmountMinor || 0)
                ];
            }
            const metric = statusMetricMap[statusCode] || { totalTransactionCount: 0, totalTransactionAmountMinor: 0 };
            return [
                statusNameMap[statusCode],
                metric.totalTransactionCount,
                toMajorAmount(metric.totalTransactionAmountMinor)
            ];
        });

        const settledRaw = (result.issettled_metrics && result.issettled_metrics.length > 0)
            ? result.issettled_metrics[0]
            : { totalTransactionCount: 0, totalTransactionAmountMinor: 0 };

        statusRows.push([
            statusNameMap.ISSETTLED,
            settledRaw.totalTransactionCount || 0,
            toMajorAmount(settledRaw.totalTransactionAmountMinor || 0)
        ]);

        const statusHeaders = ['Status', 'Total Transaction Count', 'Total Transaction Amount'];

        const csvRows = [];
        csvRows.push(
            `Status Distribution Report,${from_date || ''} to ${to_date || ''}`,
            '',
            `Total Transactions,${escapeCsv(overall.totalTransactions || 0)}`,
            `Total Transaction Amount,${escapeCsv(toMajorAmount(overall.totalAmountMinor || 0))}`,
            '',
            '=== STATUS METRICS ===',
            statusHeaders.map(escapeCsv).join(',')
        );

        for (const row of statusRows) {
            csvRows.push(row.map(escapeCsv).join(','));
        }

        const now = new Date();
        const dd = String(now.getDate()).padStart(2,'0');
        const mm = String(now.getMonth()+1).padStart(2,'0');
        const yyyy = now.getFullYear();
        const fileName = `Funnel_Report_${from_date || dd+mm+yyyy}_to_${to_date || dd+mm+yyyy}.csv`;

        res.writeHead(200, {
            'Content-Type': 'text/csv',
            'Content-Disposition': `attachment; filename="${fileName}"`,
            'X-Record-Count': String(overall.totalTransactions || 0)
        });
        res.end(csvRows.join('\n'), 'binary');

    } catch (error) {
        console.error('exportFunnelReport error:', error);
        if (!res.headersSent) {
            return res.status(500).json({ status: false, message: error.message || 'Internal server error' });
        }
    }
};

// ─── Funnel Report PDF Export ────────────────────────────────────────────────

module.exports.exportFunnelReportPdf = async function (req, res) {
    let browser;
    try {
        const puppeteer = require('puppeteer');
        const { baseMatch, from_date, to_date } = buildFunnelBaseMatch(req.query);
        const curr_code  = req.query.curr_code || '';
        const currLabel  = curr_code || 'All Currencies';
        const toMaj = (v) => Math.round(((v || 0) / 100) * 100) / 100;
        const fmt   = (n) => (n ?? 0).toLocaleString('en-US');
        const fmtA  = (n) => (n ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const esc   = (s) => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

        // ── Run all three aggregations in parallel ────────────────────────
        const [statusResult, stageResult, failureResult] = await Promise.all([
            // 1. Status / summary
            orders_model.aggregate([
                { $match: baseMatch },
                { $facet: {
                    status_metrics: [
                        { $addFields: { statusBucket: { $cond: [{ $eq: ['$status', 'FAIL'] }, 'FAIL', '$status'] } } },
                        { $match: { statusBucket: { $in: ['CREATED','CAPTURED','PENDING','FAIL','DROPED','REFUNDED','PARTIAL_REFUNDED'] } } },
                        { $group: { _id: '$statusBucket', cnt: { $sum: 1 }, amt: { $sum: { $ifNull: ['$amount', 0] } } } }
                    ],
                    overall: [
                        { $group: { _id: null, total: { $sum: 1 }, amt: { $sum: { $ifNull: ['$amount', 0] } } } }
                    ]
                }}
            ]),
            // 2. Stage metrics
            orders_model.aggregate([
                { $match: baseMatch },
                { $facet: {
                    s2: [{ $match: { acquirer_id: { $exists: true, $nin: [null,''] } } }, { $group: { _id: null, cnt: { $sum: 1 }, amt: { $sum: { $ifNull: ['$amount',0] } } } }],
                    s3: [{ $match: { acquirer_transaction_id: { $exists: true, $nin: [null,''] } } }, { $group: { _id: null, cnt: { $sum: 1 }, amt: { $sum: { $ifNull: ['$amount',0] } } } }],
                    s6: [{ $addFields: { ns: { $cond: [{ $eq: ['$status','CAPURED'] },'CAPTURED','$status'] } } }, { $match: { ns: 'CAPTURED' } }, { $group: { _id: null, cnt: { $sum: 1 }, amt: { $sum: { $ifNull: ['$amount',0] } } } }],
                    s5: [{ $match: { status: 'FAIL' } }, { $group: { _id: null, cnt: { $sum: 1 }, amt: { $sum: { $ifNull: ['$amount',0] } } } }],
                    s7: [{ $match: { status: 'REFUNDED' } }, { $group: { _id: null, cnt: { $sum: 1 }, amt: { $sum: { $ifNull: ['$amount',0] } } } }],
                    s8: [{ $match: { status: 'PARTIAL_REFUNDED' } }, { $group: { _id: null, cnt: { $sum: 1 }, amt: { $sum: { $ifNull: ['$amount',0] } } } }],
                    s9: [{ $match: { issettled: true } }, { $group: { _id: null, cnt: { $sum: 1 }, amt: { $sum: { $ifNull: ['$amount',0] } } } }],
                    s10: [{ $match: { status: 'DROPED' } }, { $group: { _id: null, cnt: { $sum: 1 }, amt: { $sum: { $ifNull: ['$amount',0] } } } }],
                    overall: [{ $group: { _id: null, total: { $sum: 1 }, amt: { $sum: { $ifNull: ['$amount',0] } } } }]
                }}
            ]),
            // 3. Failure reason metrics
            orders_model.aggregate([
                { $match: baseMatch },
                { $addFields: { statusBucket: { $cond: [{ $in: ['$status',['FAIL','FAILED']] }, 'FAIL', '$status'] } } },
                { $match: { statusBucket: 'FAIL' } },
                { $addFields: { reason: { $ifNull: ['$failure_reason.step', { $ifNull: ['$failure_reason.message', { $ifNull: ['$failure_reason.code', { $ifNull: ['$message','UNKNOWN'] }] }] }] } } },
                { $group: { _id: '$reason', cnt: { $sum: 1 }, amt: { $sum: { $ifNull: ['$amount',0] } } } },
                { $sort: { cnt: -1 } }
            ])
        ]);

        // ── Parse results ─────────────────────────────────────────────────
        const statusRes   = statusResult[0] || {};
        const stageRes    = stageResult[0]  || {};
        const overallStat = (statusRes.overall  || [])[0] || { total: 0, amt: 0 };
        const overallStg  = (stageRes.overall   || [])[0] || { total: 0, amt: 0 };
        const pick        = (arr) => (arr && arr[0]) ? arr[0] : { cnt: 0, amt: 0 };

        const totalTxns   = overallStg.total || 0;
        const statusMap   = (statusRes.status_metrics || []).reduce((m,i) => { m[i._id] = i; return m; }, {});
        const captured    = pick(stageRes.s6).cnt || (statusMap['CAPTURED'] || {}).cnt || 0;
        const failed      = pick(stageRes.s5).cnt || (statusMap['FAIL'] || {}).cnt || 0;
        const successRate = totalTxns > 0 ? (Math.round((captured / totalTxns) * 10000) / 100) : 0;
        const failureRate = totalTxns > 0 ? (Math.round((failed / totalTxns) * 10000) / 100) : 0;

        const stageMetrics = [
            { name: 'S1 Orders Created',    cnt: overallStg.total || 0, amt: toMaj(overallStg.amt) },
            { name: 'S2 Payment Initiated', cnt: pick(stageRes.s2).cnt,  amt: toMaj(pick(stageRes.s2).amt) },
            { name: 'S3 Sent to Acquirer',  cnt: pick(stageRes.s3).cnt,  amt: toMaj(pick(stageRes.s3).amt) },
            { name: 'S6 Captured',          cnt: pick(stageRes.s6).cnt,  amt: toMaj(pick(stageRes.s6).amt) },
            { name: 'S5 Failed',            cnt: pick(stageRes.s5).cnt,  amt: toMaj(pick(stageRes.s5).amt) },
            { name: 'S7 Refunded',          cnt: pick(stageRes.s7).cnt,  amt: toMaj(pick(stageRes.s7).amt) },
            { name: 'S8 Partial Refunded',  cnt: pick(stageRes.s8).cnt,  amt: toMaj(pick(stageRes.s8).amt) },
            { name: 'S9 Settled',           cnt: pick(stageRes.s9).cnt,  amt: toMaj(pick(stageRes.s9).amt) },
            { name: 'S10 Droped',           cnt: pick(stageRes.s10).cnt, amt: toMaj(pick(stageRes.s10).amt) }
        ];

        const failureMetrics = failureResult.map(r => ({
            reason: r._id || 'UNKNOWN',
            cnt: r.cnt || 0,
            amt: toMaj(r.amt)
        }));

        const dateLabel = (from_date && to_date && from_date !== to_date)
            ? `${from_date} – ${to_date}` : (from_date || to_date || '');

        // ── SVG donut builder ─────────────────────────────────────────────
        const STAGE_COLORS   = ['#5470c6','#91cc75','#fac858','#ee6666','#73c0de','#3ba272','#fc8452','#9a60b4','#ea7ccc'];
        const FAILURE_COLORS = ['#ee6666','#fac858','#73c0de','#5470c6','#91cc75','#3ba272','#fc8452','#9a60b4','#ea7ccc','#ff9f7f'];

        const buildDonut = (items, colors, centerValue, title) => {
            const total   = items.reduce((s, i) => s + i.cnt, 0);
            const display = centerValue !== undefined ? centerValue : total;
            const cx = 130, cy = 130, r = 100, ir = 58;
            let angle = -Math.PI / 2, slices = '';
            if (total > 0) {
                items.forEach((item, idx) => {
                    if (item.cnt === 0) return;
                    const ratio = item.cnt / total, sweep = ratio * 2 * Math.PI;
                    const x1 = cx + r * Math.cos(angle),   y1 = cy + r * Math.sin(angle);
                    angle += sweep;
                    const x2  = cx + r  * Math.cos(angle), y2  = cy + r  * Math.sin(angle);
                    const ix1 = cx + ir * Math.cos(angle - sweep), iy1 = cy + ir * Math.sin(angle - sweep);
                    const ix2 = cx + ir * Math.cos(angle),         iy2 = cy + ir * Math.sin(angle);
                    const large = sweep > Math.PI ? 1 : 0;
                    const c = colors[idx % colors.length];
                    slices += `<path d="M ${ix1} ${iy1} L ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} L ${ix2} ${iy2} A ${ir} ${ir} 0 ${large} 0 ${ix1} ${iy1} Z" fill="${c}" opacity="0.9"/>`;
                });
            } else {
                slices = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="#e5e7eb"/><circle cx="${cx}" cy="${cy}" r="${ir}" fill="#fff"/>`;
            }
            const legendRows = items.map((item, idx) => {
                const pct = total > 0 ? ((item.cnt / total) * 100).toFixed(1) : '0.0';
                return `<tr>
                    <td style="padding:3px 4px;"><div style="width:8px;height:8px;border-radius:2px;background:${colors[idx % colors.length]};display:inline-block;"></div></td>
                    <td style="padding:3px 4px;font-size:7.5px;color:#374151;">${esc(item.name || item.reason)}</td>
                    <td style="padding:3px 4px;font-size:7.5px;color:#111827;font-weight:600;text-align:right;">${fmt(item.cnt)}</td>
                    <td style="padding:3px 4px;font-size:7.5px;color:#6b7280;text-align:right;">${pct}%</td>
                </tr>`;
            }).join('');
            return `<div style="border:1px solid #e5e7eb;border-radius:6px;padding:8px;height:100%;box-sizing:border-box;">
                <div style="font-size:8px;font-weight:700;color:#6b7280;letter-spacing:0.5px;text-transform:uppercase;margin-bottom:6px;padding-bottom:4px;border-bottom:1px solid #e5e7eb;">${esc(title)}</div>
                <div style="display:flex;flex-direction:column;align-items:center;">
                    <svg width="200" height="200" viewBox="0 0 260 260">${slices}
                        <text x="${cx}" y="${cy - 6}" text-anchor="middle" fill="#1a2b4a" font-size="18" font-weight="bold" font-family="Arial,sans-serif">${fmt(display)}</text>
                        <text x="${cx}" y="${cy + 12}" text-anchor="middle" fill="#6b7280" font-size="9" font-family="Arial,sans-serif">total</text>
                    </svg>
                    <table style="width:100%;border-collapse:collapse;margin-top:4px;">${legendRows}</table>
                </div>
            </div>`;
        };

        // ── Table rows ────────────────────────────────────────────────────
        const amtHeader = curr_code ? `Txn Amount (${esc(curr_code)})` : 'Txn Amount';

        const stageRows = stageMetrics.map((m) =>
            `<tr>
                <td class="name-col">${esc(m.name)}</td>
                <td class="num-col">${fmt(m.cnt)}</td>
                <td class="num-col">${fmtA(m.amt)}</td>
            </tr>`).join('');

        const failRows = failureMetrics.length
            ? failureMetrics.map((m) =>
                `<tr>
                    <td class="name-col">${esc(m.reason)}</td>
                    <td class="num-col">${fmt(m.cnt)}</td>
                    <td class="num-col">${fmtA(m.amt)}</td>
                </tr>`).join('')
            : '<tr><td colspan="3" style="text-align:center;color:#9ca3af;padding:16px">No failure data</td></tr>';

        // ── HTML template ────────────
        const css = `
            @page{size:A4 portrait;margin:12mm 14mm;}
            *{box-sizing:border-box;margin:0;padding:0;-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important;}
            body{font-family:Arial,sans-serif;font-size:10px;color:#111827;background:#fff;}

            /* Header */
            .report-header{display:flex;justify-content:space-between;align-items:center;padding-bottom:10px;border-bottom:2px solid #1a2b4a;margin-bottom:12px;}
            .brand img{height:36px;display:block;}
            .r-title{font-size:14px;font-weight:700;color:#1a2b4a;text-align:right;}
            .r-sub{font-size:9px;color:#6b7280;margin-top:3px;text-align:right;}

            /* Summary cards */
            .cards{display:flex;gap:8px;margin-bottom:12px;}
            .card{flex:1;border:1px solid #e5e7eb;border-radius:6px;padding:8px 12px;position:relative;overflow:hidden;}
            .card::before{content:'';position:absolute;top:0;left:0;right:0;height:3px;}
            .card.total::before{background:#1a2b4a;}
            .card.success::before{background:#16a34a;}
            .card.failure::before{background:#dc2626;}
            .card-label{font-size:7.5px;font-weight:700;color:#6b7280;letter-spacing:0.7px;text-transform:uppercase;margin-bottom:3px;}
            .card-value{font-size:16px;font-weight:800;line-height:1.1;}
            .card-value.navy{color:#1a2b4a;}
            .card-value.green{color:#16a34a;}
            .card-value.red{color:#dc2626;}
            .card-sub{font-size:7.5px;color:#6b7280;margin-top:2px;}

            /* Section title */
            .section-title{font-size:8px;font-weight:700;color:#6b7280;letter-spacing:0.5px;text-transform:uppercase;margin-bottom:4px;padding-bottom:3px;border-bottom:1px solid #e5e7eb;}

            /* Two-column layout */
            .two-col{display:flex;gap:10px;margin-bottom:10px;}
            .col{flex:1;min-width:0;}

            /* Tables */
            table.dt{width:100%;border-collapse:collapse;}
            table.dt th{background:#1a2b4a;color:#fff;font-size:7.5px;font-weight:700;padding:5px 6px;text-align:left;}
            table.dt th.r{text-align:right;}
            table.dt td{padding:4px 6px;font-size:8px;border-bottom:1px solid #f3f4f6;vertical-align:middle;}
            table.dt tr:nth-child(even) td{background:#f9fafb;}
            .name-col{font-weight:600;color:#111827;}
            .num-col{text-align:right;color:#374151;font-weight:500;}

            /* Charts row */
            .charts-row{display:flex;gap:10px;margin-top:8px;align-items:stretch;}
            .chart-col{flex:1;min-width:0;display:flex;flex-direction:column;}
            .chart-col > div{flex:1;}`;

        const logoPath = path.join(__dirname, '../../src/assets/images/payflowlogo.svg');
        const logoB64  = fs.existsSync(logoPath)
            ? 'data:image/svg+xml;base64,' + fs.readFileSync(logoPath).toString('base64')
            : null;
        const logoBrandHtml = logoB64
            ? `<div class="brand"><img src="${logoB64}" alt="PayFlow"/></div>`
            : `<div class="brand" style="font-size:22px;font-weight:800;color:#1a2b4a;letter-spacing:-0.5px;">Ve<span style="color:#fbbf24;">Pay</span></div>`;

        const html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"/>
            <title>Payment Funnel Report – ${esc(dateLabel)}</title>
            <style>${css}</style></head><body>

            <div class="report-header">
                ${logoBrandHtml}
                <div>
                    <div class="r-title">Payment Funnel Report</div>
                    <div class="r-sub">${esc(dateLabel)} &middot; Currency: ${esc(currLabel)} &middot; ${fmt(totalTxns)} total orders</div>
                </div>
            </div>

            <div class="cards">
                <div class="card total">
                    <div class="card-label">Total Transactions</div>
                    <div class="card-value navy">${fmt(totalTxns)}</div>
                </div>
                <div class="card success">
                    <div class="card-label">Success Rate</div>
                    <div class="card-value green">${successRate}%</div>
                    <div class="card-sub">${fmt(captured)} txns</div>
                </div>
                <div class="card failure">
                    <div class="card-label">Failure Rate</div>
                    <div class="card-value red">${failureRate}%</div>
                    <div class="card-sub">${fmt(failed)} txns</div>
                </div>
            </div>

            <div class="section-title">Stage Wise Report</div>
            <table class="dt" style="margin-bottom:10px;">
                <thead><tr><th>Stage</th><th class="r">Txn Count</th><th class="r">${amtHeader}</th></tr></thead>
                <tbody>${stageRows}</tbody>
            </table>
            <div class="section-title">Failure Reason Distribution</div>
            <table class="dt" style="margin-bottom:10px;">
                <thead><tr><th>Failure Reason</th><th class="r">Txn Count</th><th class="r">${amtHeader}</th></tr></thead>
                <tbody>${failRows}</tbody>
            </table>

            <div class="charts-row">
                <div class="chart-col">${buildDonut(stageMetrics, STAGE_COLORS, totalTxns, 'Stage Wise Distribution')}</div>
                <div class="chart-col">${buildDonut(failureMetrics, FAILURE_COLORS, undefined, 'Failure Reason Distribution')}</div>
            </div>

            </body></html>`;

        // ── Puppeteer → PDF ───────────────────────────────────────────────
        browser = await puppeteer.launch({
            headless: true,
            executablePath: process.env.CHROMIUM_PATH || '/usr/bin/google-chrome',
            args: ['--no-sandbox', '--disable-setuid-sandbox']
        });
        const page = await browser.newPage();
        await page.setContent(html, { waitUntil: 'networkidle0' });
        const pdfBuffer = await page.pdf({ format: 'A4', printBackground: true, margin: { top: '14mm', bottom: '14mm', left: '12mm', right: '12mm' } });
        await browser.close();
        browser = null;

        const fileName = `Funnel_Report_${from_date || 'report'}_to_${to_date || 'report'}.pdf`;
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
        res.setHeader('Content-Length', pdfBuffer.length);
        return res.end(pdfBuffer);

    } catch (error) {
        if (browser) { try { await browser.close(); } catch (_) {} }
        console.error('exportFunnelReportPdf error:', error);
        if (!res.headersSent) {
            return res.status(500).json({ status: false, message: error.message || 'Internal server error' });
        }
    }
};

// ─── Funnel Report Config (Schedule) ────────────────────────────────────────


module.exports.createFunnelReportConfig = async function (req, res) {
    try {
        const { _id, merchant_id, merchant_name, mid, status, recipient_emails, report_type, frequency, doc_format, curr_code, cron_expression } = req.body;
        if (!merchant_id || !merchant_name || !recipient_emails || !recipient_emails.length) {
            return res.status(400).json({ status: false, message: 'merchant_id, merchant_name and recipient_emails are required' });
        }
        const payload = {
            merchant_id,
            merchant_name,
            mid: mid || '',
            status: status || 'active',
            recipient_emails,
            report_type: report_type || 'daily',
            frequency: frequency || 'daily',
            doc_format: doc_format || 'pdf',
            curr_code: curr_code || '',
            cron_expression: cron_expression || '0 0 * * *',
        };
        // Update if _id provided (same pattern as createEmailSchedulerConfig)
        if (_id) {
            const existing = await FunnelReportConfig.findById(_id);
            if (!existing) return res.status(404).json({ status: false, message: 'Config not found' });
            Object.assign(existing, payload);
            const saved = await existing.save();
            refreshFunnelSchedules().catch(error => console.error('refreshFunnelSchedules error:', error));
            return res.json({ status: true, message: 'Funnel report config updated', data: saved });
        }
        const config = await FunnelReportConfig.create(payload);
        refreshFunnelSchedules().catch(error => console.error('refreshFunnelSchedules error:', error));
        return res.json({ status: true, message: 'Funnel report config created', data: config });
    } catch (error) {
        console.error('createFunnelReportConfig error:', error);
        return res.status(500).json({ status: false, message: error.message || 'Internal server error' });
    }
};

module.exports.listFunnelReportConfigs = async function (req, res) {
    try {
        const { page = 1, pagesize = 10, merchant_id, status } = req.body || {};
        const filter = {};
        if (merchant_id) filter.merchant_id = merchant_id;
        if (status) filter.status = status;
        const skip = (Number(page) - 1) * Number(pagesize);
        const [items, total] = await Promise.all([
            FunnelReportConfig.find(filter).sort({ createdAt: -1 }).skip(skip).limit(Number(pagesize)).lean(),
            FunnelReportConfig.countDocuments(filter),
        ]);
        return res.json({ status: true, items, total, page: Number(page), pagesize: Number(pagesize) });
    } catch (error) {
        console.error('listFunnelReportConfigs error:', error);
        return res.status(500).json({ status: false, message: error.message || 'Internal server error' });
    }
};

module.exports.getFunnelReportConfigById = async function (req, res) {
    try {
        const config = await FunnelReportConfig.findById(req.params.id).lean();
        if (!config) return res.status(404).json({ status: false, message: 'Config not found' });
        return res.json({ status: true, data: config });
    } catch (error) {
        console.error('getFunnelReportConfigById error:', error);
        return res.status(500).json({ status: false, message: error.message || 'Internal server error' });
    }
};

module.exports.updateFunnelReportConfig = async function (req, res) {
    try {
        const allowed = ['merchant_id', 'merchant_name', 'mid', 'status', 'recipient_emails', 'report_type', 'frequency', 'doc_format', 'curr_code', 'cron_expression'];
        const update = {};
        allowed.forEach(k => { if (req.body[k] !== undefined) update[k] = req.body[k]; });
        const config = await FunnelReportConfig.findByIdAndUpdate(req.params.id, update, { new: true, runValidators: true }).lean();
        if (!config) return res.status(404).json({ status: false, message: 'Config not found' });
        refreshFunnelSchedules().catch(error => console.error('refreshFunnelSchedules error:', error));
        return res.json({ status: true, message: 'Funnel report config updated', data: config });
    } catch (error) {
        console.error('updateFunnelReportConfig error:', error);
        return res.status(500).json({ status: false, message: error.message || 'Internal server error' });
    }
};

module.exports.deleteFunnelReportConfig = async function (req, res) {
    try {
        const config = await FunnelReportConfig.findByIdAndDelete(req.params.id).lean();
        if (!config) return res.status(404).json({ status: false, message: 'Config not found' });
        refreshFunnelSchedules().catch(error => console.error('refreshFunnelSchedules error:', error));
        return res.json({ status: true, message: 'Funnel report config deleted' });
    } catch (error) {
        console.error('deleteFunnelReportConfig error:', error);
        return res.status(500).json({ status: false, message: error.message || 'Internal server error' });
    }
};

const FunnelEmailLog = require('../models/funnel_email_log');
module.exports.getFunnelEmailLogs = async function (req, res) {
    try {
        const { config_id } = req.params;
        const { page = 1, pagesize = 20 } = req.query;
        const skip = (Number(page) - 1) * Number(pagesize);
        const filter = { funnel_config_id: config_id };
        const [items, total] = await Promise.all([
            FunnelEmailLog.find(filter).sort({ sent_at: -1 }).skip(skip).limit(Number(pagesize)).lean(),
            FunnelEmailLog.countDocuments(filter)
        ]);
        return res.json({ status: true, data: { items, total } });
    } catch (error) {
        console.error('getFunnelEmailLogs error:', error);
        return res.status(500).json({ status: false, message: error.message || 'Internal server error' });
    }
};


/**
 * ===================== SCHEDULER CONFIGURATION MANAGEMENT =====================
 * Manage scheduler configurations with different handlers
 */

/**
 * Create or update a scheduler configuration
 * GET /base/scheduler-config - List all scheduler configurations
 * POST /base/scheduler-config - Create new scheduler configuration
 * PUT /base/scheduler-config/:id - Update scheduler configuration
 */
module.exports.manageSchedulerConfig = async (req, res) => { //NOSONAR
    try {
        const SchedulerConfig = require('../models/scheduler_configuration');
        const { method, id } = req.query;

        // GET: List all scheduler configurations
        if (method === 'list' || !method) {
            const page = parseInt(req.query.page) || 1;
            const pageSize = parseInt(req.query.pageSize) || 10;
            const skip = (page - 1) * pageSize;

            const configs = await SchedulerConfig.find()
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(pageSize)
                .populate('merchant_id', 'name mid')
                .lean();

            const total = await SchedulerConfig.countDocuments();

            return res.status(200).json({
                status: true,
                data: configs,
                total,
                page,
                pageSize,
                totalPages: Math.ceil(total / pageSize)
            });
        }

        // GET: Get specific scheduler configuration
        if (method === 'get' && id) {
            const config = await SchedulerConfig.findById(id)
                .populate('merchant_id', 'name mid')
                .lean();

            if (!config) {
                return res.status(404).json({ status: false, message: 'Scheduler configuration not found' });
            }

            return res.status(200).json({ status: true, data: config });
        }

        // POST: Create new scheduler configuration
        if (method === 'create') {
            const { name, handler, trigger_type, cron_expression, interval, interval_type, merchant_id, handler_config, max_retries } = req.body;

            // Validate required fields
            if (!name || !handler || !trigger_type) {
                return res.status(400).json({
                    status: false,
                    message: 'Name, handler, and trigger_type are required'
                });
            }

            // Validate cron expression for cron trigger type
            if (trigger_type === 'cron' && !cron_expression) {
                return res.status(400).json({
                    status: false,
                    message: 'Cron expression is required for cron trigger type'
                });
            }

            // Validate interval for interval trigger type
            if (trigger_type === 'interval' && (!interval || !interval_type)) {
                return res.status(400).json({
                    status: false,
                    message: 'Interval and interval_type are required for interval trigger type'
                });
            }

            // For PGP_DECRYPTION handler, merchant_id is required
            if (handler === 'PGP_DECRYPTION' && !merchant_id) {
                return res.status(400).json({
                    status: false,
                    message: 'Merchant ID is required for PGP_DECRYPTION handler'
                });
            }

            const config = await SchedulerConfig.create({
                name,
                handler,
                trigger_type,
                cron_expression,
                interval,
                interval_type,
                merchant_id,
                handler_config: handler_config || {},
                max_retries: max_retries || 3,
                created_by: req.user?.id || 'system'
            });

            return res.status(201).json({
                status: true,
                message: 'Scheduler configuration created successfully',
                data: config
            });
        }

        // PUT: Update scheduler configuration
        if (method === 'update' && id) {
            const { name, enabled, trigger_type, cron_expression, interval, interval_type, handler_config, max_retries } = req.body;

            const updateData = {};
            if (name) updateData.name = name;
            if (enabled !== undefined) updateData.enabled = enabled;
            if (trigger_type) updateData.trigger_type = trigger_type;
            if (cron_expression) updateData.cron_expression = cron_expression;
            if (interval) updateData.interval = interval;
            if (interval_type) updateData.interval_type = interval_type;
            if (handler_config) updateData.handler_config = handler_config;
            if (max_retries) updateData.max_retries = max_retries;
            updateData.updated_by = req.user?.id || 'system';

            const config = await SchedulerConfig.findByIdAndUpdate(id, updateData, { new: true });

            if (!config) {
                return res.status(404).json({ status: false, message: 'Scheduler configuration not found' });
            }

            return res.status(200).json({
                status: true,
                message: 'Scheduler configuration updated successfully',
                data: config
            });
        }

        // DELETE: Delete scheduler configuration
        if (method === 'delete' && id) {
            const config = await SchedulerConfig.findByIdAndDelete(id);

            if (!config) {
                return res.status(404).json({ status: false, message: 'Scheduler configuration not found' });
            }

            return res.status(200).json({
                status: true,
                message: 'Scheduler configuration deleted successfully'
            });
        }

        return res.status(400).json({ status: false, message: 'Invalid request method' });

    } catch (error) {
        console.error('Error managing scheduler configuration:', error);
        return res.status(500).json({
            status: false,
            message: error.message || 'Failed to manage scheduler configuration'
        });
    }
};
