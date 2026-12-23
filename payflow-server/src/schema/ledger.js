const { Joi, runValidation, id, currency, csvList, paginationQuery } = require('./common.js');
const { LedgerAccountKind, LedgerOwnerType, LedgerTxnType } = require('../types/ledgerAccounts.js');

/** Gateway codes are checked against the database by the service, not against a fixed list. */
const gatewayCodeFilter = Joi.string()
	.trim()
	.lowercase()
	.pattern(/^[a-z0-9_]{2,40}$/);

const accountIdParamSchema = Joi.object({ accountId: id('ledgerAccount').required() });
const transactionIdParamSchema = Joi.object({ transactionId: id('ledgerTransaction').required() });

const listAccountsSchema = Joi.object({
	...paginationQuery,
	kind: Joi.string().valid(...Object.values(LedgerAccountKind)),
	currency,
	ownerType: Joi.string().valid(...Object.values(LedgerOwnerType)),
});

const listAccountEntriesSchema = Joi.object({ ...paginationQuery });

const listTransactionsSchema = Joi.object({
	...paginationQuery,
	type: csvList(Object.values(LedgerTxnType)),
	paymentId: id('payment'),
	refundId: id('refund'),
	settlementId: id('settlement'),
	gatewayCode: gatewayCodeFilter,
	currency,
});

const currencyQuerySchema = Joi.object({ currency: currency.default('INR') });

/** Path parameter of /core/ledger/accounts/:accountId[...]. */
const validateAccountIdParam = (params) => runValidation(accountIdParamSchema, params, { query: true });
/** Path parameter of /core/ledger/transactions/:transactionId. */
const validateTransactionIdParam = (params) => runValidation(transactionIdParamSchema, params, { query: true });
/** Query of GET /core/ledger/accounts. */
const validateListAccounts = (query) => runValidation(listAccountsSchema, query, { query: true });
/** Query of GET /core/ledger/accounts/:accountId/entries. */
const validateListAccountEntries = (query) => runValidation(listAccountEntriesSchema, query, { query: true });
/** Query of GET /core/ledger/transactions. */
const validateListTransactions = (query) => runValidation(listTransactionsSchema, query, { query: true });
/** Query of GET /core/ledger/balance and GET /core/ledger/trial-balance. */
const validateCurrencyQuery = (query) => runValidation(currencyQuerySchema, query, { query: true });

module.exports = {
	validateAccountIdParam,
	validateTransactionIdParam,
	validateListAccounts,
	validateListAccountEntries,
	validateListTransactions,
	validateCurrencyQuery,
};
