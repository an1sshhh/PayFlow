/**
 * activityAudit — central capture of admin activity across ALL admin pages.
 *
 * Mounted once on `/api/` (after validateSession, before the routers). On every
 * response it decides, from the method + path, whether the request represents a
 * loggable activity and, if so, writes an immutable AdminLogs entry.
 *
 * What it captures:
 *   - Mutations: POST / PUT / PATCH / DELETE that change state.
 *   - Exports:  export / download / report-generation endpoints (any method).
 *
 * What it deliberately does NOT capture (to avoid noise / duplicates):
 *   - Ordinary reads (list / filter / find / byid / statistics …). Per-page
 *     "View" activity is captured once per navigation by the frontend beacon
 *     (POST /base/activity/view), not per underlying GET.
 *   - Routes already richly logged elsewhere (base.controller create/update/
 *     delete/createFormData, merchant-roles, merchant-routes, admin-menu,
 *     user_management, auth) — those keep their field-level diffs.
 *
 * It is fire-and-forget: the log write happens on `res:finish` (after the client
 * already has its response) and every failure is swallowed, so auditing can
 * never slow down or break an API request.
 */

const AdminLogs = require("../models/adminLogs");

// ── Routes already instrumented with their own (richer, field-level) logging;
// skip them here so entries aren't duplicated. base.controller only logs the
// four generic write endpoints below — sibling endpoints like /create1,
// /createProration or /createScheduler are NOT logged there, so they must be
// matched exactly (not by prefix) or they'd be missed entirely.
const ALREADY_LOGGED_EXACT = [
  "/api/base/create", // baseController.create (insert + update diff)
  "/api/base/delete", // baseController.delete
  "/api/base/activity/export", // activityLogController.logExport — self-logs client-side export beacons
  "/api/base/usercreate", // baseController.usercreate — now self-logs (A-quality diff)
  "/api/user_management/create", // user_management_conroller.create — now self-logs (User Mgmt / Card Token / Merchant Card Token). Only /create self-logs; save/save_profile still handled by this middleware.
  "/api/coupon_mgmt/create", // coupon_controller.create (Offers) — now self-logs
  "/api/coupon_mgmt/create_whitelabel", // coupon_controller.createWhitelabel (Whitelabel) — now self-logs
  "/api/base/eod-report/export-log", // baseController.logEodReportExport — self-logs with the stable "End-of-Day Settlement Report" label
  "/api/merchant/approve/new/request", // merchant_controller.approveMerchant — now self-logs with correct Approve action
  "/api/merchant/reject/new/request", // merchant_controller.rejectMerchant — now self-logs with correct Reject action
  "/api/merchant/updateApproveRequests", // merchant_controller.updateMerchantRequests — now self-logs with Approve/Reject/Update action based on status
];
const ALREADY_LOGGED_PREFIX = [
  "/api/base/create/", // baseController.createFormData (/create/:model)
  "/api/base/createDocument/", // baseController.createDocument — self-logs with before→after diff (KYC Configuration)
  "/api/base/update/", // baseController.updateById (/update/:model/:id)
  "/api/scheduler", // scheduler module self-logs (jobs create/update/delete/toggle + manual trigger)
  "/api/merchant-roles", // merchant_role_controller (self-logs, A-quality diff)
  "/api/merchant-routes", // merchant_route_controller (self-logs, A-quality diff)
  "/api/admin-menu", // admin_menu_controller (self-logs, A-quality diff)
  "/api/ga4-masters", // ga4-masters controller (self-logs, A-quality diff)
  "/api/card-schema-regex", // card_schema_regex controller (self-logs, A-quality diff)
  "/api/bin-config", // bin_config controller (self-logs with correct Create/Update/Delete action)
  // NOTE: /api/user_management is NOT prefix-excluded — only /create self-logs
  // (see exact list). save/save_profile still rely on this middleware.
  // NOTE: /api/auth is mounted before this middleware (app.js) and its handlers
  // end the response, so its requests never reach here; auth.js self-logs.
];

// ── Export / download / report-generation endpoints → action "Export".
const EXPORT_PATTERN =
  /(\/export|\/download|\/pdfreport|sample-?file|\/generate(\/|$)|report\/generate|\/recon\/generate|settlement\/generate|\/webanalysisreport|\/pandlreports|\/paymentledgerreports|\/cardtokenreport|\/getCardTokenLogs|\/getMstCardTokenLogs|\/profitandloss|\/instant-report-combined|\/reports$)/i;

// ── Read-style paths that must never be logged here (the frontend beacon owns
// "View"). Applies to POST reads too (this app POSTs many list/filter queries).
// `\/get[a-z]` treats any `/getX` segment (getMerchantSummary, getCount, …) as a
// read — this app names read endpoints get*, and a denylist keyword can't be
// remembered for every future one, so the prefix rule catches them by convention.
const READ_PATTERN =
  /(\/list\b|\/filter\b|\/find\b|\/byid\b|\/get(\/|$|[a-z])|\/search\b|\/statistics\b|\/count\b|\/info\b|\/balance\b|\/summary\b|\/timezones\b|\/counties\b|\/countries\b|\/states\b|\/cities\b|\/scheduler-handlers\b|\/cron-jobs\b|\/journey-logs\b|\/email-logs\b|\/funnel-email-logs\b|\/acqinfo\b|\/acquirerdowntimestatus\b|\/activity\/view\b|\/masters\/|\/settlement$|\/settlement\/group\b|\/documents_by_type\b|\/getmerchantsummary\b|\/getacquirersummary\b)/i;

// ── Explicit action for mutation endpoints whose path keywords would otherwise
// be misclassified. Matched (in order) against the lower-cased path AFTER the
// read/export filters, so these only ever apply to genuine mutations. Money-
// movement/status changes are all "Update" (nothing is created or deleted).
// `\/settle$` matches …/settlement/:id/settle but NOT /settlement/group|save.
const ACTION_OVERRIDES = [
  [/\/payout\/revert(\/|$)/, "Update"],
  [/\/transaction\/status\//, "Update"],
  [/\/settle$/, "Update"],
  [/\/chargebackupdate\b/, "Update"],
  [/\/togglemerchant|\/toggleacquirerdowntime/, "Update"],
];

// ── Friendly module label by first path segment after /api. For /api/base the
// label is refined from the sub-path (see BASE_LABELS below).
const PREFIX_LABELS = {
  acquirer: "Acquirer Configuration",
  merchant: "Merchant Management",
  reseller: "Reseller Management",
  user_management: "User Management",
  coupon_mgmt: "Coupon Management",
  restrict: "Fraud Prevention",
  tickets: "Tickets",
  "email-alert": "Email Alert Configuration",
  reports: "Reports",
  "merchant-routes": "Merchant Routes",
  "merchant-roles": "Merchant Roles",
  "admin-menu": "Admin Menu",
  scheduler: "Scheduler",
  "ga4-masters": "GA4 Masters",
  "bin-config": "BIN Configuration",
  "card-schema-regex": "Card Schema Registry",
  "merchant-card-scheme-config": "Merchant Card Scheme Config",
};

// ── Path→label refinements, checked (in order) before the PREFIX_LABELS
// fallback. Covers /api/base/<seg>… and other routes whose URL prefix doesn't
// match the page users know it by — e.g. the Offers page writes through the
// shared /coupon_mgmt backend, so its entries must read "Offers", not the
// generic "Coupon Management" prefix label. More specific patterns come first.
const BASE_LABELS = [
  // Offers & Whitelabel both post to the shared coupon_mgmt controller.
  [/^\/api\/coupon_mgmt\/create_whitelabel/i, "Whitelabel"],
  [/^\/api\/coupon_mgmt\/create\b/i, "Offers"],
  [/^\/api\/base\/payout(\/|$)/i, "Bulk Payout"],
  [/^\/api\/base\/payouts_ledger/i, "Load Money"],
  [/^\/api\/base\/payouts_contacts/i, "Payout Customer"],
  [/^\/api\/base\/payment_ledger/i, "Merchant Ledger"],
  [/^\/api\/base\/self_ledger/i, "Self Ledger"],
  [/^\/api\/base\/ip_whitelist/i, "IP Whitelisting"],
  [/^\/api\/base\/recon-txn-compare/i, "Recon Transaction Compare"],
  [/^\/api\/base\/recon-txn-logs/i, "Recon Txn Audit Logs"],
  [/^\/api\/base\/recon-mrt-transactions/i, "Recon Transaction Report"],
  [/^\/api\/base\/recon/i, "Reconciliation"],
  [/^\/api\/base\/settlement/i, "Settlements"],
  [/^\/api\/base\/transaction/i, "Transactions"],
  [/^\/api\/base\/chargeback/i, "Transactions"],
  [/^\/api\/base\/smtp/i, "SMTP Configuration"],
  [/^\/api\/base\/site/i, "Panel Configuration"],
  [/^\/api\/base\/scheduler-config/i, "Scheduler Configuration"],
  [/^\/api\/base\/scheduler-handlers/i, "Scheduler"],
  [/^\/api\/base\/funnel-report-config/i, "Funnel Report Schedule"],
  [/^\/api\/base\/email-scheduler-config/i, "Email Scheduler Config"],
  [/^\/api\/base\/toggleacquirerdowntime/i, "Acquirer Downtime"],
  [/^\/api\/base\/usercreate/i, "User Management"],
  [/^\/api\/base\/uploadmultiplerule/i, "Rules Upload"],
];

// ── Routes deliberately excluded from central activity capture. Unlike
// ALREADY_LOGGED_*, these are not logged anywhere else — their only
// audit-worthy moment is a later action, which the frontend reports via an
// export beacon (POST /base/activity/export or a page-specific /export-log).
// E.g. the Subscriptions Report page POSTs /api/base/subscriptionReports on
// every filter/search; logging each of those as an "Export" just spams the
// trail with filter activity, and the actual file download
// (GET /get/subFile/:name) is the event worth recording. Similarly the Recon
// Transaction Compare CSV export (GET /recon-txn-compare/export) is logged by
// the frontend export beacon with the structured filters, so the raw GET must
// stay out (exact match only — /export-log must still be captured).
const NEVER_LOGGED_EXACT = [
  "/api/base/subscriptionReports",
  "/api/base/recon-txn-compare/export",
];

// ── Routes whose x-activity-page header is unreliable and must never be
// trusted, because the frontend action isn't a router navigation (e.g. the
// Profile modal is opened from a dropdown, not a route change) — the header
// can carry whatever page the admin was last on. Force the correct label
// instead of falling back to headerLabel()/AdminLogs.addLogs' own header read.
const FORCE_LABEL_ROUTES = [
  [/^\/api\/user_management\/save_profile\b/i, "Profile"],
];

function forcedLabel(path) {
  for (const [re, label] of FORCE_LABEL_ROUTES) {
    if (re.test(path)) return label;
  }
  return null;
}

function isAlreadyLogged(path) {
  const p = path.toLowerCase();
  return (
    ALREADY_LOGGED_EXACT.some((r) => p === r.toLowerCase()) ||
    ALREADY_LOGGED_PREFIX.some((r) => p.startsWith(r.toLowerCase()))
  );
}

// Collapse Mongo ObjectIds and numeric ids to :id so descriptions group nicely
// and don't leak identifiers into the (already free-text) description.
function cleanPath(path) {
  return path
    .replace(/\/[0-9a-fA-F]{24}(?=\/|$)/g, "/:id")
    .replace(/\/\d+(?=\/|$)/g, "/:id");
}

function titleize(segment) {
  if (!segment) return "";
  return segment
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function resolveLabel(path) {
  for (const [re, label] of BASE_LABELS) {
    if (re.test(path)) return label;
  }
  const segs = path.split("?")[0].split("/").filter(Boolean); // [api, <prefix>, …]
  const prefix = segs[1];
  if (prefix && prefix !== "base" && PREFIX_LABELS[prefix]) return PREFIX_LABELS[prefix];
  // Fallback: humanize the most specific non-id segment.
  const meaningful = segs
    .slice(2)
    .filter((s) => !/^[0-9a-fA-F]{24}$/.test(s) && !/^\d+$/.test(s));
  return titleize(meaningful[0] || prefix || "Admin");
}

// Decide the action verb (must be a value in the AdminLogs action enum), or
// return null to skip logging this request entirely.
function classify(method, path) {
  const p = path.toLowerCase();

  if (EXPORT_PATTERN.test(p)) return "Export";

  // Everything else that is a read is owned by the frontend "View" beacon.
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return null;
  if (READ_PATTERN.test(p)) return null;

  // Explicit overrides for money-movement/status endpoints the generic keyword
  // heuristic below would mislabel (e.g. "payout"/"settle" → Create, "revert"/
  // "reversal" → Delete). These are all state updates, not create/delete.
  for (const [re, action] of ACTION_OVERRIDES) {
    if (re.test(p)) return action;
  }

  if (method === "DELETE") return "Delete";
  if (method === "PUT" || method === "PATCH") return "Update";

  // POST — infer intent from the path keywords, defaulting to a generic change.
  if (/\b(approve)\b|approve/.test(p)) return "Approve";
  if (/\b(reject)\b|reject/.test(p)) return "Reject";
  if (/deactivate|disable/.test(p)) return "Deactivate";
  if (/activate|enable/.test(p)) return "Activate";
  if (/(delete|remove|revert|reversal)/.test(p)) return "Delete";
  // NB: no bare "settle" here — it is a substring of "settlement" (a read path);
  // real settlement writes are caught by the /settle$ override + save/generate.
  if (/(create|add|save|insert|register|new\b|upload|payout|recon\b|copy|generate|\bjobs\b)/.test(p))
    return "Create";
  if (/(update|edit|modify|toggle|status|assign|reset|resend|chargeback|config)/.test(p))
    return "Update";
  return "Update"; // unknown POST mutation → safe generic
}

// ── Test-only exports (vitest) — pure functions exposed for isolated unit
// testing without mocking the full middleware chain. Not used at runtime.
if (typeof process !== "undefined" && process.env.NODE_ENV === "test") {
  module.exports.classify = classify;
  module.exports.resolveLabel = resolveLabel;
  module.exports.headerLabel = headerLabel;
  module.exports.bodyHasRecordId = bodyHasRecordId;
  module.exports.isAlreadyLogged = isAlreadyLogged;
}

// Friendly page label the frontend stamped on the request (x-activity-page).
// This is the most reliable attribution — it names the page the user is on,
// even for endpoints shared by multiple pages. URL-decoded, control-chars
// stripped, length-capped. Empty when absent (falls back to resolveLabel).
function headerLabel(req) {
  try {
    const raw = req.headers && req.headers["x-activity-page"];
    if (!raw) return "";
    return decodeURIComponent(String(raw))
      .replace(/[\u0000-\u001F\u007F]/g, "")
      .trim()
      .slice(0, 120);
  } catch (_e) {
    return "";
  }
}

// Detect an edit vs. a new record. Many pages POST edits to a create-style URL
// (/user_management/create, /base/usercreate, /coupon_mgmt/create …) with the
// record id in the (decrypted) body, so a URL-keyword "Create" is really an
// "Update". Checks the common id shapes: {_id|id} and {data:{_id|id}}.
function bodyHasRecordId(req) {
  try {
    const b = req.body;
    if (!b || typeof b !== "object") return false;
    const d = b.data && typeof b.data === "object" ? b.data : {};
    return Boolean(b._id || b.id || d._id || d.id);
  } catch (_e) {
    return false;
  }
}

function safeBody(req) {
  try {
    // For mutations, req.body has already been decrypted in place by reqDecrypt.
    // For exports, the query string carries the interesting audit context.
    const src =
      req.method === "GET"
        ? { query: req.query }
        : req.body && typeof req.body === "object"
        ? req.body
        : {};
    // addLogs() masks + normalizes; we just guard against oversized/circular bodies.
    const str = JSON.stringify(src);
    if (str && str.length > 20000) return { note: "payload omitted (too large)" };
    return src;
  } catch (_e) {
    return {};
  }
}

module.exports = function activityAudit(req, res, next) {
  // Guard the whole thing so a bug here can never affect the request.
  try {
    const method = (req.method || "GET").toUpperCase();
    const rawPath = (req.originalUrl || req.url || "").split("?")[0];

    // Only admin API paths; skip already-instrumented and deliberately
    // excluded routes up front.
    if (
      !rawPath.startsWith("/api/") ||
      isAlreadyLogged(rawPath) ||
      NEVER_LOGGED_EXACT.some((r) => rawPath.toLowerCase() === r.toLowerCase())
    ) {
      return next();
    }

    const action = classify(method, rawPath);
    if (!action) return next();

    res.on("finish", () => {
      try {
        // Require an authenticated actor (set by per-route verifyToken). Anonymous
        // token failures are frequent and carry no useful audit signal.
        const user = req.user;
        if (!user || !user.id) return;

        const statusCode = res.statusCode || 200;
        const isError = statusCode >= 400;
        // Prefer the page label the frontend stamped on the request; fall back
        // to deriving it from the route when absent (non-page-initiated calls).
        const forced = forcedLabel(rawPath);
        const label = forced || headerLabel(req) || resolveLabel(rawPath);
        // AdminLogs.addLogs() re-reads x-activity-page itself and would override
        // `label` above with a stale header value. The response has already
        // been sent at this point (res:finish), so it's safe to strip the
        // header here for forced-label routes.
        if (forced && req.headers) {
          delete req.headers["x-activity-page"];
        }
        const display = cleanPath(rawPath);
        // Reclassify a create-style URL as an edit when the body carries a
        // record id, so edits through /…/create endpoints read as "Update".
        const effectiveAction =
          action === "Create" && bodyHasRecordId(req) ? "Update" : action;

        AdminLogs.addLogs({
          req,
          action: effectiveAction,
          module_name: label,
          module_label: label,
          action_description: `${effectiveAction} — ${method} ${display}`,
          new_data: safeBody(req),
          created_by: user.id,
          created_by_name: user.first_name || user.name || user.email || "",
          status: isError ? "Failure" : "Success",
          is_error: isError,
          platform: "Admin Panel",
          type: "auto",
        }).catch(() => {
          /* auditing must never surface errors to the request path */
        });
      } catch (_e) {
        /* swallow */
      }
    });
  } catch (_e) {
    /* swallow */
  }
  return next();
};
