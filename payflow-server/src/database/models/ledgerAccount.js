const { baseOptions, idField, moneyField, defineModel, Schema } = require('../modelHelpers.js');

/**
 * One account of the chart of accounts (src/types/ledgerAccounts.js). The running totals are
 * maintained with `$inc` in the same transaction as the journal entry that moves them.
 */
const ledgerAccountSchema = new Schema(
	{
		_id: idField('ledgerAccount'),
		code: { type: String, required: true }, // e.g. merchant_payable:mer_x:INR
		kind: { type: String, required: true }, // LedgerAccountKind
		name: { type: String, required: true },
		type: { type: String, required: true }, // LedgerAccountType
		normalSide: { type: String, required: true }, // LedgerDirection
		ownerType: { type: String, required: true }, // LedgerOwnerType
		ownerId: { type: String, default: null }, // merchant id / gateway code / null for platform
		currency: { type: String, required: true },
		debitTotal: moneyField({ default: 0 }),
		creditTotal: moneyField({ default: 0 }),
		balance: moneyField({ default: 0 }), // signed, on the normal side
		entryCount: { type: Number, default: 0 },
		lastPostedAt: { type: Date, default: null },
	},
	baseOptions('ledger_accounts')
);

// Accounts are addressed (and created on first use) by their code.
ledgerAccountSchema.index({ code: 1 }, { unique: true });
// "Accounts / balances of this merchant" (or gateway).
ledgerAccountSchema.index({ ownerType: 1, ownerId: 1, currency: 1 });
// Account list filtered by kind.
ledgerAccountSchema.index({ kind: 1, currency: 1 });

module.exports = defineModel('LedgerAccount', ledgerAccountSchema, 'ledger_accounts');
