// server/middleware/adminMenuCache.js
// In-memory cache for admin_menu_registry active list. TTL = 60s.
'use strict';
const TTL_MS = 60 * 1000;
let _cache = null;
let _expiresAt = 0;
module.exports.get = function() { return (_cache && Date.now() < _expiresAt) ? _cache : null; };
module.exports.set = function(entries) { _cache = entries; _expiresAt = Date.now() + TTL_MS; };
module.exports.invalidate = function() { _cache = null; _expiresAt = 0; };
