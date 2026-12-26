const AdminLogs = require("../models/adminLogs");

// Fields that change on every write and carry no audit value.
const IGNORED = new Set([
  "__v",
  "createdAt",
  "updatedAt",
  "created_at",
  "updated_at",
  "updated_at_display",
  "created_at_display",
  // Binary image blobs — never diff/store raw image bytes in the audit trail.
  "banner",
  "logo",
  "image",
]);

function toPlain(doc) {
  if (!doc) return {};
  if (typeof doc.toObject === "function") return doc.toObject();
  try {
    return JSON.parse(JSON.stringify(doc));
  } catch (_e) {
    return doc && typeof doc === "object" ? doc : {};
  }
}

// Field-level before→after diff, mirroring the shape base.controller's .logs()
// produces so the frontend audit-trail renderer works identically.
function computeDiff(before, after) {
  const b = toPlain(before);
  const a = toPlain(after);
  const keys = new Set([...Object.keys(b), ...Object.keys(a)]);
  const changed = [];
  const oldData = {};
  const newData = {};
  for (const k of keys) {
    if (IGNORED.has(k)) continue;
    if (JSON.stringify(b[k]) !== JSON.stringify(a[k])) {
      changed.push(k);
      if (k in b) oldData[k] = b[k];
      if (k in a) newData[k] = a[k];
    }
  }
  return { changed, oldData, newData };
}

/**
 * Write an A-quality audit entry with a before→after field diff.
 *
 * Non-blocking and self-contained: never throws to the caller (errors are
 * logged, not propagated), so controllers can fire-and-forget it right after
 * their DB write. old_data/new_data are masked + normalised by AdminLogs.addLogs,
 * and the module label is taken from the x-activity-page header (falling back to
 * `fallbackName`) so entries read as the page the user used.
 *
 * @param {object}  o
 * @param {object}  o.req          Express request (for actor/ip/header)
 * @param {string}  o.action       AdminLogs action enum value (Create/Update/Delete/…)
 * @param {string}  o.fallbackName Label to use when no page header is present (e.g. model name)
 * @param {object}  o.before       Document state before the change ({} for creates)
 * @param {object}  o.after        Document state after the change ({} for deletes)
 * @param {string} [o.description] Optional human description
 */
async function logChange({ req, action, fallbackName, before, after, description }) {
  try {
    const { changed, oldData, newData } = computeDiff(before, after);

    // Identifier fields included on every entry for recognisability.
    const idSrc = Object.keys(toPlain(after)).length ? toPlain(after) : toPlain(before);
    const ident = {};
    for (const f of ["_id", "name", "code", "email"]) {
      if (idSrc[f] !== undefined) ident[f] = idSrc[f];
    }

    const old_data = Object.keys(oldData).length ? { ...ident, ...oldData } : ident;
    const new_data = Object.keys(newData).length ? { ...ident, ...newData } : ident;

    return await AdminLogs.addLogs({
      req,
      action,
      // addLogs prefers the x-activity-page header; this is the fallback label.
      module_name: fallbackName,
      module_label: fallbackName,
      action_description: description || `${action} ${fallbackName}`,
      changed_fields: changed,
      old_data,
      new_data,
      created_by: req && req.user && req.user.id,
      created_by_name:
        (req && req.user && (req.user.name || req.user.first_name || req.user.email)) || "",
      status: "Success",
      platform: "Admin Panel",
    });
  } catch (e) {
    console.error("auditWrite.logChange failed:", e && e.message);
  }
}

module.exports = { computeDiff, logChange };
