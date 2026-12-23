const PaymentMethod = require('../../database/models/paymentMethod.js');
const { newId } = require('../../shared/utils/ids.js');
const { MasterCardType, PaymentMethodKind } = require('../../types/paymentMethodMasters.js');

/**
 * Default payment-method masters, inserted at boot (src/index.js), by the seed script and by tests.
 * Insert-if-missing: each default carries a hidden `defaultKey` (`kind:code:cardType`), and an
 * entry with that key - or with the same kind + code (+ cardType) - is never touched, whatever an
 * admin did to it (renamed, deactivated, given a logo). So a default an admin renamed is not
 * inserted again on the next boot. Names are data (shown to customers and staff).
 */

const { CREDIT, DEBIT } = MasterCardType;

/** [code, name, cardTypes] - Amex is issued as credit cards only. */
const CARD_NETWORKS = Object.freeze([
	['VISA', 'Visa', [CREDIT, DEBIT]],
	['MASTERCARD', 'Mastercard', [CREDIT, DEBIT]],
	['RUPAY', 'RuPay', [CREDIT, DEBIT]],
	['AMEX', 'American Express', [CREDIT]],
]);

const UPI_APPS = Object.freeze([
	['GOOGLEPAY', 'Google Pay'],
	['PHONEPE', 'PhonePe'],
	['PAYTM', 'Paytm'],
	['BHIM', 'BHIM'],
	['AMAZONPAY', 'Amazon Pay'],
	['CRED', 'CRED'],
]);

/** [code, name, popular] */
const BANKS = Object.freeze([
	['SBI', 'State Bank of India', true],
	['HDFC', 'HDFC Bank', true],
	['ICICI', 'ICICI Bank', true],
	['AXIS', 'Axis Bank', true],
	['KOTAK', 'Kotak Mahindra Bank', true],
	['PNB', 'Punjab National Bank', true],
	['BOB', 'Bank of Baroda', false],
	['CANARA', 'Canara Bank', false],
	['UNION', 'Union Bank of India', false],
	['BOI', 'Bank of India', false],
	['INDIAN', 'Indian Bank', false],
	['CBI', 'Central Bank of India', false],
	['IOB', 'Indian Overseas Bank', false],
	['UCO', 'UCO Bank', false],
	['IDBI', 'IDBI Bank', false],
	['YES', 'Yes Bank', false],
	['INDUSIND', 'IndusInd Bank', false],
	['IDFCFIRST', 'IDFC FIRST Bank', false],
	['FEDERAL', 'Federal Bank', false],
	['RBL', 'RBL Bank', false],
	['KVB', 'Karur Vysya Bank', false],
]);

const WALLETS = Object.freeze([
	['PAYTM', 'Paytm Wallet'],
	['PHONEPE', 'PhonePe Wallet'],
	['AMAZONPAY', 'Amazon Pay Balance'],
	['MOBIKWIK', 'MobiKwik'],
	['FREECHARGE', 'Freecharge'],
	['AIRTELMONEY', 'Airtel Payments Bank'],
	['JIOMONEY', 'JioMoney'],
]);

/** Every default entry: `{ kind, code, name, cardType, popular }`. */
const DEFAULT_PAYMENT_METHODS = Object.freeze(
	[
		...CARD_NETWORKS.flatMap(([code, name, cardTypes]) =>
			cardTypes.map((cardType) => ({ kind: PaymentMethodKind.CARDS, code, name, cardType, popular: false }))
		),
		...UPI_APPS.map(([code, name]) => ({ kind: PaymentMethodKind.UPI, code, name, cardType: null, popular: false })),
		...BANKS.map(([code, name, popular]) => ({ kind: PaymentMethodKind.BANKS, code, name, cardType: null, popular })),
		...WALLETS.map(([code, name]) => ({
			kind: PaymentMethodKind.WALLETS,
			code,
			name,
			cardType: null,
			popular: false,
		})),
	].map((entry) => Object.freeze(entry))
);

/** @private the hidden key that marks a seeded default: `cards:VISA:CREDIT`, `banks:HDFC:` */
function defaultKeyOf(entry) {
	return `${entry.kind}:${entry.code}:${entry.cardType ?? ''}`;
}

/** @private true for a duplicate key error (another instance inserted the same default) */
function isDuplicate(error) {
	return (
		error?.code === 11000 || (Array.isArray(error?.writeErrors) && error.writeErrors.every((e) => e.code === 11000))
	);
}

/**
 * Inserts the default masters that are missing. Idempotent; never overwrites an existing entry.
 * @returns {Promise<number>} number of entries inserted
 */
async function ensureDefaultPaymentMethods() {
	let inserted = 0;
	for (const entry of DEFAULT_PAYMENT_METHODS) {
		const now = new Date();
		try {
			// timestamps off: an existing entry must not even get a new updatedAt.
			const result = await PaymentMethod.updateOne(
				{ defaultKey: defaultKeyOf(entry) },
				{
					$setOnInsert: {
						_id: newId('paymentMethod'),
						...entry,
						active: true,
						hasLogo: false,
						logo: null,
						createdBy: null,
						updatedBy: null,
						createdAt: now,
						updatedAt: now,
					},
				},
				{ upsert: true, timestamps: false }
			).exec();
			inserted += result.upsertedCount ?? 0;
		} catch (error) {
			// The (kind, code, cardType) index: an admin created an entry with this code themselves.
			if (!isDuplicate(error)) throw error;
		}
	}
	return inserted;
}

Object.assign(module.exports, { DEFAULT_PAYMENT_METHODS, ensureDefaultPaymentMethods });
