const service = require('./service.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const { validateListTransactions } = require('../../schema/ledger.js');
const { buildContext } = require('../../shared/utils/context.js');

/** Returns the validated payload or throws the 400 VALIDATION_ERROR of the request. */
const validated = (validation) => {
	if (!validation.success) throw ApiError.validation(validation.message, validation.details);
	return validation.data;
};

/** Sends a service result, or throws the ApiError a failed one stands for. */
const respond = (res, result) => {
	if (!result.success) throw ApiError.fromResult(result);
	return ApiResponse.fromResult(res, result);
};

/** GET /core/ledger/transactions */
const listTransactions = async (req, res, next) => {
	try {
		const query = validated(validateListTransactions(req.query));
		return respond(res, await service.listTransactions(query, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

module.exports = { listTransactions };
