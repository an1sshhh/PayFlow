const { ipKeyGenerator } = require('express-rate-limit');

/** IPv6 prefix length treated as one client (one customer / office allocation). */
const IPV6_CLIENT_PREFIX = 56;

/**
 * The client network of an address: an IPv4 address itself, the /56 of an IPv6 address (a client
 * rotates through the addresses of its prefix). Used by the per-account login limiter.
 * @param {string|null|undefined} ip req.ip / ctx.ip
 * @returns {string|null}
 */
function clientNetwork(ip) {
	if (typeof ip !== 'string' || ip === '') return null;
	return ipKeyGenerator(ip, IPV6_CLIENT_PREFIX);
}

module.exports = { IPV6_CLIENT_PREFIX, clientNetwork };
