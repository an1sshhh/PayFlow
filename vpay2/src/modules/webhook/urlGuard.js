const dns = require('dns');
const net = require('net');

const config = require('../../config.js');

/**
 * Guard against obviously unsafe webhook targets (server-side request forgery): PayFlow's own
 * network must not be reachable through a merchant-supplied URL.
 *
 * Two modes, chosen by `options.allowInsecure`, which defaults to
 * `config.webhooks.allowInsecureTargets` (env WEBHOOK_ALLOW_INSECURE_TARGETS; true only for
 * NODE_ENV=development / test):
 *   - relaxed (development, tests): any http / https URL - localhost receivers and the dev sink work.
 *   - strict  (production): https only, no credentials in the URL, no loopback / private /
 *     link-local / reserved addresses, no internal host names. At delivery time the host name is
 *     also resolved and every address it points to is checked; a name that cannot be resolved is
 *     refused (fail closed).
 *
 * DNS rebinding: the delivery itself connects through pinnedLookup(), which vets every address the
 * connection is about to use - the check and the connection use the SAME answer, so a name that
 * resolves to a public address for the check and to a private one for the connection is never
 * connected to.
 */

const MAX_URL_LENGTH = 2048;
const ALLOWED_PROTOCOLS = Object.freeze(['http:', 'https:']);
const INTERNAL_HOST_SUFFIXES = Object.freeze(['.localhost', '.local', '.internal', '.lan', '.home.arpa']);

// Loopback, private, carrier-grade NAT, link-local (cloud metadata lives there), documentation,
// benchmarking, multicast and reserved ranges.
const blockedAddresses = new net.BlockList();
for (const [network, prefix] of [
	['0.0.0.0', 8],
	['10.0.0.0', 8],
	['100.64.0.0', 10],
	['127.0.0.0', 8],
	['169.254.0.0', 16],
	['172.16.0.0', 12],
	['192.0.0.0', 24],
	['192.0.2.0', 24],
	['192.168.0.0', 16],
	['198.18.0.0', 15],
	['198.51.100.0', 24],
	['203.0.113.0', 24],
	['224.0.0.0', 4],
	['240.0.0.0', 4],
]) {
	blockedAddresses.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
	['::', 127], // unspecified + loopback
	['64:ff9b::', 96], // NAT64
	['2001:db8::', 32], // documentation
	['fc00::', 7], // unique local
	['fe80::', 10], // link-local
	['ff00::', 8], // multicast
]) {
	blockedAddresses.addSubnet(network, prefix, 'ipv6');
}

const IPV4_MAPPED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;
const IPV4_MAPPED_HEX = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i;

/** @returns {string|null} the IPv4 address embedded in an IPv4-mapped IPv6 address */
function mappedIpv4(address) {
	const dotted = IPV4_MAPPED.exec(address);
	if (dotted) return dotted[1];
	const hex = IPV4_MAPPED_HEX.exec(address);
	if (!hex) return null;
	const high = Number.parseInt(hex[1], 16);
	const low = Number.parseInt(hex[2], 16);
	return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
}

/**
 * @param {string} address IPv4 or IPv6 literal
 * @returns {boolean} true for loopback, private, link-local, multicast and reserved addresses
 */
function isPrivateAddress(address) {
	const family = net.isIP(address);
	if (family === 4) return blockedAddresses.check(address, 'ipv4');
	if (family === 6) {
		const embedded = mappedIpv4(address);
		if (embedded) return blockedAddresses.check(embedded, 'ipv4');
		return blockedAddresses.check(address, 'ipv6');
	}
	return false;
}

const allowed = () => ({ allowed: true, reason: null });
const blocked = (reason) => ({ allowed: false, reason });

function relaxedByDefault(options) {
	return options.allowInsecure ?? config.webhooks.allowInsecureTargets;
}

/** Host name of a parsed URL without the brackets of an IPv6 literal, lower-cased. */
function hostOf(parsed) {
	return parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
}

/**
 * Checks a webhook target URL without any network access (used when an endpoint is created or
 * changed, and as the first step of the delivery-time check).
 *
 * @param {string} url
 * @param {{ allowInsecure?: boolean }} [options] allowInsecure: accept http and loopback / private
 *        hosts (default: config.webhooks.allowInsecureTargets)
 * @returns {{ allowed: boolean, reason: string|null }}
 */
function checkWebhookUrl(url, options = {}) {
	if (typeof url !== 'string' || url.trim() === '') return blocked('url is required');
	if (url.length > MAX_URL_LENGTH) return blocked(`url must be at most ${MAX_URL_LENGTH} characters`);

	let parsed;
	try {
		parsed = new URL(url);
	} catch {
		return blocked('url must be a valid absolute URL');
	}
	if (!ALLOWED_PROTOCOLS.includes(parsed.protocol)) return blocked('url must use http or https');
	if (parsed.username !== '' || parsed.password !== '') return blocked('url must not contain credentials');
	const host = hostOf(parsed);
	if (host === '') return blocked('url must contain a host');

	if (relaxedByDefault(options)) return allowed();

	if (parsed.protocol !== 'https:') return blocked('url must use https');
	if (net.isIP(host) !== 0) {
		return isPrivateAddress(host) ? blocked('url must not point to a private or loopback address') : allowed();
	}
	const name = host.replace(/\.$/, '');
	if (name === 'localhost' || !name.includes('.') || INTERNAL_HOST_SUFFIXES.some((suffix) => name.endsWith(suffix))) {
		return blocked('url must not point to an internal host name');
	}
	return allowed();
}

/**
 * Delivery-time check: checkWebhookUrl() plus, in strict mode, a DNS lookup - a public looking
 * name that resolves to a private address is refused.
 *
 * @param {string} url
 * @param {{ allowInsecure?: boolean, lookup?: (hostname: string, options: object) => Promise<{ address: string }[]> }} [options]
 *        lookup: injectable resolver (tests); defaults to dns.promises.lookup
 * @returns {Promise<{ allowed: boolean, reason: string|null }>}
 */
async function checkWebhookTarget(url, options = {}) {
	const verdict = checkWebhookUrl(url, options);
	if (!verdict.allowed || relaxedByDefault(options)) return verdict;

	const host = hostOf(new URL(url));
	if (net.isIP(host) !== 0) return verdict;

	const lookup = options.lookup ?? dns.promises.lookup;
	let addresses;
	try {
		addresses = await lookup(host, { all: true });
	} catch {
		// Fail closed: an answer the guard could not see must not be trusted at connection time.
		return blocked('url host could not be resolved');
	}
	if (!Array.isArray(addresses) || addresses.length === 0) return blocked('url host could not be resolved');
	if (addresses.some((entry) => isPrivateAddress(entry.address))) {
		return blocked('url resolves to a private or loopback address');
	}
	return verdict;
}

/**
 * A `lookup` for http(s).request / net.connect that pins the connection to vetted addresses: the
 * name is resolved once, every address is checked, and only those addresses are handed to the
 * socket. Any private / loopback address in the answer fails the connection before it is opened.
 * In relaxed mode returns undefined (the default resolver is used).
 *
 * @param {{ allowInsecure?: boolean, resolve?: typeof dns.lookup }} [options] resolve: injectable
 *        callback-style resolver (tests); defaults to dns.lookup
 * @returns {((hostname: string, options: object, callback: Function) => void)|undefined}
 */
function pinnedLookup(options = {}) {
	if (relaxedByDefault(options)) return undefined;
	const resolve = options.resolve ?? dns.lookup;
	return (hostname, lookupOptions, callback) => {
		resolve(hostname, { ...lookupOptions, all: true }, (error, addresses) => {
			if (error) return callback(error);
			const list = Array.isArray(addresses) ? addresses : [];
			if (list.length === 0 || list.some((entry) => isPrivateAddress(entry.address))) {
				const refused = new Error(`${hostname} resolves to a private or loopback address`);
				refused.code = 'EBLOCKEDADDRESS';
				return callback(refused);
			}
			if (lookupOptions?.all) return callback(null, list);
			return callback(null, list[0].address, list[0].family);
		});
	};
}

module.exports = { MAX_URL_LENGTH, isPrivateAddress, checkWebhookUrl, checkWebhookTarget, pinnedLookup };
