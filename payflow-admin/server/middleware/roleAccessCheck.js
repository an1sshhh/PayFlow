// server/middleware/roleAccessCheck.js
//
// Server-side role-based access control middleware for the admin panel API.
//
// This is the real security boundary. The Angular adminPermissionGuard is a UX layer;
// this middleware enforces that the calling admin user actually has View access to the
// resource they are requesting — server-side, on every request.
//
// Usage:
//   const { requireAccess } = require('../middleware/roleAccessCheck');
//   router.post('/filter', verifyToken, requireAccess('Transactions'), resEncrypt, reqDecrypt, controller.filter);
//
// How it works:
//   1. Reads req.user.id (set by verifyToken).
//   2. If user.role === "admin" (superuser) → allow immediately.
//   3. Otherwise loads the role document from the `role` collection.
//   4. Checks whether the required menu label appears in role.access with at least one access: true.
//   5. If not → responds 403 and clears the auth cookies (forces logout on the client side).

'use strict';

const Users      = require('../models/user_management');
const UserRole   = require('../models/role');
const { clearAuthCookies } = require('../utils/cookieManager');

/**
 * Creates a middleware that enforces the calling admin user has View access
 * to the specified menu label.
 *
 * @param {string} menuLabel - The exact label string from acccess.js / admin_menu_registry
 *                             (e.g. "Transactions", "Role Management", "Merchant Routes")
 * @returns {Function} Express middleware
 */
module.exports.requireAccess = function requireAccess(menuLabel) {
  return async function roleAccessMiddleware(req, res, next) {
    try {
      // verifyToken must have run first — req.user.id is guaranteed
      if (!req.user || !req.user.id) {
        return res.status(401).json({ status: false, message: 'Unauthorized' });
      }

      const user = await Users.findById(req.user.id, { role: 1, status: 1, is_deleted: 1 }).lean();
      if (!user || isInactiveAdmin(user)) {
        clearAuthCookies(res);
        return res.status(401).json({ status: false, message: user ? 'Account suspended or removed' : 'User not found', code: user ? 'ACCOUNT_INACTIVE' : undefined });
      }

      // Superusers bypass all checks
      if (user.role && user.role.toString().toLowerCase() === 'admin') {
        return next();
      }

      // Load role document and check access
      const roleDoc = await UserRole.findById(user.role, { access: 1 }).lean();
      if (!roleDoc || !roleDoc.access) {
        clearAuthCookies(res);
        return res.status(403).json({
          status: false,
          message: 'Access denied',
          code: 'NO_ROLE'
        });
      }

      // Find the menu label in role.access and check if any permission is granted
      // Search both top-level items AND their children (hierarchical format)
      let roleAccess = null;

      for (const item of roleDoc.access) {
        // Check if the top-level item matches
        if (item.title === menuLabel) {
          roleAccess = item;
          break;
        }
        // Check children if they exist (hierarchical format)
        if (item.children && Array.isArray(item.children)) {
          const childMatch = item.children.find(function(child) {
            return child.title === menuLabel;
          });
          if (childMatch) {
            roleAccess = childMatch;
            break;
          }
        }
      }

      const hasAccess = roleAccess && roleAccess.access &&
        roleAccess.access.some(function(perm) { return perm.access === true; });

      if (!hasAccess) {
        // Clear cookies so the Angular app is forced to the login page
        clearAuthCookies(res);
        return res.status(403).json({
          status: false,
          message: 'You do not have permission to access this resource',
          code: 'ACCESS_DENIED',
          requiredAccess: menuLabel
        });
      }

      return next();

    } catch (err) {
      console.error('[roleAccessCheck] Error:', err.message);
      return res.status(500).json({ status: false, message: 'Internal server error' });
    }
  };
};

/**
 * Creates a middleware that enforces the calling admin user has the "Edit"
 * permission on the specified menu label. requireAccess only proves View; use
 * this on write endpoints whose UI is gated by the "Edit" permission, so the
 * gate holds even if the request is replayed outside the UI.
 *
 * Unlike requireAccess it does not clear the auth cookies on denial: a
 * view-only user is legitimately signed in and must not be logged out.
 *
 * @param {string} menuLabel - Menu label as in requireAccess (e.g. "Merchant List")
 */
module.exports.requireEditAccess = function requireEditAccess(menuLabel) {
  return async function editAccessMiddleware(req, res, next) {
    try {
      if (!req.user || !req.user.id) {
        return res.status(401).json({ status: false, message: 'Unauthorized' });
      }

      // Same rule as requireAccess: a suspended or deleted admin may not use any permission.
      const user = await Users.findById(req.user.id, { role: 1, status: 1, is_deleted: 1 }).lean();
      if (!user || isInactiveAdmin(user)) {
        clearAuthCookies(res);
        return res.status(401).json({ status: false, message: user ? 'Account suspended or removed' : 'User not found', code: user ? 'ACCOUNT_INACTIVE' : undefined });
      }

      if (user.role && user.role.toString().toLowerCase() === 'admin') {
        return next();
      }

      const roleDoc = await UserRole.findById(user.role, { access: 1 }).lean();
      const items = Array.isArray(roleDoc && roleDoc.access) ? roleDoc.access : [];

      // Same lookup as requireAccess: top-level item or one of its children.
      let roleAccess = null;
      for (const item of items) {
        if (item.title === menuLabel) {
          roleAccess = item;
          break;
        }
        const childMatch = Array.isArray(item.children)
          ? item.children.find(function(child) { return child.title === menuLabel; })
          : null;
        if (childMatch) {
          roleAccess = childMatch;
          break;
        }
      }

      const canEdit = roleAccess && Array.isArray(roleAccess.access) &&
        roleAccess.access.some(function(perm) { return perm.name === 'Edit' && perm.access === true; });

      if (!canEdit) {
        return res.status(403).json({
          status: false,
          message: 'You do not have permission to edit this resource',
          code: 'EDIT_ACCESS_DENIED',
          requiredAccess: menuLabel
        });
      }

      return next();
    } catch (err) {
      console.error('[requireEditAccess] Error:', err.message);
      return res.status(500).json({ status: false, message: 'Internal server error' });
    }
  };
};

/**
 * Convenience middleware: only allows superusers ("admin" role string).
 * Use for sensitive management endpoints.
 */
module.exports.requireSuperuser = async function requireSuperuser(req, res, next) {
  try {
    if (!req.user || !req.user.id) {
      return res.status(401).json({ status: false, message: 'Unauthorized' });
    }

    const user = await Users.findById(req.user.id, { role: 1, status: 1, is_deleted: 1 }).lean();
    if (!user || !user.role || isInactiveAdmin(user) || user.role.toString().toLowerCase() !== 'admin') {
      clearAuthCookies(res);
      return res.status(403).json({
        status: false,
        message: 'Superuser access required',
        code: 'ACCESS_DENIED'
      });
    }

    return next();
  } catch (err) {
    console.error('[requireSuperuser] Error:', err.message);
    return res.status(500).json({ status: false, message: 'Internal server error' });
  }
};

/**
 * Per-user permission snapshot, cached in memory for ACCESS_CACHE_TTL_MS.
 *
 * The database is remote (~300 ms per round trip), and the generic read/write
 * guards check permissions on most API calls. Loading user + role once a
 * minute instead of on every check removes 2–6 round trips per request.
 * Role changes take effect within the TTL.
 */
const ACCESS_CACHE_TTL_MS = 60 * 1000;
const accessCache = new Map(); // userId -> { expires, promise }

/** Deleted (is_deleted) or suspended (status false) admin user. Missing status counts as active. */
function isInactiveAdmin(user) {
  return require('../utils/adminUserStatus').isAdminUserInactive(user);
}

function collectGrantedLabels(access) {
  const labels = new Set();
  const actions = new Map(); // label -> Set of granted action names (lowercase)
  const visit = (item) => {
    if (!item) return;
    if (item.title && Array.isArray(item.access)) {
      const grantedEntries = item.access.filter((p) => p && p.access === true);
      // Page access: any granted entry, named or not (older roles have
      // unnamed entries), same as before action-level checks existed.
      if (grantedEntries.length) {
        labels.add(item.title);
        const set = actions.get(item.title) || new Set();
        grantedEntries
          .filter((p) => p.name)
          .forEach((p) => set.add(String(p.name).toLowerCase().trim()));
        actions.set(item.title, set);
      }
    }
    if (Array.isArray(item.children)) item.children.forEach(visit);
  };
  (access || []).forEach(visit);
  return { labels, actions };
}

async function loadAccessSnapshot(userId) {
  const user = await Users.findById(userId, { role: 1, status: 1, is_deleted: 1 }).lean();
  // Deleted or suspended accounts keep no permissions, even with a valid token.
  if (!user || !user.role || isInactiveAdmin(user)) return { superuser: false, labels: new Set(), actions: new Map() };
  if (user.role.toString().toLowerCase() === 'admin') return { superuser: true, labels: new Set(), actions: new Map() };
  const roleDoc = await UserRole.findById(user.role, { access: 1 }).lean();
  return { superuser: false, ...collectGrantedLabels(roleDoc && roleDoc.access) };
}

function getAccessSnapshot(userId) {
  const key = String(userId);
  const now = Date.now();
  const hit = accessCache.get(key);
  if (hit && hit.expires > now) return hit.promise;
  const promise = loadAccessSnapshot(userId).catch((err) => {
    accessCache.delete(key); // don't cache failures
    throw err;
  });
  accessCache.set(key, { expires: now + ACCESS_CACHE_TTL_MS, promise });
  if (accessCache.size > 5000) {
    for (const [k, v] of accessCache) if (v.expires <= now) accessCache.delete(k);
  }
  return promise;
}

/** Drop cached permissions (all users, or one) — e.g. after a role is edited. */
module.exports.invalidateAccessCache = function invalidateAccessCache(userId) {
  if (userId === undefined) accessCache.clear();
  else accessCache.delete(String(userId));
};

/**
 * Non-middleware form of requireAccess: true when the user is a superuser or
 * their role grants any permission on `menuLabel`. Used by generic endpoints
 * whose required permission depends on the model named in the request.
 * Served from the per-user cache above.
 */
module.exports.hasMenuAccess = async function hasMenuAccess(userId, menuLabel) {
  if (!userId) return false;
  const snap = await getAccessSnapshot(userId);
  return snap.superuser || snap.labels.has(menuLabel);
};

/**
 * True when the user is a superuser or their role grants one of `actionNames`
 * (case-insensitive, e.g. ['Delete']) on `menuLabel`.
 */
module.exports.hasMenuAction = async function hasMenuAction(userId, menuLabel, actionNames) {
  if (!userId) return false;
  const snap = await getAccessSnapshot(userId);
  if (snap.superuser) return true;
  const granted = snap.actions && snap.actions.get(menuLabel);
  if (!granted) return false;
  return (actionNames || []).some((a) => granted.has(String(a).toLowerCase().trim()));
};
