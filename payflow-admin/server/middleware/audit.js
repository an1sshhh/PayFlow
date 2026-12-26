const _ = require("lodash");
const mongoose = require("mongoose");
const { maskSensitiveData } = require("../utils/maskSensitiveData");

// NOTE: The AdminLogs model is required lazily inside the methods below (not at
// module load) because adminLogs.js now applies this plugin — a top-level
// require here would create a load-time circular dependency. At call time both
// modules are fully initialised, so require() returns the real model.

// Friendly page label the admin SPA stamps on every mutating request
// (header `x-activity-page`; see AuthInterceptor). Preferred for module_name/
// module_label so audit rows read as the page the user used (e.g. "Merchant
// Roles") instead of the raw model name ("merchant_role"). Decoded, control
// chars stripped, length-capped. Empty when the header is absent.
function resolveActivityLabel(req) {
  try {
    const raw = req && req.headers && req.headers["x-activity-page"];
    if (!raw) return "";
    return decodeURIComponent(String(raw))
      .replace(/[\x00-\x1F\x7F]/g, "")
      .trim()
      .slice(0, 120);
  } catch (_e) {
    return "";
  }
}
module.exports.resolveActivityLabel = resolveActivityLabel;

// Extract the browser / user-agent string from the request, when available.
function resolveUserAgent(data) {
  const req = data && data.req;
  if (data && data.user_agent) return data.user_agent;
  if (req && req.headers) return req.headers["user-agent"] || "";
  return "";
}

// Resolve the acting user's role. Prefer an explicit value, then the decoded
// JWT (req.user.role) so no extra DB lookup is needed on the hot path.
function resolveUserRole(data) {
  if (data && data.user_role) return data.user_role;
  const req = data && data.req;
  if (req && req.user && req.user.role) return req.user.role;
  return "";
}

// Extract the client IP from a request across the proxy/socket variants.
function resolveIp(req) {
  if (!req) return null;
  if (req.headers && req.headers["x-forwarded-for"]) return req.headers["x-forwarded-for"];
  if (req.connection && req.connection.remoteAddress) return req.connection.remoteAddress;
  if (req.socket && req.socket.remoteAddress) return req.socket.remoteAddress;
  if (req.connection && req.connection.socket && req.connection.socket.remoteAddress) {
    return req.connection.socket.remoteAddress;
  }
  return null;
}

module.exports.resolveIp = resolveIp;
module.exports.resolveUserAgent = resolveUserAgent;

function findUnmatchedData(obj1, obj2) {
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

  return {
    before: beforeValues,
    after: afterValues
  };
}



module.exports.findUnmatchedData = findUnmatchedData;

// Actions that are authentication lifecycle events. Their audit entries must
// always read "Authentication" as the module, regardless of the x-activity-page
// header the frontend stamped on the request (see addLogs below).
const AUTH_ACTIONS = new Set(["Login", "Logout", "Timeout", "Failed_Login"]);

// Field names, checked in order, that commonly hold a reference to the
// merchant a document belongs to. Used to auto-resolve merchant_id/merchant_name
// on every audit entry without every caller having to pass them explicitly.
const MERCHANT_REF_FIELDS = ["merchant_id", "merchantId", "merchant"];

// Resolve { merchant_id, merchant_name } for an audit entry so the Activity
// Logs page can show/filter "which merchant" a change was made for.
// Resolution order:
//   1. Explicit data.merchant_id / data.merchant_name passed by the caller.
//   2. The audited document IS a merchant (this.constructor.modelName === 'merchant').
//   3. The audited document carries a merchant reference field (merchant_id/merchantId/merchant)
//      — looked up once to resolve its display name.
// Never throws — audit logging must not fail because merchant lookup failed.
async function resolveMerchantContext(doc, data) {
  try {
    if (data && (data.merchant_id || data.merchant_name)) {
      return {
        merchant_id: data.merchant_id || undefined,
        merchant_name: data.merchant_name || "",
      };
    }

    if (doc && doc.constructor && doc.constructor.modelName === "merchant") {
      return { merchant_id: doc._id, merchant_name: doc.name || "" };
    }

    if (doc) {
      for (const field of MERCHANT_REF_FIELDS) {
        const ref = doc[field];
        if (ref && mongoose.Types.ObjectId.isValid(ref)) {
          const Merchant = require("../models/merchant");
          const found = await Merchant.findById(ref, { name: 1 }).lean();
          if (found) {
            return { merchant_id: found._id, merchant_name: found.name || "" };
          }
          return { merchant_id: ref, merchant_name: "" };
        }
      }
    }

    return { merchant_id: undefined, merchant_name: "" };
  } catch (_e) {
    return { merchant_id: undefined, merchant_name: "" };
  }
}
module.exports.resolveMerchantContext = resolveMerchantContext;

// Same idea as resolveMerchantContext, but for the addLogs() static path where
// there is no Mongoose document instance — only the raw `data` payload the
// caller passed and (for centrally auto-captured requests) the original req.
// Checked in order:
//   1. Explicit data.merchant_id / data.merchant_name.
//   2. A merchant_id nested inside data.new_data / data.old_data (bulk BIN
//      upload, export beacon, etc. already attach it there).
//   3. req.body.merchant_id / req.body.data.merchant_id, or req.params.id when
//      the request path is a /api/merchant/... route (the :id there is the
//      merchant's own _id for most merchant sub-resource endpoints).
// Never throws — audit logging must not fail because merchant lookup failed.
async function resolveMerchantContextForAddLogs(rest, req) {
  try {
    if (rest.merchant_id || rest.merchant_name) {
      return { merchant_id: rest.merchant_id || undefined, merchant_name: rest.merchant_name || "" };
    }

    const fromPayload = (val) => {
      if (!val) return null;
      const obj = typeof val === "string" ? (() => { try { return JSON.parse(val); } catch (_e) { return null; } })() : val;
      return obj && typeof obj === "object" ? obj.merchant_id : null;
    };
    let candidateId = fromPayload(rest.new_data) || fromPayload(rest.old_data);

    if (!candidateId && req) {
      candidateId =
        req.body?.merchant_id ||
        req.body?.data?.merchant_id ||
        (typeof req.originalUrl === "string" && /^\/api\/merchant\//i.test(req.originalUrl) && req.params?.id) ||
        null;
    }

    if (candidateId && mongoose.Types.ObjectId.isValid(candidateId)) {
      const Merchant = require("../models/merchant");
      const found = await Merchant.findById(candidateId, { name: 1 }).lean();
      if (found) return { merchant_id: found._id, merchant_name: found.name || "" };
      return { merchant_id: candidateId, merchant_name: "" };
    }

    return { merchant_id: undefined, merchant_name: "" };
  } catch (_e) {
    return { merchant_id: undefined, merchant_name: "" };
  }
}
module.exports.resolveMerchantContextForAddLogs = resolveMerchantContextForAddLogs;

module.exports.adminLogsPlugin = function (schema) {
  schema.post("init", (doc) => {
    doc._original = doc.toObject({
      transform: false
    });
  });

  schema.statics.updateDoc = async function (filter, data, options = {}) {

    console.log("filter", filter)
    console.log("data", data)

    console.log("options", options)

    let doc = await this.findOne(filter);
    if (doc) {

      console.log("doc", doc)

      doc.newDocData = data;
      doc.newDocData.updatedAt = new Date();
      return doc.save();
    }
    if (options.upsert) {
      return this(data).save();
    }
    throw { // NOSONAR
      status: 404, // NOSONAR
    }; // NOSONAR
  };

  schema.pre("save", function (next) {
    if (this.newDocData) {
      // Compute diff BEFORE fields are overwritten
      this._diff = findUnmatchedData(this._original || {}, this.newDocData);
      Object.keys(this.newDocData).map((key) => {
        this[key] = this.newDocData[key];
      });
    }
    next();
  });

  schema.methods.logs = async function (data) {
    const AdminLogs = require("../models/adminLogs");

    // Use _diff if pre-computed (via pre("save") or manually set), otherwise compute now
    const result = this._diff || findUnmatchedData(this._original || {}, this.newDocData || {});

    console.log("result (old vs new diff):", result);

    // Build identifier fields from the document to include in every log entry
    const identifierFields = {};
    if (this._id)   identifierFields._id   = this._id;
    if (this.name)  identifierFields.name  = this.name;
    if (this.code)  identifierFields.code  = this.code;
    if (this.email) identifierFields.email = this.email;

    const oldDataWithId = Object.keys(result.before).length > 0
      ? { ...identifierFields, ...result.before }
      : identifierFields;

    const newDataWithId = Object.keys(result.after).length > 0
      ? { ...identifierFields, ...result.after }
      : identifierFields;



    /* -------  Do not remove this commented code ------- */
    /* ---- if no changes detected will not create logs code start here ---- */

    /* ---- if no changes detected will not create logs code end here ---- */
    let ip = data && data.req ?
      data && data.req.headers["x-forwarded-for"] ||
      data && data.req.connection.remoteAddress ||
      data && data.req.socket.remoteAddress ||
      (data && data.req.connection.socket ? // NOSONAR
        data && data.req.connection.socket.remoteAddress : // NOSONAR
        null) : // NOSONAR
      null;

    // List of fields that actually changed (excludes identifier-only entries)
    const changedFields = Object.keys(result.after || {}).filter(
      (k) => k !== "_id" && k !== "name" && k !== "code" && k !== "email"
    );

    const moduleName = data.module_name ? data.module_name : this.constructor.modelName;
    const isError = data.is_error ? data.is_error : false;
    const auditStatus = data.status || (isError ? "Failure" : "Success");
    const merchantContext = await resolveMerchantContext(this, data);

    return new AdminLogs({
      ip,
      user_agent: resolveUserAgent(data),
      module_id: this._id,
      module_label: data.module_label,
      module_name: moduleName,
      merchant_id: merchantContext.merchant_id,
      merchant_name: merchantContext.merchant_name,
      action: data.action,
      action_description: data.action_description
        ? data.action_description
        : `${data.action || "Action"} on ${data.module_label || moduleName}`,
      changed_fields: changedFields,
      status: auditStatus,
      // Mask secrets/PANs before persisting to the immutable audit trail.
      old_data: maskSensitiveData(JSON.stringify(oldDataWithId)),
      new_data: maskSensitiveData(JSON.stringify(newDataWithId)),
      created_by: data.created_by_id ?
        data.created_by_id :
        this[data.created_by],
      created_by_name: data.created_by_name ? data.created_by_name : "",
      user_role: resolveUserRole(data),
      type: data.type ? data.type : "",
      platform: data.platform ? data.platform : "",
      is_error: isError,
    }).save();
  };

  schema.statics.addLogs = async function (data) {
    const AdminLogs = require("../models/adminLogs");
    const ip = resolveIp(data && data.req);
    // Don't persist the raw req object onto the log document.
    const { req, ...rest } = data;
    // Authentication events (Login/Logout/Timeout/Failed_Login) must always be
    // attributed to the "Authentication" module. The x-activity-page header
    // stamps the page the user was last on (e.g. a logout clicked from the
    // Dashboard) and must never override the module for these events.
    const headerLabel = resolveActivityLabel(req);
    const activityLabel = AUTH_ACTIONS.has(rest.action)
      ? rest.module_label || rest.module_name || "Authentication"
      : // Otherwise prefer the page label from the request header so entries
        // read as the page the user used, not the technical model name.
        headerLabel || rest.module_label || rest.module_name;
    // Mask secrets/PANs in any supplied old/new payloads before persisting,
    // then normalize to a JSON string so storage matches the .logs() path.
    // old_data/new_data are Mixed, so an object payload would otherwise be
    // persisted as a raw object and break the frontend diff renderer.
    const normalizeLogData = (value) => {
      const masked = maskSensitiveData(value);
      return masked !== null && typeof masked === "object"
        ? JSON.stringify(masked)
        : masked;
    };
    const merchantContext = await resolveMerchantContextForAddLogs(rest, req);
    if (rest.old_data !== undefined) rest.old_data = normalizeLogData(rest.old_data);
    if (rest.new_data !== undefined) rest.new_data = normalizeLogData(rest.new_data);
    const auditStatus = data.status || (data.is_error ? "Failure" : "Success");
    const doc = new AdminLogs({
      ip,
      user_agent: resolveUserAgent(data),
      user_role: resolveUserRole(data),
      status: auditStatus,
      module_name: data.module_name ? data.module_name : this.modelName,
      ...rest,
      // After ...rest so the resolved page label wins over any technical
      // module_name/module_label the caller passed.
      module_name: activityLabel || this.modelName,
      module_label: activityLabel || rest.module_label || this.modelName,
      merchant_id: merchantContext.merchant_id,
      merchant_name: merchantContext.merchant_name,
    });
    return doc.save().then(
      (saved) => {
        return saved;
      },
      (err) => {
        console.error(`[addLogs] SAVE FAILED: ${err.name}: ${err.message}`);
        throw err;
      }
    );
  };
};