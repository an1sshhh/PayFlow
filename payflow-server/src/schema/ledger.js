const { Joi, runValidation, id, currency, csvList, paginationQuery } = require('./common.js');
const { LedgerTxnType } = require('../types/ledgerAccounts.js');

/** Gateway codes are checked against the database by the service, not against a fixed list. */
const gatewayCodeFilter = Joi.string()
	.trim()
	.lowercase()
	.pattern(/^[a-z0-9_]{2,40}$/);

const listTransactionsSchema = Joi.object({
	...paginationQuery,
	type: csvList(Object.values(LedgerTxnType)),
	paymentId: id('payment'),
	refundId: id('refund'),
	settlementId: id('settlement'),
	gatewayCode: gatewayCodeFilter,
	currency,
});

/** Query of GET /core/ledger/transactions. */
const validateListTransactions = (query) => runValidation(listTransactionsSchema, query, { query: true });
module.exports = { validateListTransactions };
