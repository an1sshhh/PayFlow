/**
 * Chart of accounts. One account per owner per currency, created on first use.
 *
 *   kind                 code                                   type       normal side
 *   MERCHANT_PAYABLE     merchant_payable:<merchantId>:<CUR>    LIABILITY  CREDIT   what PayFlow owes the merchant
 *   GATEWAY_RECEIVABLE   gateway_receivable:<gatewayCode>:<CUR> ASSET      DEBIT    captured, not yet settled to PayFlow
 *   PLATFORM_REVENUE     platform_revenue:<CUR>                 REVENUE    CREDIT   platform fees earned
 *   PLATFORM_BANK        platform_bank:<CUR>                    ASSET      DEBIT    cash received from gateway settlements
 *   PLATFORM_EXPENSE     platform_expense:<CUR>                 EXPENSE    DEBIT    gateway fees the platform absorbed
 *                                                                                  (kept by the gateway on late charges
 *                                                                                  PayFlow reversed)
 */
const LedgerAccountKind = Object.freeze({
	MERCHANT_PAYABLE: 'MERCHANT_PAYABLE',
	GATEWAY_RECEIVABLE: 'GATEWAY_RECEIVABLE',
	PLATFORM_REVENUE: 'PLATFORM_REVENUE',
	PLATFORM_BANK: 'PLATFORM_BANK',
	PLATFORM_EXPENSE: 'PLATFORM_EXPENSE',
});

const LedgerAccountType = Object.freeze({
	ASSET: 'ASSET',
	LIABILITY: 'LIABILITY',
	REVENUE: 'REVENUE',
	EXPENSE: 'EXPENSE',
	EQUITY: 'EQUITY',
});

const LedgerDirection = Object.freeze({
	DEBIT: 'DEBIT',
	CREDIT: 'CREDIT',
});

const LedgerOwnerType = Object.freeze({
	PLATFORM: 'PLATFORM',
	MERCHANT: 'MERCHANT',
	GATEWAY: 'GATEWAY',
});

/** LedgerTransaction.type */
const LedgerTxnType = Object.freeze({
	PAYMENT_CAPTURE: 'PAYMENT_CAPTURE',
	PAYMENT_FEE: 'PAYMENT_FEE',
	REFUND: 'REFUND',
	GATEWAY_SETTLEMENT: 'GATEWAY_SETTLEMENT',
	ADJUSTMENT: 'ADJUSTMENT',
});

/** Static definition of every account kind: type, normal side and owner type. */
const LedgerAccountDefinitions = Object.freeze({
	[LedgerAccountKind.MERCHANT_PAYABLE]: Object.freeze({
		type: LedgerAccountType.LIABILITY,
		normalSide: LedgerDirection.CREDIT,
		ownerType: LedgerOwnerType.MERCHANT,
	}),
	[LedgerAccountKind.GATEWAY_RECEIVABLE]: Object.freeze({
		type: LedgerAccountType.ASSET,
		normalSide: LedgerDirection.DEBIT,
		ownerType: LedgerOwnerType.GATEWAY,
	}),
	[LedgerAccountKind.PLATFORM_REVENUE]: Object.freeze({
		type: LedgerAccountType.REVENUE,
		normalSide: LedgerDirection.CREDIT,
		ownerType: LedgerOwnerType.PLATFORM,
	}),
	[LedgerAccountKind.PLATFORM_BANK]: Object.freeze({
		type: LedgerAccountType.ASSET,
		normalSide: LedgerDirection.DEBIT,
		ownerType: LedgerOwnerType.PLATFORM,
	}),
	[LedgerAccountKind.PLATFORM_EXPENSE]: Object.freeze({
		type: LedgerAccountType.EXPENSE,
		normalSide: LedgerDirection.DEBIT,
		ownerType: LedgerOwnerType.PLATFORM,
	}),
});

/** Builders of the unique LedgerAccount.code. */
const ledgerAccountCode = Object.freeze({
	merchantPayable: (merchantId, currency) => `merchant_payable:${merchantId}:${currency}`,
	gatewayReceivable: (gatewayCode, currency) => `gateway_receivable:${gatewayCode}:${currency}`,
	platformRevenue: (currency) => `platform_revenue:${currency}`,
	platformBank: (currency) => `platform_bank:${currency}`,
	platformExpense: (currency) => `platform_expense:${currency}`,
});

/** Builders of LedgerTransaction.idempotencyKey: one posting per business event, ever. */
const ledgerIdempotencyKey = Object.freeze({
	capture: (paymentId) => `payment_capture:${paymentId}`,
	fee: (paymentId) => `payment_fee:${paymentId}`,
	refund: (refundId) => `refund:${refundId}`,
	settlement: (settlementId) => `gateway_settlement:${settlementId}`,
});

module.exports = {
	LedgerAccountKind,
	LedgerAccountType,
	LedgerDirection,
	LedgerOwnerType,
	LedgerTxnType,
	LedgerAccountDefinitions,
	ledgerAccountCode,
	ledgerIdempotencyKey,
};
