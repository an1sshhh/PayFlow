const { PaymentMethod } = require('./paymentMethods.js');

/**
 * The payment-method masters (`/core/payment-methods/:kind`, docs/CONTRACT.md 13.20): flat lists of
 * card networks, UPI apps, net-banking banks and wallets. They describe WHAT a customer can pay
 * with; the four top-level methods (`PaymentMethod`) stay what fees, routing rules and metrics use.
 */
const PaymentMethodKind = Object.freeze({
	CARDS: 'cards',
	UPI: 'upi',
	BANKS: 'banks',
	WALLETS: 'wallets',
});

const PaymentMethodKinds = Object.freeze(Object.values(PaymentMethodKind));

/** `cardType` of a card master (cards only). */
const MasterCardType = Object.freeze({
	CREDIT: 'CREDIT',
	DEBIT: 'DEBIT',
});

const MasterCardTypes = Object.freeze(Object.values(MasterCardType));

/** Which top-level method each master kind belongs to. */
const KindMethod = Object.freeze({
	[PaymentMethodKind.CARDS]: PaymentMethod.CARD,
	[PaymentMethodKind.UPI]: PaymentMethod.UPI,
	[PaymentMethodKind.BANKS]: PaymentMethod.NETBANKING,
	[PaymentMethodKind.WALLETS]: PaymentMethod.WALLET,
});

/**
 * The kinds whose codes are referenced elsewhere (gateway services, merchant payment methods):
 * renaming one of their codes while it is referenced is refused (409 PAYMENT_METHOD_IN_USE).
 */
const ReferencedKinds = Object.freeze([PaymentMethodKind.BANKS, PaymentMethodKind.WALLETS]);

/** A master code: trimmed, upper-cased, then 1-40 characters of A-Z 0-9 _ . - */
const MASTER_CODE_PATTERN = /^[A-Z0-9_.-]{1,40}$/;

/** Logo files a master may carry (sniffed from the bytes; the client's Content-Type is ignored). */
const LogoContentType = Object.freeze({
	PNG: 'image/png',
	JPEG: 'image/jpeg',
	WEBP: 'image/webp',
});

/** Largest logo accepted, in bytes (200 KB). */
const MAX_LOGO_BYTES = 200 * 1024;

module.exports = {
	PaymentMethodKind,
	PaymentMethodKinds,
	MasterCardType,
	MasterCardTypes,
	KindMethod,
	ReferencedKinds,
	MASTER_CODE_PATTERN,
	LogoContentType,
	MAX_LOGO_BYTES,
};
