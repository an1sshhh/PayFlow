// server/middleware/routeRegistryCache.js
// In-memory cache for merchant_route_registry active list. TTL = 60s.
'use strict';
const TTL_MS = 60 * 1000;
let _cache = null;
let _expiresAt = 0;
module.exports.get = function() { return (_cache && Date.now() < _expiresAt) ? _cache : null; };
module.exports.set = function(routes) { _cache = routes; _expiresAt = Date.now() + TTL_MS; };
module.exports.invalidate = function() { _cache = null; _expiresAt = 0; };
