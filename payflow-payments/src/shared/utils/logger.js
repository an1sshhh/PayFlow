const mongoose = require('mongoose');

const { StepStatus } = require('../../types/stepStatus.js');
const AppLogger = require('../loggers/AppLogger.js');
const { logType } = require('../loggers/types.js');
const { getTimezoneAdjustedTime } = require('../utils/timezone.js');

const RAW_RESPONSE_KEY = /^raw(_?response)?$/i;
const MAX_RAW_SCALAR_LENGTH = 200;

const isPlainObject = (value) => {
	if (typeof value !== 'object' || value === null) return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
};

// Keys that middleware attaches to req.body after the request arrived. validateMerchant sets
// `merchant` to the merchant record, every acquirer credential included. They are not part of
// what the client sent, so they do not belong in the request log.
const SERVER_ATTACHED_KEYS = new Set(['merchant']);

// Controllers wrap the body one level deep when they log it: { body }, { reqData }.
const BODY_WRAPPER_KEYS = new Set(['body', 'reqData']);

const withoutServerAttachedKeys = (object) =>
	Object.fromEntries(Object.entries(object).filter(([key]) => !SERVER_ATTACHED_KEYS.has(key)));

/**
 * Removes the server-attached keys from a request-side log message, at the top level and inside
 * the body wrappers. Anything deeper is the client's own data and is left alone.
 * @param {*} message - The request-side raw message.
 * @returns {*} A cleaned copy, or the value itself when it is not a plain object.
 */
function omitServerAttachedFields(message) {
	if (!isPlainObject(message)) return message;
	const cleaned = withoutServerAttachedKeys(message);
	for (const [key, value] of Object.entries(cleaned)) {
		if (BODY_WRAPPER_KEYS.has(key) && isPlainObject(value)) {
			cleaned[key] = withoutServerAttachedKeys(value);
		}
	}
	return cleaned;
}

// Credentials and sessions: shown as a fixed mask whatever their length, never as a partial value.
const FULLY_MASKED_HEADERS = new Set(['password', 'authorization', 'proxy-authorization', 'cookie', 'set-cookie']);
const HEADER_MASK = '********';
const MAX_HEADER_VALUE_LENGTH = 500;

/**
 * Builds the loggable header object from name/value pairs. Credential headers are fully masked;
 * every other value is left to the logger's key-based masking (api keys, tokens) when the line is
 * written. Names keep the case they arrived with, and a repeated header is joined the way HTTP
 * defines it.
 * @param {Array<[string, *]>} pairs - Header name/value pairs.
 * @returns {object} Header name to (masked) value.
 */
function headersToLoggable(pairs) {
	const headers = new Map();
	for (const [name, rawValue] of pairs) {
		const masked = FULLY_MASKED_HEADERS.has(String(name).toLowerCase());
		let value = masked ? HEADER_MASK : String(rawValue);
		if (value.length > MAX_HEADER_VALUE_LENGTH) {
			value = `${value.slice(0, MAX_HEADER_VALUE_LENGTH)}...(+${value.length - MAX_HEADER_VALUE_LENGTH} chars)`;
		}
		if (!headers.has(name)) {
			headers.set(name, value);
		} else if (!masked) {
			headers.set(name, `${headers.get(name)}, ${value}`);
		}
	}
	return Object.fromEntries(headers);
}

/**
 * The headers of an incoming request as the client sent them (original case, duplicates kept).
 * @param {object} req - Express request.
 * @returns {object} Masked header object for the log.
 */
function requestHeadersForLog(req) {
	const raw = req?.rawHeaders;
	if (Array.isArray(raw) && raw.length > 0) {
		const pairs = [];
		for (let i = 0; i + 1 < raw.length; i += 2) {
			pairs.push([raw[i], raw[i + 1]]);
		}
		return headersToLoggable(pairs);
	}
	return headersToLoggable(Object.entries(req?.headers || {}));
}

/**
 * The headers of a response as written to the wire. Call it after the response was sent: Express
 * adds Content-Length and ETag inside send(), and Node adds Date, Connection and Keep-Alive when
 * it serialises the header block, so none of them are visible through getHeaders() beforehand.
 * @param {object} res - Express response.
 * @returns {object} Masked header object for the log.
 */
function responseHeadersForLog(res) {
	// `_header` is the serialised block Node wrote: a status line, then `Name: value` lines.
	const block = typeof res?._header === 'string' ? res._header : '';
	if (block) {
		const pairs = [];
		for (const line of block.split('\r\n').slice(1)) {
			const colon = line.indexOf(':');
			if (colon > 0) {
				pairs.push([line.slice(0, colon), line.slice(colon + 1).trim()]);
			}
		}
		return headersToLoggable(pairs);
	}
	const headers = typeof res?.getHeaders === 'function' ? res.getHeaders() : {};
	return headersToLoggable(
		Object.entries(headers).map(([name, value]) => [name, Array.isArray(value) ? value.join(', ') : value])
	);
}

/**
 * Cuts the view model out of a page-render result before it is logged. A render result carries
 * everything the template needs (order document, offers, card helpers, ...) and runs to tens of
 * KB; the log only has to say which view was rendered and, for an error page, why.
 * @param {*} rawMessage - The response raw message handed to enrichLogWithOrder.
 * @returns {*} The same value, or a copy whose render_data holds only view_name and errormsg.
 */
function compactRenderData(rawMessage) {
	if (!isPlainObject(rawMessage) || !isPlainObject(rawMessage.render_data)) {
		return rawMessage;
	}
	const { view_name, errormsg } = rawMessage.render_data;
	return { ...rawMessage, render_data: { view_name, errormsg } };
}

/**
 * Collapses a raw acquirer body to its top-level scalar fields (status, amount, ids). Nested
 * objects and arrays become a size marker, long strings are cut.
 * @param {object|Array} raw - The raw acquirer body.
 * @returns {object|string} The compacted body.
 */
function compactScalars(raw) {
	if (Array.isArray(raw)) return `[array:${raw.length}]`;
	const compacted = {};
	for (const [key, value] of Object.entries(raw)) {
		if (Array.isArray(value)) {
			compacted[key] = `[array:${value.length}]`;
		} else if (typeof value === 'object' && value !== null) {
			compacted[key] = `[object:${Object.keys(value).length} keys]`;
		} else if (typeof value === 'string' && value.length > MAX_RAW_SCALAR_LENGTH) {
			compacted[key] = `${value.slice(0, MAX_RAW_SCALAR_LENGTH)}...[TRUNCATED:${value.length}chars]`;
		} else {
			compacted[key] = value;
		}
	}
	return compacted;
}

/**
 * Compacts an acquirer client result (statusCheck / refund) before it is logged as its own line.
 * The exact acquirer body is already written by the axios logger, so `raw_response` is reduced to
 * its scalar fields rather than repeated in full. It is not dropped: a client that bypasses the
 * axios logger has no other record of what the acquirer said. The normalised fields around it
 * (success, status_code, message, ids, failure_*) are kept untouched.
 * @param {*} result - The client result.
 * @param {number} [depth=0] - Recursion depth, bounded so a cyclic result cannot loop.
 * @returns {*} A copy of the result with its raw acquirer body compacted.
 */
function compactAcquirerResult(result, depth = 0) {
	if (!isPlainObject(result) || depth > 2) return result;
	const compacted = {};
	for (const [key, value] of Object.entries(result)) {
		if (RAW_RESPONSE_KEY.test(key) && typeof value === 'object' && value !== null) {
			compacted[key] = compactScalars(value);
		} else {
			compacted[key] = compactAcquirerResult(value, depth + 1);
		}
	}
	return compacted;
}

/**
 * Reduces the merchant's active acquirers to what the priority log needs: which acquirers are
 * candidates and in what order. The full entries carry each acquirer's credential block, which
 * has no place in a log line.
 * @param {Array<object>} acquirers - The sorted, active acquirer entries.
 * @returns {Array<object>|*} identifier / name / type / priority per acquirer.
 */
function summarizeAcquirerPriority(acquirers) {
	if (!Array.isArray(acquirers)) return acquirers;
	return acquirers.map((acquirer) => ({
		identifier: acquirer?.identifier,
		name: acquirer?.name,
		type: acquirer?.type,
		proprity: acquirer?.proprity,
	}));
}

/**
 * Wraps a log-preparation helper so it cannot throw. These run inline in the payment code, as an
 * argument to a log call or around one; a fault in them costs a log line, never a payment.
 * @param {Function} fn - The helper.
 * @param {Function} fallback - Called with the same arguments when `fn` throws. It must return
 *   something safe to log: it never falls back to the unfiltered input where that input could hold
 *   credentials.
 * @returns {Function} The helper, with the failure contained.
 */
function neverThrow(fn, fallback) {
	return (...args) => {
		try {
			return fn(...args);
		} catch (error) {
			console.error(`${fn.name}: log preparation failed:`, error?.message);
			return fallback(...args);
		}
	};
}

const safeCompactRenderData = neverThrow(compactRenderData, (message) => message);
const safeCompactAcquirerResult = neverThrow(compactAcquirerResult, (result) => result);
const safeSummarizeAcquirerPriority = neverThrow(summarizeAcquirerPriority, () => '[acquirer list unavailable]');
const safeOmitServerAttachedFields = neverThrow(omitServerAttachedFields, () => '[request body omitted]');
const safeRequestHeadersForLog = neverThrow(requestHeadersForLog, () => ({}));
const safeResponseHeadersForLog = neverThrow(responseHeadersForLog, () => ({}));

async function enrichLogWithOrder(order, res, rawMessageFromReq, rawMessageFromRes, stepStatus, info = logType.info) {
	if (!order || !res?.locals?.__payflowLog?.req) return;
	const { timezone, formattedTime } = await getTimezoneAdjustedTime(order.merchant?.id);

	const isRawMessageObject = (value) => typeof value === 'object' && value !== null;

	if (rawMessageFromReq && isRawMessageObject(rawMessageFromReq)) {
		Object.assign(res.locals.__payflowLog.req, {
			rawMessage: rawMessageFromReq,
		});
	}

	if (rawMessageFromRes && isRawMessageObject(rawMessageFromRes)) {
		Object.assign(res.locals.__payflowLog.req, {
			rawMessageForRes: safeCompactRenderData(rawMessageFromRes),
		});
	}

	Object.assign(res.locals.__payflowLog.req, {
		merchantOrderToken: order.merchant_order_token,
		payflowTxnId: order.trans_id,
		merchantId: order.merchant?.mid,
		merchantName: order.merchant?.name ?? 'UNKOWN',
		amount: order.amount,
		currency: order.curr_code,
		status: stepStatus ?? order.status,
		orderId: order._id instanceof mongoose.Types.ObjectId ? order._id.toString() : String(order._id),
		acqName: order.acqName ? order.acqName : undefined,
		event: order.event || undefined,
		logType: info,
		timezone,
		title: `${res.locals.__payflowLog.req.step}: ${formattedTime}`,
	});
}

function enrichLogWithOrderAxios(order) {
	if (!order?._id) return;

	return {
		merchantOrderToken: order.merchant_order_token,
		payflowTxnId: order.trans_id,
		merchantId: order.merchant?.mid,
		merchantName: order.merchant?.name || '',
		amount: order.amount,
		currency: order.curr_code,
		orderId: order._id instanceof mongoose.Types.ObjectId ? order._id.toString() : String(order._id),
	};
}

function logWithEnrichment(log) {
	//NOSONAR
	// merge both req and res logs
	// Log the enriched data - handle cases where req or res might be undefined
	if (log.req) {
		// Apply masking to rawMessage if it exists
		const reqLog = { ...log.req };

		reqLog.status = StepStatus.INITIATED; // Default status
		if (reqLog.acqName) {
			reqLog.step = `ACQ_${reqLog.acqName}_WEBHOOK`;
			if (reqLog.event) {
				reqLog.step += `_(${reqLog.event.toUpperCase()})`;
			}
			reqLog.step += '_REQ';
		}

		if (reqLog.rawMessage instanceof URLSearchParams) {
			const rawMessageObj = {};
			for (const [key, value] of reqLog.rawMessage.entries()) {
				rawMessageObj[key] = value;
			}
			reqLog.rawMessage = rawMessageObj;
		}

		if (reqLog.logType === logType.error) {
			AppLogger.error(reqLog, reqLog.rawMessage || 'Request logged');
		} else {
			AppLogger.info(reqLog, reqLog.rawMessage || 'Request logged');
		}
	}

	if (log.res) {
		// Apply masking to rawMessage if it exists
		const resLog = { ...log.res };

		if (resLog.acqName) {
			resLog.step = `ACQ_${resLog.acqName}_WEBHOOK`;
			if (resLog.event) {
				resLog.step += `_(${resLog.event.toUpperCase()})`;
			}
			resLog.step += '_RES';
		}

		if (resLog.logType === logType.error || resLog.statusCode >= 400) {
			AppLogger.error(resLog, resLog.rawMessage || 'Response logged');
		} else {
			AppLogger.info(resLog, resLog.rawMessage || 'Response logged');
		}
	}
}

/**
 * Determines the logging step string based on the API endpoint and type (request/response).
 * @param {string} endpoint - The API endpoint URL.
 * @param {'req' | 'res'} type - The type of log entry ('req' or 'res').
 * @returns {string} The logging step string.
 */
function getStep(endpoint, type) {
	// Extract only the path part, ignoring query parameters
	const pathOnly = endpoint.split('?')[0];
	const steps = [
		{ keyword: 'cancel/byuser', label: 'PayFlow_Merchant_Cancel_ByUser' },
		{ keyword: 'status', label: 'PayFlow_Merchant_Status' },
		{ keyword: 'intent', label: 'PayFlow_Merchant_Create' },
		{ keyword: 'authcapture', label: 'PayFlow_Merchant_AuthCapture' },
		{ keyword: 'api/payment/capture', label: 'PayFlow_Zenith_Capture' },
		{ keyword: 'core/process/payment', label: 'PayFlow_Merchant_Process-Payment' },
		{ keyword: 'capture', label: 'PayFlow_Merchant_Capture' },
		{ keyword: 'payment', subkeyword: 'response', label: 'PayFlow_Merchant_Payment' },
		{ keyword: 'refund', label: 'PayFlow_Merchant_Refund' },
		{ keyword: 'charge', label: 'PayFlow_Merchant_Charge' },
		{ keyword: 'acquirer_webhook', label: 'PayFlow_Merchant_AcquirerWebhook' },
		{ keyword: 'quick/link/view', label: 'QuickLink_View' },
		{ keyword: 'quick/link/submit', label: 'QuickLink_Submit' },
		{ keyword: 'quick/link/confirmation', label: 'QuickLink_Confirm' },
		{ keyword: 'utr/link/pending', label: 'QuickLink_UTR_Pending' },
		{ keyword: 'ENBD/balance-inquiry', label: 'PayFlow_Merchant_Balance_Inquiry' },
		{ keyword: 'ENBD/points-redeem', label: 'PayFlow_Merchant_Points_Redeem' },
		{ keyword: 'ENBD/cancel-redeem', label: 'PayFlow_Merchant_Cancel_Redeem' },
		{ keyword: 'ENBD/oauth/token', label: 'PayFlow_Merchant_ENBD_Token' },
		{ keyword: 'payout/transfer', label: 'PayFlow_Merchant_Payout_Transfer' },
	];

	for (const step of steps) {
		if (pathOnly.includes(step.keyword) && (!step.subkeyword || pathOnly.includes(step.subkeyword))) {
			return `${step.label}_${type === 'req' ? 'Req' : 'Res'}`;
		}
	}

	return `API ${type === 'req' ? 'Req' : 'Res'}`;
}

async function extraLogger(reqId, order, rawMessage, step, type = logType.info) {
	if (!reqId || !order || typeof order !== 'object') {
		AppLogger.error({}, { message: 'Invalid log data provided for extra logging', rawMessage });
		return;
	}
	const timestamp = new Date().toISOString();
	let formattedTime = new Date(timestamp).toLocaleString('en-US', {
		timeZone: 'Asia/Kolkata',
		hour12: false,
	});
	let timezone = 'Asia/Kolkata';

	if (order?.merchant?._id) {
		const { timezoned, formattedTimed } = await getTimezoneAdjustedTime(order.merchant.id);
		formattedTime = formattedTimed;
		timezone = timezoned;
	}

	order = {
		merchantOrderToken: order.merchant_order_token || '',
		payflowTxnId: order.trans_id || '',
		merchantId: order.merchant?.mid || '',
		merchantName: order.merchant?.name ?? 'UNKOWN',
		amount: order.amount || '',
		currency: order.curr_code || '',
		status: order.status || '',
		orderId: order._id instanceof mongoose.Types.ObjectId ? order._id.toString() : String(order._id),
		acqName: order.acqName ? order.acqName : undefined,
		event: order.event || undefined,
		logType: type,
		timezone,
		reqId: reqId,
		timestamp: timestamp,
		step: step + ' (EL)' || 'Extra Logger',
		title: `${step || 'Extra Logger'}: ${formattedTime}`,
	};

	if (type === logType.error) {
		AppLogger.error(order, rawMessage);
		return; //NOSONAR
	} else {
		AppLogger.info(order, rawMessage);
		return; //NOSONAR
	}
}

module.exports = {
	logWithEnrichment,
	enrichLogWithOrder,
	enrichLogWithOrderAxios,
	getStep,
	extraLogger,
	compactRenderData: safeCompactRenderData,
	compactAcquirerResult: safeCompactAcquirerResult,
	summarizeAcquirerPriority: safeSummarizeAcquirerPriority,
	omitServerAttachedFields: safeOmitServerAttachedFields,
	requestHeadersForLog: safeRequestHeadersForLog,
	responseHeadersForLog: safeResponseHeadersForLog,
};
