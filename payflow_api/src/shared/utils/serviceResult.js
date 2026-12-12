const ApiError = require('../../core/ApiError.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');

/**
 * Every exported function of a service.js returns a ServiceResult:
 *
 *   success: { success: true,  statusCode, message, data, pagination? }
 *   failure: { success: false, statusCode, message, data: null, code, details }
 *
 * Expected business failures (not found, wrong state, limit reached) are RETURNED with fail().
 * Unexpected errors (database down, bugs) are simply allowed to throw: the controller's
 * try/catch hands them to the error handler, and withTransaction() can retry transient ones.
 */

/**
 * @param {*} [data]
 * @param {string} [message]
 * @param {number} [statusCode] 200 by default; use HttpStatus.CREATED / ACCEPTED where the
 *        contract says so
 * @param {{ pagination?: object }} [extra]
 */
function ok(data = null, message = 'OK', statusCode = HttpStatus.OK, extra = {}) {
	const result = { success: true, statusCode, message, data };
	if (extra.pagination) result.pagination = extra.pagination;
	return result;
}

/** Shorthand for ok(data, message, 201). */
function created(data = null, message = 'Created') {
	return ok(data, message, HttpStatus.CREATED);
}

/** A page of items: `{ success, statusCode: 200, message, data: items, pagination }`. */
function page(items, pagination, message = 'OK') {
	return ok(items, message, HttpStatus.OK, { pagination });
}

/**
 * @param {number} statusCode HTTP status the controller should answer with
 * @param {string} message human readable
 * @param {string} [code] one of ErrorCodes
 * @param {object} [details]
 */
function fail(statusCode, message, code, details) {
	return { success: false, statusCode, message, data: null, code: code ?? null, details: details ?? null };
}

/**
 * For service-to-service calls: returns `result.data`, or throws the matching ApiError when the
 * result is a failure. Inside withTransaction() the throw aborts the transaction.
 *
 *   const { capture } = unwrap(await ledgerService.postCapture(input, { session }));
 */
function unwrap(result) {
	if (!result || result.success !== true) throw ApiError.fromResult(result ?? {});
	return result.data;
}

/**
 * Body of a contract function whose owner has not implemented it yet. Throws 501 NOT_IMPLEMENTED
 * naming the function, so a caller sees exactly what is missing.
 * @param {string} functionName e.g. 'ledger.postCapture'
 * @returns {never}
 */
function notImplemented(functionName) {
	throw ApiError.notImplemented(`${functionName} is not implemented yet`, ErrorCodes.NOT_IMPLEMENTED, {
		function: functionName,
	});
}

module.exports = { ok, created, page, fail, unwrap, notImplemented };
