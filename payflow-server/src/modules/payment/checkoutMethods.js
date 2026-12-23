const stateMachine = require('./stateMachine.js');
const paymentDBO = require('../../database/dbo/paymentDBO.js');
const { withTransaction } = require('../../database/index.js');
const PaymentEvent = require('../../database/models/paymentEvent.js');
const { recordActivity } = require('../../shared/utils/activity.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const { ActivityActions, ActivityResourceTypes } = require('../../types/activityActions.js');
const { PaymentMethodKind } = require('../../types/paymentMethodMasters.js');
const { PaymentMethod } = require('../../types/paymentMethods.js');
const { StepStatus } = require('../../types/stepStatus.js');
const gatewayServices = require('../gateway/services.js');
const merchantPaymentMethods = require('../merchant/paymentMethods.js');

/**
 * Methods on the hosted checkout (docs/CONTRACT.md 8.8):
 *
 *  - allowedCheckoutMethods(payment, client): what the acquirer's page may offer for a payment =
 *    the merchant's payment methods x the gateway's services (enabled; selected and active bank /
 *    wallet rows) x the payment's declared method. Bank / wallet master codes carry the gateway's
 *    code for them: the services row's acquirerCode, else the client's defaultAcquirerCode(),
 *    else the master code. Read fresh (no cache).
 *  - preparePaidMethod(payment, reported, client): the method the acquirer says the customer paid
 *    with, merged into what is stored, its bank / wallet code mapped back to a master code, and
 *    the mismatch with the declared / allowed methods (if any). The payment flow stores it with
 *    the transition the same answer causes, or on its own (recordPaidMethod).
 *
 * The merchant's methods and the services are STORED ONLY for payment creation and routing (no
 * 422, no routing rejection): only the hosted checkout is narrowed, and a mismatch keeps the
 * outcome (PAID_METHOD_MISMATCH on the timeline + an activity warning).
 */

const METHOD_ORDER = Object.freeze([
	PaymentMethod.CARD,
	PaymentMethod.UPI,
	PaymentMethod.NETBANKING,
	PaymentMethod.WALLET,
]);

const MismatchReason = Object.freeze({
	// The acquirer names a method other than the payment's declared `method`.
	METHOD_DIFFERS: 'METHOD_DIFFERS',
	// The method, bank or wallet is not among those the hosted checkout allowed.
	OUTSIDE_ALLOWED: 'OUTSIDE_ALLOWED',
});

const EMPTY = Object.freeze({ methods: [], banks: [], wallets: [] });

/** @private the gateway's code of a services row (see the file comment) */
function acquirerCodeOf(row, kind, client) {
	if (row.acquirerCode) return row.acquirerCode;
	const fallback =
		typeof client?.defaultAcquirerCode === 'function' ? client.defaultAcquirerCode(kind, row.code) : null;
	return fallback || row.code;
}

/** @private true when the merchant allows the master code ('all' or listed) */
function merchantAllows(list, code) {
	return list === merchantPaymentMethods.ALL || (Array.isArray(list) && list.includes(code));
}

/**
 * What the hosted checkout may offer for a payment.
 * @param {{ merchantId: string, gatewayCode: string, method?: string|null }} payment
 * @param {object|null} client the acquirer client (for defaultAcquirerCode); null = master codes as is
 * @returns {Promise<import('./gateways/IGatewayClient').AllowedCheckoutMethods>} methods empty when
 *          nothing is left (the page is then not restricted)
 */
async function allowedCheckoutMethods(payment, client) {
	const [merchant, resolved] = await Promise.all([
		merchantPaymentMethods.getMerchantPaymentMethods(payment.merchantId),
		gatewayServices.resolveGatewayServices(payment.gatewayCode),
	]);
	if (!resolved) return { ...EMPTY };
	const { services } = resolved;
	const rows = (service, list, merchantList, kind) =>
		services[service].enabled && merchant[service].enabled
			? services[service][list]
					.filter((row) => row.selected && row.active && merchantAllows(merchantList, row.code))
					.map((row) => ({ code: row.code, name: row.name, acquirerCode: acquirerCodeOf(row, kind, client) }))
			: [];
	const banks = rows('netbanking', 'banks', merchant.netbanking.banks, PaymentMethodKind.BANKS);
	const wallets = rows('wallet', 'wallets', merchant.wallet.wallets, PaymentMethodKind.WALLETS);
	const offered = {
		[PaymentMethod.CARD]: services.card.enabled && merchant.card.enabled,
		[PaymentMethod.UPI]: services.upi.enabled && merchant.upi.enabled,
		[PaymentMethod.NETBANKING]: banks.length > 0,
		[PaymentMethod.WALLET]: wallets.length > 0,
	};
	const declared = payment.method ?? null;
	const methods = METHOD_ORDER.filter((method) => offered[method] && (!declared || declared === method));
	return {
		methods,
		banks: methods.includes(PaymentMethod.NETBANKING) ? banks : [],
		wallets: methods.includes(PaymentMethod.WALLET) ? wallets : [],
	};
}

/**
 * Records once per payment that the hosted checkout was opened without a restriction because
 * nothing would be left to show. Never throws (the page must open).
 * @param {object} payment lean payment
 * @param {import('../../shared/utils/context').RequestContext} ctx
 */
async function recordUnrestrictedCheckout(payment, ctx) {
	const description =
		'No payment method is allowed for this payment on the hosted checkout (merchant methods x acquirer services x declared method): the page was opened without a restriction';
	extraLogger(
		ctx?.requestId ?? '',
		payment,
		{ message: description, method: payment.method ?? null, gatewayCode: payment.gatewayCode },
		StepStatus.CHECKOUT_METHODS_UNRESTRICTED,
		'warn'
	);
	try {
		const exists = await PaymentEvent.exists({
			paymentId: payment._id,
			type: StepStatus.CHECKOUT_METHODS_UNRESTRICTED,
		});
		if (exists) return;
		await stateMachine.recordEvent(
			payment,
			{
				type: StepStatus.CHECKOUT_METHODS_UNRESTRICTED,
				gatewayCode: payment.gatewayCode ?? null,
				message: description,
				data: { declaredMethod: payment.method ?? null },
			},
			ctx
		);
	} catch (error) {
		extraLogger(
			ctx?.requestId ?? '',
			payment,
			{ message: 'CHECKOUT_METHODS_UNRESTRICTED could not be recorded', error: error.message },
			StepStatus.CHECKOUT_METHODS_UNRESTRICTED,
			'warn'
		);
	}
}

/** @private the master code of an acquirer bank / wallet code, through the gateway's services rows */
function masterCodeOf(acquirerCode, rows, kind, client) {
	if (!acquirerCode) return null;
	const wanted = acquirerCode.toUpperCase();
	const row = rows.find((candidate) => String(acquirerCodeOf(candidate, kind, client)).toUpperCase() === wanted);
	return row ? row.code : wanted;
}

const FIELDS = ['method', 'acquirerMethod', 'bankCode', 'walletCode', 'cardNetwork', 'cardType'];

/** @private same stored value */
function samePaidMethod(a, b) {
	if (!a || !b) return a === b;
	return FIELDS.every((field) => (a[field] ?? null) === (b[field] ?? null));
}

/**
 * The paid method to store for an acquirer answer, and why it does not match (if it does not).
 * The answer is merged into what is stored: a later answer that knows less (a status read
 * without the card's details) never blanks what an earlier one said about the same method.
 *
 * @param {object} payment lean payment as last read (method, paidMethod, merchantId, gatewayCode)
 * @param {import('./gateways/IGatewayClient').ReportedPaidMethod|null|undefined} reported
 * @param {{ defaultAcquirerCode?: Function }|null} client anything with the acquirer's
 *        defaultAcquirerCode(kind, code): the gateway client's class (GatewayFactory.clientClass)
 * @returns {Promise<{ paidMethod: object, mismatch: { reasons: string[], allowedMethods: string[] }|null }|null>}
 *          null: nothing new to store
 */
async function preparePaidMethod(payment, reported, client) {
	if (!reported || (!reported.method && !reported.acquirerMethod)) return null;
	const resolved = await gatewayServices.resolveGatewayServices(payment.gatewayCode);
	const bankRows = resolved?.services.netbanking.banks ?? [];
	const walletRows = resolved?.services.wallet.wallets ?? [];
	const incoming = {
		method: reported.method ?? null,
		acquirerMethod: reported.acquirerMethod ?? null,
		bankCode: masterCodeOf(reported.bankCode, bankRows, PaymentMethodKind.BANKS, client),
		walletCode: masterCodeOf(reported.walletCode, walletRows, PaymentMethodKind.WALLETS, client),
		cardNetwork: reported.cardNetwork ?? null,
		cardType: reported.cardType ?? null,
	};
	const stored = payment.paidMethod ?? null;
	const sameMethod = stored && stored.acquirerMethod === incoming.acquirerMethod && stored.method === incoming.method;
	const paidMethod = sameMethod
		? Object.fromEntries(FIELDS.map((field) => [field, incoming[field] ?? stored[field] ?? null]))
		: incoming;
	if (samePaidMethod(stored, paidMethod)) return null;

	const reasons = [];
	if (payment.method && paidMethod.method !== payment.method) reasons.push(MismatchReason.METHOD_DIFFERS);
	const allowed = await allowedCheckoutMethods(payment, client);
	// An empty allowed set opened the page without a restriction: nothing to be outside of.
	if (allowed.methods.length > 0) {
		const outside =
			!allowed.methods.includes(paidMethod.method) ||
			(paidMethod.method === PaymentMethod.NETBANKING &&
				paidMethod.bankCode &&
				!allowed.banks.some((row) => row.code === paidMethod.bankCode)) ||
			(paidMethod.method === PaymentMethod.WALLET &&
				paidMethod.walletCode &&
				!allowed.wallets.some((row) => row.code === paidMethod.walletCode));
		if (outside) reasons.push(MismatchReason.OUTSIDE_ALLOWED);
	}
	return { paidMethod, mismatch: reasons.length > 0 ? { reasons, allowedMethods: allowed.methods } : null };
}

/**
 * Writes the timeline entry and the activity warning of a paid-method mismatch, once per payment
 * and set of reasons. Joins the caller's transaction (throws with it).
 * @param {object} payment lean payment (the version being written)
 * @param {{ paidMethod: object, mismatch: object|null }} prepared
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @param {import('mongoose').ClientSession} session
 */
async function writeMismatch(payment, prepared, ctx, session) {
	const { mismatch, paidMethod } = prepared;
	if (!mismatch) return;
	const exists = await PaymentEvent.exists({
		paymentId: payment._id,
		type: StepStatus.PAID_METHOD_MISMATCH,
		'data.reasons': mismatch.reasons,
		'data.paidMethod.method': paidMethod.method,
	}).session(session);
	if (exists) return;
	const paid = [paidMethod.method ?? paidMethod.acquirerMethod, paidMethod.bankCode ?? paidMethod.walletCode]
		.filter(Boolean)
		.join(' ');
	const description = `Paid with ${paid} on ${payment.gatewayCode}; declared ${payment.method ?? 'none'} (${mismatch.reasons.join(', ')}): the outcome is kept`;
	const data = {
		declaredMethod: payment.method ?? null,
		paidMethod,
		reasons: mismatch.reasons,
		allowedMethods: mismatch.allowedMethods,
	};
	await stateMachine.recordEvent(
		payment,
		{ type: StepStatus.PAID_METHOD_MISMATCH, gatewayCode: payment.gatewayCode ?? null, message: description, data },
		ctx,
		{ session }
	);
	await recordActivity({
		ctx,
		session,
		action: ActivityActions.PAYMENT_PAID_METHOD_MISMATCH,
		resourceType: ActivityResourceTypes.PAYMENT,
		resourceId: payment._id,
		merchantId: payment.merchantId,
		description: `Payment ${payment._id}: ${description}`,
		metadata: { gatewayCode: payment.gatewayCode, ...data },
	});
	extraLogger(ctx?.requestId, payment, { message: description, ...data }, StepStatus.PAID_METHOD_MISMATCH, 'warn');
}

/**
 * Stores a prepared paid method on its own (an answer that changes no status), with its mismatch
 * entries, in one transaction. The caller holds the payment lock. Never throws.
 * @param {object} payment lean payment
 * @param {{ paidMethod: object, mismatch: object|null }|null} prepared from preparePaidMethod
 * @param {import('../../shared/utils/context').RequestContext} ctx
 */
async function recordPaidMethod(payment, prepared, ctx) {
	if (!prepared) return;
	try {
		await withTransaction(async (session) => {
			await paymentDBO.setPaidMethod(payment._id, prepared.paidMethod, { session });
			await writeMismatch(payment, prepared, ctx, session);
		});
	} catch (error) {
		// Bookkeeping only: the answer it came with is applied regardless; a later answer brings it again.
		extraLogger(
			ctx?.requestId,
			payment,
			{ message: 'paid method could not be stored', error: error.message },
			StepStatus.PAID_METHOD_MISMATCH,
			'warn'
		);
	}
}

Object.assign(module.exports, {
	MismatchReason,
	allowedCheckoutMethods,
	recordUnrestrictedCheckout,
	preparePaidMethod,
	writeMismatch,
	recordPaidMethod,
});
