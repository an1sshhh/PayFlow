const service = require('./service.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const {
	validateAccountIdParam,
	validateTransactionIdParam,
	validateListAccounts,
	validateListAccountEntries,
	validateListTransactions,
	validateCurrencyQuery,
} = require('../../schema/ledger.js');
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

/** GET /core/ledger/accounts */
const listAccounts = async (req, res, next) => {
	try {
		const query = validated(validateListAccounts(req.query));
		return respond(res, await service.listAccounts(query, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

/** GET /core/ledger/accounts/:accountId */
const getAccount = async (req, res, next) => {
	try {
		const { accountId } = validated(validateAccountIdParam(req.params));
		return respond(res, await service.getAccount(accountId, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

/** GET /core/ledger/accounts/:accountId/entries */
const listAccountEntries = async (req, res, next) => {
	try {
		const { accountId } = validated(validateAccountIdParam(req.params));
		const query = validated(validateListAccountEntries(req.query));
		return respond(res, await service.listAccountEntries(accountId, query, buildContext(req)));
	} catch (error) {
		return next(error);
	}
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

/** GET /core/ledger/transactions/:transactionId */
const getTransaction = async (req, res, next) => {
	try {
		const { transactionId } = validated(validateTransactionIdParam(req.params));
		return respond(res, await service.getTransaction(transactionId, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

/** GET /core/ledger/balance */
const getBalance = async (req, res, next) => {
	try {
		const query = validated(validateCurrencyQuery(req.query));
		return respond(res, await service.getMerchantBalanceSummary(req.merchantId, query));
	} catch (error) {
		return next(error);
	}
};

/** GET /core/ledger/trial-balance */
const getTrialBalance = async (req, res, next) => {
	try {
		const query = validated(validateCurrencyQuery(req.query));
		return respond(res, await service.getTrialBalance(query));
	} catch (error) {
		return next(error);
	}
};

module.exports = {
	listAccounts,
	getAccount,
	listAccountEntries,
	listTransactions,
	getTransaction,
	getBalance,
	getTrialBalance,
};
