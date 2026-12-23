const { PaymentMethodKind } = require('../../../../types/paymentMethodMasters.js');
const { PaymentMethod } = require('../../../../types/paymentMethods.js');

/**
 * Payment methods in Razorpay's vocabulary (docs/CONTRACT.md 8.8, docs/ACQUIRERS.md 9): the
 * Checkout options that restrict the page to the allowed methods, Razorpay's codes of the seeded
 * bank / wallet masters, and the method a Razorpay payment entity was paid with. Pure functions.
 *
 * Razorpay Checkout facts used here (Razorpay's "Configure Payment Methods" documentation:
 * understand-configuration, sample-code, supported-methods; checked 2026-12-18):
 *  - options.config.display = { blocks: { <code>: { name, instruments: [...] } },
 *    sequence: ['block.<code>'], preferences: { show_default_blocks: false } } shows ONLY the
 *    listed blocks; every block must appear in `sequence`
 *  - instruments: { method: 'card' }, { method: 'upi' }, { method: 'netbanking', banks: ['UTIB'] },
 *    { method: 'wallet', wallets: ['olamoney'] }
 *  - netbanking bank codes are Razorpay's (IFSC-like: SBIN, ICIC, UTIB, PUNB_R ...), wallet codes
 *    are lower case (phonepe, mobikwik, airtelmoney, amazonpay, jiomoney ...)
 */

/** Razorpay's netbanking codes of the seeded bank masters (supported-methods, "Supported Banks"). */
const RAZORPAY_BANK_CODES = Object.freeze({
	SBI: 'SBIN',
	HDFC: 'HDFC',
	ICICI: 'ICIC',
	AXIS: 'UTIB',
	KOTAK: 'KKBK',
	PNB: 'PUNB_R',
	BOB: 'BARB_R',
	CANARA: 'CNRB',
	UNION: 'UBIN',
	BOI: 'BKID',
	INDIAN: 'IDIB',
	CBI: 'CBIN',
	IOB: 'IOBA',
	UCO: 'UCBA',
	IDBI: 'IBKL',
	YES: 'YESB',
	INDUSIND: 'INDB',
	IDFCFIRST: 'IDFB',
	FEDERAL: 'FDRL',
	RBL: 'RATN',
	KVB: 'KVBL',
});

/**
 * Razorpay's wallet codes of the seeded wallet masters. PAYTM and FREECHARGE are not in Razorpay's
 * current wallet list (they are offered there as UPI apps): their lower-cased code is passed and
 * Razorpay shows nothing for it unless the account has the wallet.
 */
const RAZORPAY_WALLET_CODES = Object.freeze({
	PAYTM: 'paytm',
	PHONEPE: 'phonepe',
	AMAZONPAY: 'amazonpay',
	MOBIKWIK: 'mobikwik',
	FREECHARGE: 'freecharge',
	AIRTELMONEY: 'airtelmoney',
	JIOMONEY: 'jiomoney',
});

/** Razorpay method -> PaymentMethod (anything else - emi, cardless_emi, paylater ... - has none). */
const METHODS = Object.freeze({
	card: PaymentMethod.CARD,
	upi: PaymentMethod.UPI,
	netbanking: PaymentMethod.NETBANKING,
	wallet: PaymentMethod.WALLET,
});

/** Razorpay card.network -> upper-case network code (the card masters' codes where they exist). */
const CARD_NETWORKS = Object.freeze({
	visa: 'VISA',
	mastercard: 'MASTERCARD',
	rupay: 'RUPAY',
	'american express': 'AMEX',
	amex: 'AMEX',
	'diners club': 'DINERS',
	maestro: 'MAESTRO',
	jcb: 'JCB',
	'bajaj finserv': 'BAJAJ',
	'union pay': 'UNIONPAY',
});

const CARD_TYPES = Object.freeze({ credit: 'CREDIT', debit: 'DEBIT', prepaid: 'PREPAID' });

/** The checkout block PayFlow puts the allowed instruments in. */
const BLOCK_CODE = 'payflow';

const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);

/**
 * Razorpay's code of a bank / wallet master that has no acquirerCode on the gateway's services.
 * @param {'banks'|'wallets'} kind
 * @param {string} code master code
 * @returns {string|null}
 */
function defaultAcquirerCode(kind, code) {
	const key = String(code ?? '').toUpperCase();
	if (kind === PaymentMethodKind.BANKS) return RAZORPAY_BANK_CODES[key] ?? null;
	if (kind === PaymentMethodKind.WALLETS) return RAZORPAY_WALLET_CODES[key] ?? null;
	return null;
}

/**
 * Razorpay Checkout options that show only the allowed methods: one block with an instrument per
 * allowed method, and no default blocks.
 * @param {import('../IGatewayClient').AllowedCheckoutMethods} allowed
 * @returns {{ config: object }|null} null when nothing is allowed (the page is not restricted)
 */
function checkoutMethodConfig(allowed) {
	const instruments = [];
	for (const method of allowed?.methods ?? []) {
		if (method === PaymentMethod.CARD) instruments.push({ method: 'card' });
		else if (method === PaymentMethod.UPI) instruments.push({ method: 'upi' });
		else if (method === PaymentMethod.NETBANKING) {
			const banks = [...new Set((allowed.banks ?? []).map((row) => String(row.acquirerCode).toUpperCase()))];
			if (banks.length > 0) instruments.push({ method: 'netbanking', banks });
		} else if (method === PaymentMethod.WALLET) {
			const wallets = [...new Set((allowed.wallets ?? []).map((row) => String(row.acquirerCode).toLowerCase()))];
			if (wallets.length > 0) instruments.push({ method: 'wallet', wallets });
		}
	}
	if (instruments.length === 0) return null;
	return {
		config: {
			display: {
				blocks: { [BLOCK_CODE]: { name: 'Pay with', instruments } },
				sequence: [`block.${BLOCK_CODE}`],
				preferences: { show_default_blocks: false },
			},
		},
	};
}

/**
 * The method a Razorpay payment entity was paid with (`method`, `bank`, `wallet`, and `card` when
 * the entity carries it: GET /payments/:id?expand[]=card, webhook payloads).
 * @param {object|null} entity Razorpay payment entity
 * @returns {import('../IGatewayClient').ReportedPaidMethod|null} null when the entity names no method
 */
function paidMethodFromPayment(entity) {
	const acquirerMethod = text(entity?.method)?.toLowerCase() ?? null;
	if (!acquirerMethod) return null;
	const card = entity.card && typeof entity.card === 'object' ? entity.card : null;
	const network = text(card?.network)?.toLowerCase() ?? null;
	const cardType = text(card?.type)?.toLowerCase() ?? null;
	return {
		method: METHODS[acquirerMethod] ?? null,
		acquirerMethod,
		bankCode: text(entity.bank)?.toUpperCase() ?? null,
		walletCode: text(entity.wallet)?.toUpperCase() ?? null,
		cardNetwork:
			network && network !== 'unknown'
				? (CARD_NETWORKS[network] ?? network.toUpperCase().replace(/[^A-Z0-9]+/g, '_'))
				: null,
		cardType: cardType ? (CARD_TYPES[cardType] ?? null) : null,
	};
}

module.exports = {
	RAZORPAY_BANK_CODES,
	RAZORPAY_WALLET_CODES,
	defaultAcquirerCode,
	checkoutMethodConfig,
	paidMethodFromPayment,
};
