const { isIP } = require('node:net');

const { UAParser } = require('ua-parser-js');
const { CLIs, Fetchers, Libraries } = require('ua-parser-js/extensions');

const TxnIpAudit = require('../../database/models/txnIpAudit.js');
const AppLogger = require('../loggers/AppLogger.js');

const MAX_FIELD_LENGTH = 100;
const MAX_IPS = 10;
const SERVER_CLIENT_TYPES = new Set(['library', 'cli', 'fetcher']);

// Header values are caller-controlled; cap them so a stuffed header can't bloat the row.
const clean = (value) => {
	if (value === undefined || value === null || value === '') return undefined;
	return String(value).slice(0, MAX_FIELD_LENGTH);
};

const normaliseIp = (ip) => {
	if (!ip) return undefined;
	let value = String(ip).trim();
	if (value.startsWith('::ffff:')) value = value.slice('::ffff:'.length);
	if (value === '::1') value = '127.0.0.1';
	return isIP(value) ? value : undefined;
};

const splitHeader = (value) => (value ? [].concat(value).join(',').split(',') : []);

/**
 * Every valid IP seen for the request, client first: x-forwarded-for hops in
 * order, then x-real-ip, then the socket peer. Non-IP values are dropped.
 */
const extractIpChain = (req) => {
	const headers = req?.headers || {};
	const candidates = [
		...splitHeader(headers['x-forwarded-for']),
		...splitHeader(headers['x-real-ip']),
		req?.socket?.remoteAddress,
	];
	const ips = [];
	for (const candidate of candidates) {
		const ip = normaliseIp(candidate);
		if (ip && !ips.includes(ip)) ips.push(ip);
		if (ips.length === MAX_IPS) break;
	}
	return ips;
};

// Longest IPv6 text form. net.isIP also accepts a zone id (`fe80::1%eth0`) of any length, which would let one header
// put kilobytes into a row, so a value with a zone id or beyond this length is not stored.
const MAX_IP_TEXT_LENGTH = 45;

/**
 * The IP the caller reports in X-Client-Ip-Address (first value if it is a list), normalised like the whitelist check.
 * Undefined when the header is absent or not a plain IP.
 */
const reportedClientIp = (req) => {
	const ip = normaliseIp(splitHeader(req?.headers?.['x-client-ip-address'])[0]);
	return ip && !ip.includes('%') && ip.length <= MAX_IP_TEXT_LENGTH ? ip : undefined;
};

const resolveDeviceType =(deviceType, clientType, osName) => {
	if (deviceType) return deviceType;
	if (SERVER_CLIENT_TYPES.has(clientType)) return 'server';
	if (osName) return 'desktop';
	return 'unknown';
};

/**
 * Builds the IP + device summary stored for audit. The raw user-agent string is
 * deliberately not returned.
 */
const extractUserAgentDetails = (req) => {
	const rawUa = req?.headers?.['user-agent'];
	const { browser, os, device } = rawUa
		? new UAParser(rawUa, [Libraries, CLIs, Fetchers]).getResult()
		: { browser: {}, os: {}, device: {} };
	return {
		ip_address: extractIpChain(req),
		// Self-reported by the caller, so it stays out of ip_address. Like the chain, a value that is not an IP is dropped.
		x_client_ip_address: reportedClientIp(req),
		client: {
			name: clean(browser.name),
			version: clean(browser.version),
			type: clean(browser.type),
		},
		os: {
			name: clean(os.name),
			version: clean(os.version),
		},
		device: {
			type: resolveDeviceType(device.type, browser.type, os.name),
			vendor: clean(device.vendor),
			model: clean(device.model),
		},
	};
};

/**
 * Persists one transaction IP audit row. Never throws: audit must not affect the
 * payment, refund or ENBD loyalty response.
 * `requireIdentifier: false` writes the row even without a trans_id or merchant_order_token
 * (ENBD loyalty routes, where the caller may leave both out).
 */
const recordTxnIpAudit = async ({ req, type, order, comment, fallback = {}, requireIdentifier = true }) => {
	try {
		const transId = clean(order?.trans_id ?? fallback.trans_id);
		const merchantOrderToken = clean(order?.merchant_order_token ?? fallback.merchant_order_token);
		if (requireIdentifier && !transId && !merchantOrderToken) return;
		// mid is required by the schema; skip rather than log a guaranteed save failure.
		const mid = clean(order?.merchant?.mid ?? req?.body?.merchant?.mid ?? req?.headers?.mid);
		if (!mid) return;

		await TxnIpAudit.create({
			type,
			mid,
			trans_id: transId,
			merchant_order_token: merchantOrderToken,
			comment,
			user_agent_details: extractUserAgentDetails(req),
		});
	} catch (error) {
		AppLogger.error(
			{
				step: 'TXN_IP_AUDIT_SAVE_FAILED',
				reqId: req?.requestId || '',
				apiEndPoint: req?.originalUrl,
				status: 'FAILED',
				timestamp: new Date().toISOString(),
				extraData: { type, transId: order?.trans_id ?? fallback.trans_id },
			},
			{ message: error?.message }
		);
	}
};

module.exports = {
	extractUserAgentDetails,
	recordTxnIpAudit,
	reportedClientIp,
};
