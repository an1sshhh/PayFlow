/**
 * Normalisation and matching of the merchant monitoring rules (docs/CONTRACT.md 8.9). The same
 * functions normalise what staff save (src/schema/riskSettings.js) and what a payment carries
 * (src/modules/payment/riskControls.js), so both sides compare like with like.
 */

const IPV4_PATTERN = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const IPV4_MAPPED_PREFIX = '::ffff:';
const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const VPA_PATTERN = /^[a-z0-9][a-z0-9._-]{0,99}@[a-z][a-z0-9.-]{1,63}$/;
const PHONE_CHARACTERS = /^\+?[\d\s\-().]+$/;
const PHONE_MIN_DIGITS = 7;
const PHONE_MAX_DIGITS = 15;
const PHONE_SUFFIX_DIGITS = 10;

/**
 * @param {string} value dotted IPv4
 * @returns {number|null} the address as an unsigned 32-bit integer, null when not an IPv4 address
 */
function ipv4ToInt(value) {
	const match = IPV4_PATTERN.exec(String(value ?? '').trim());
	if (!match) return null;
	const parts = match.slice(1).map(Number);
	if (parts.some((part) => part > 255)) return null;
	return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

/** @param {number} value unsigned 32-bit integer @returns {string} dotted IPv4 */
function intToIpv4(value) {
	return [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join('.');
}

/** @returns {string|null} the canonical dotted form (no leading zeros), null when not IPv4 */
function normalizeIpv4(value) {
	const number = ipv4ToInt(value);
	return number === null ? null : intToIpv4(number);
}

/**
 * The caller's IPv4 address as Express derived it (req.ip, `trust proxy` = loopback): an IPv4-mapped
 * IPv6 address (`::ffff:1.2.3.4`) is its IPv4 address; any other IPv6 address has none.
 * @param {string|null|undefined} ip
 * @returns {number|null}
 */
function clientIpv4(ip) {
	if (typeof ip !== 'string' || ip === '') return null;
	const lower = ip.trim().toLowerCase();
	return ipv4ToInt(lower.startsWith(IPV4_MAPPED_PREFIX) ? lower.slice(IPV4_MAPPED_PREFIX.length) : lower);
}

/**
 * @param {number} ip clientIpv4()
 * @param {{ value: string, rangeEnd: string|null }} entry a whitelist entry
 */
function ipInEntry(ip, entry) {
	const start = ipv4ToInt(entry.value);
	if (start === null) return false;
	const end = entry.rangeEnd ? ipv4ToInt(entry.rangeEnd) : start;
	return end !== null && ip >= start && ip <= end;
}

/** @returns {string|null} trimmed, lower case; null when empty */
function normalizeEmail(value) {
	if (typeof value !== 'string') return null;
	const email = value.trim().toLowerCase();
	return email === '' ? null : email;
}

/** @returns {string|null} the domain of an email address (after the last @) */
function emailDomain(email) {
	const normalized = normalizeEmail(email);
	if (!normalized) return null;
	const at = normalized.lastIndexOf('@');
	if (at < 0 || at === normalized.length - 1) return null;
	return normalized.slice(at + 1).replace(/\.$/, '');
}

/**
 * A domain as staff type it: scheme, `www.`, a leading `@`, path, port and trailing dot removed,
 * lower case. Null when what is left is not a host name with at least two labels.
 * @returns {string|null}
 */
function normalizeDomain(value) {
	if (typeof value !== 'string') return null;
	let host = value.trim().toLowerCase();
	host = host.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
	host = host.replace(/^@/, '');
	host = host.split(/[/?#]/)[0];
	host = host.replace(/:\d+$/, '');
	host = host.replace(/\.$/, '');
	host = host.replace(/^www\./, '');
	if (host.length === 0 || host.length > 253) return null;
	const labels = host.split('.');
	if (labels.length < 2 || !labels.every((label) => HOST_LABEL.test(label))) return null;
	return host;
}

/** True when `domain` equals a blocked domain or is a subdomain of one. */
function domainMatches(domain, blocked) {
	return domain === blocked || domain.endsWith(`.${blocked}`);
}

/**
 * A phone number reduced to its digits. Null when it has other characters than digits, spaces,
 * `+ - ( ) .`, or fewer than 7 / more than 15 digits.
 * @returns {string|null}
 */
function normalizePhone(value) {
	if (typeof value !== 'string' || !PHONE_CHARACTERS.test(value.trim())) return null;
	const digits = value.replace(/\D/g, '');
	if (digits.length < PHONE_MIN_DIGITS || digits.length > PHONE_MAX_DIGITS) return null;
	return digits;
}

/** Equal digits, or (both at least 10 digits) the same last 10 digits: +91 98765 43210 = 9876543210. */
function phoneMatches(phone, blocked) {
	if (phone === blocked) return true;
	return (
		phone.length >= PHONE_SUFFIX_DIGITS &&
		blocked.length >= PHONE_SUFFIX_DIGITS &&
		phone.slice(-PHONE_SUFFIX_DIGITS) === blocked.slice(-PHONE_SUFFIX_DIGITS)
	);
}

/** @returns {string|null} trimmed, lower case; null when empty */
function normalizeVpa(value) {
	if (typeof value !== 'string') return null;
	const vpa = value.trim().toLowerCase();
	return vpa === '' ? null : vpa;
}

/** @returns {boolean} true for name@handle */
function isVpa(value) {
	return typeof value === 'string' && VPA_PATTERN.test(value);
}

module.exports = {
	ipv4ToInt,
	intToIpv4,
	normalizeIpv4,
	clientIpv4,
	ipInEntry,
	normalizeEmail,
	emailDomain,
	normalizeDomain,
	domainMatches,
	normalizePhone,
	phoneMatches,
	normalizeVpa,
	isVpa,
	PHONE_MIN_DIGITS,
	PHONE_MAX_DIGITS,
};
