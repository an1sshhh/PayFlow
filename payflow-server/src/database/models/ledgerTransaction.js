const { LedgerDirection } = require('../../types/ledgerAccounts.js');
const { baseOptions, SUB, idField, moneyField, defineModel, Schema } = require('../modelHelpers.js');

const lineSchema = new Schema(
	{
		accountId: { type: String, required: true },
		accountCode: { type: String, required: true },
		direction: { type: String, required: true }, // LedgerDirection
		amount: moneyField({ required: true, min: 1 }),
	},
	SUB
);

/**
 * An immutable double-entry journal entry: embedded debit / credit lines that must balance.
 * Never updated, never deleted - corrections are new ADJUSTMENT entries.
 */
const ledgerTransactionSchema = new Schema(
	{
		_id: idField('ledgerTransaction'),
		type: { type: String, required: true }, // LedgerTxnType
		idempotencyKey: { type: String, required: true }, // ledgerIdempotencyKey.*
		currency: { type: String, required: true },
		lines: { type: [lineSchema], required: true },
		totalAmount: moneyField({ required: true, min: 1 }), // = sum of debits = sum of credits
		description: { type: String, default: '' },
		merchantId: { type: String, default: null },
		gatewayCode: { type: String, default: null },
		paymentId: { type: String, default: null },
		refundId: { type: String, default: null },
		settlementId: { type: String, default: null },
		metadata: { type: Schema.Types.Mixed, default: () => ({}) },
		postedAt: { type: Date, default: () => new Date() },
	},
	baseOptions('ledger_transactions', { timestamps: { createdAt: true, updatedAt: false } })
);

/** @returns {{ debit: number, credit: number }} totals of the lines */
function sumLines(lines = []) {
	let debit = 0;
	let credit = 0;
	for (const line of lines) {
		if (line.direction === LedgerDirection.DEBIT) debit += line.amount;
		else if (line.direction === LedgerDirection.CREDIT) credit += line.amount;
	}
	return { debit, credit };
}

// Backstop of the double-entry rule: an unbalanced entry cannot be stored.
ledgerTransactionSchema.pre('validate', function validateBalanced() {
	const lines = this.lines || [];
	if (lines.length < 2) {
		this.invalidate('lines', 'a ledger transaction needs at least two lines');
		return;
	}
	if (lines.some((line) => ![LedgerDirection.DEBIT, LedgerDirection.CREDIT].includes(line.direction))) {
		this.invalidate('lines', 'every line needs direction DEBIT or CREDIT');
		return;
	}
	const { debit, credit } = sumLines(lines);
	if (debit !== credit) {
		this.invalidate('lines', `ledger transaction is unbalanced: debits ${debit} != credits ${credit}`);
	} else if (this.totalAmount !== debit) {
		this.invalidate('totalAmount', `totalAmount ${this.totalAmount} != sum of debits ${debit}`);
	}
});

// One posting per business event, ever (race backstop of the ledger's idempotency).
ledgerTransactionSchema.index({ idempotencyKey: 1 }, { unique: true });
// Account statement: entries that touch an account, newest first.
ledgerTransactionSchema.index({ 'lines.accountId': 1, postedAt: -1 });
// Journal of a merchant.
ledgerTransactionSchema.index({ merchantId: 1, postedAt: -1 });
// Postings of one payment (reconciliation's ledger check, payment detail page).
ledgerTransactionSchema.index({ paymentId: 1 });
// Journal filtered by type / time.
ledgerTransactionSchema.index({ type: 1, postedAt: -1 });
ledgerTransactionSchema.index({ postedAt: -1 });

const LedgerTransaction = defineModel('LedgerTransaction', ledgerTransactionSchema, 'ledger_transactions');

module.exports = LedgerTransaction;
module.exports.sumLines = sumLines;
