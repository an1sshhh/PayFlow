const PaymentMethod = Object.freeze({
	CARD: 'card',
	UPI: 'upi',
	NETBANKING: 'netbanking',
	WALLET: 'wallet',
});

const PaymentMethods = Object.freeze(Object.values(PaymentMethod));

const CardNetwork = Object.freeze({
	VISA: 'visa',
	MASTERCARD: 'mastercard',
	RUPAY: 'rupay',
	AMEX: 'amex',
});

const CardNetworks = Object.freeze(Object.values(CardNetwork));

/** ISO-4217 codes. Amounts are always integer minor units (paise / cents / fils). */
const Currency = Object.freeze({
	INR: 'INR',
	USD: 'USD',
	AED: 'AED',
});

const Currencies = Object.freeze(Object.values(Currency));

const DEFAULT_CURRENCY = Currency.INR;

/** auto = authorize and capture in one step; manual = authorize now, capture later. */
const CaptureMode = Object.freeze({
	AUTO: 'auto',
	MANUAL: 'manual',
});

/** Which surface created the payment. */
const PaymentSource = Object.freeze({
	API: 'api', // merchant server, API key
	PANEL: 'panel', // panel user, JWT ("create test payment")
});

module.exports = {
	PaymentMethod,
	PaymentMethods,
	CardNetwork,
	CardNetworks,
	Currency,
	Currencies,
	DEFAULT_CURRENCY,
	CaptureMode,
	PaymentSource,
};
