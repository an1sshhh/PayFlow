const AppLogger = require('../loggers/AppLogger.js');
const { logType } = require('../loggers/types.js');

const LOG_STATE_KEY = '__payflowLog';

/**
 * Picks the structured log fields out of a resource (payment, refund, merchant context ...).
 * Accepts a Payment / Refund document or any object carrying some of the fields.
 * @returns {import('../loggers/types').LogData}
 */
function contextFields(context = {}) {
	if (!context || typeof context !== 'object') return {};
	const id = typeof context._id === 'string' ? context._id : typeof context.id === 'string' ? context.id : undefined;
	const paymentId = context.paymentId ?? (id && id.startsWith('pay_') ? id : undefined);
	const refundId = context.refundId ?? (id && id.startsWith('ref_') ? id : undefined);
	return {
		merchantId: context.merchantId ?? (id && id.startsWith('mer_') ? id : undefined),
		paymentId,
		refundId,
		amount: context.amount,
		currency: context.currency,
		status: context.status,
		gatewayCode: context.gatewayCode,
	};
}

/**
 * Layer 2 - call in the CONTROLLER after the service returned: adds business context to the
 * automatic request/response log lines of this request (so they can be found by payment id,
 * merchant id, status ...).
 *
 *   enrichLog(res, result.data, StepStatus.PAYMENT_CAPTURED);
 *
 * @param {import('express').Response} res
 * @param {object} context a Payment / Refund (document or plain object) or
 *        `{ merchantId, paymentId, refundId, amount, currency, status, gatewayCode }`
 * @param {string} [step] StepStatus value describing the outcome
 */
function enrichLog(res, context, step) {
	if (!res?.locals) return;
	const state = res.locals[LOG_STATE_KEY];
	if (!state) return;
	const fields = contextFields(context);
	for (const [key, value] of Object.entries(fields)) {
		if (value !== undefined && value !== null) state.context[key] = value;
	}
	if (step) state.context.step = step;
}

/**
 * Layer 3 - call in a SERVICE / gateway client / job for an intermediate step that deserves
 * its own log line (gateway call, fallback, ledger posting, webhook attempt ...).
 *
 *   extraLogger(ctx.requestId, payment, { gatewayCode, outcome }, StepStatus.ATTEMPT_FAILED, logType.warn);
 *
 * @param {string} reqId request id (ctx.requestId) or job id
 * @param {object} context resource or `{ merchantId, paymentId, amount, currency, status }`
 * @param {unknown} rawMessage payload of the line (masked before it is written)
 * @param {string} step StepStatus value
 * @param {'info'|'warn'|'error'|'debug'} [type]
 */
function extraLogger(reqId, context, rawMessage, step, type = logType.info) {
	const level = logType[type] ?? logType.info;
	AppLogger[level]({ ...contextFields(context), step, reqId: reqId || '' }, rawMessage);
}

module.exports = { LOG_STATE_KEY, contextFields, enrichLog, extraLogger };
