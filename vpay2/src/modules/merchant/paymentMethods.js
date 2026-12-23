const { findMerchantById, getMerchantSettings } = require('../../database/dbo/merchantDBO.js');
const { withTransaction } = require('../../database/index.js');
const MerchantSettings = require('../../database/models/merchantSettings.js');
const { lockManager, lockKey } = require('../../shared/lock/index.js');
const { recordActivity } = require('../../shared/utils/activity.js');
const { fail, ok } = require('../../shared/utils/serviceResult.js');
const { ActivityActions, ActivityResourceTypes } = require('../../types/activityActions.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { PaymentMethodKind } = require('../../types/paymentMethodMasters.js');
const paymentMethodService = require('../paymentMethod/service.js');

/**
 * A merchant's payment methods (Merchant > Bank Services; docs/CONTRACT.md 13.2), stored on
 * MerchantSettings.paymentMethods. STORED ONLY: payment creation and routing never read them, and
 * `bankCode` / `walletProvider` of a payment stay free text. The hosted checkout uses them to
 * narrow the acquirer's page (getMerchantPaymentMethods).
 */

const LOCK_WAIT_MS = 5000;
/** `banks` / `wallets` value that means every active master. */
const ALL = 'all';

/** The two lists: request / stored key, list key, master kind. */
const LISTS = Object.freeze([
	{ service: 'netbanking', list: 'banks', kind: PaymentMethodKind.BANKS },
	{ service: 'wallet', list: 'wallets', kind: PaymentMethodKind.WALLETS },
]);

/** @private 404 MERCHANT_NOT_FOUND */
function merchantNotFound(merchantId) {
	return fail(HttpStatus.NOT_FOUND, 'Merchant not found', ErrorCodes.MERCHANT_NOT_FOUND, {
		resource: 'Merchant',
		id: merchantId,
	});
}

/**
 * The public shape of stored payment methods, with the defaults (everything on, 'all') for
 * whatever is missing - a settings document saved before this field existed reads as the defaults.
 * @param {object|null|undefined} stored MerchantSettings.paymentMethods
 */
function normalizePaymentMethods(stored) {
	const enabled = (value) => value?.enabled !== false;
	const list = (value) => (Array.isArray(value) ? [...value] : ALL);
	return {
		card: { enabled: enabled(stored?.card) },
		upi: { enabled: enabled(stored?.upi) },
		netbanking: { enabled: enabled(stored?.netbanking), banks: list(stored?.netbanking?.banks) },
		wallet: { enabled: enabled(stored?.wallet), wallets: list(stored?.wallet?.wallets) },
		updatedAt: stored?.updatedAt ?? null,
	};
}

/**
 * The merchant's payment methods (defaults when none were saved). For the hosted checkout: a
 * bank / wallet is allowed by the merchant when its method is enabled and its list is 'all' or
 * contains the master code.
 * @param {string} merchantId
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<{ card: { enabled: boolean }, upi: { enabled: boolean },
 *           netbanking: { enabled: boolean, banks: 'all'|string[] },
 *           wallet: { enabled: boolean, wallets: 'all'|string[] }, updatedAt: Date|null }>}
 */
async function getMerchantPaymentMethods(merchantId, options = {}) {
	const settings = await MerchantSettings.findOne({ merchantId })
		.select('paymentMethods')
		.session(options.session ?? null)
		.lean()
		.exec();
	return normalizePaymentMethods(settings?.paymentMethods);
}

/**
 * GET /core/merchants/:merchantId/payment-methods
 * @param {string} merchantId
 */
async function getPaymentMethods(merchantId) {
	const merchant = await findMerchantById(merchantId);
	if (!merchant) return merchantNotFound(merchantId);
	return ok(await getMerchantPaymentMethods(merchantId));
}

/** @private 400 issues for list codes that are not masters of their kind */
async function unknownCodeIssues(input) {
	const issues = [];
	for (const { service, list, kind } of LISTS) {
		const codes = input[service][list];
		if (!Array.isArray(codes)) continue;
		const known = await paymentMethodService.findMastersByCode(kind, codes);
		codes.forEach((code, index) => {
			if (!known.has(code)) {
				issues.push({
					path: `${service}.${list}.${index}`,
					message: `${service}.${list}[${index}] ${code} is not a known ${kind} entry`,
				});
			}
		});
	}
	return issues;
}

/**
 * PUT /core/merchants/:merchantId/payment-methods - full replace. Every listed code must be a
 * master of its kind, active or not (unknown -> 400 VALIDATION_ERROR, issue path
 * `netbanking.banks.<i>` / `wallet.wallets.<i>`). Holds the payment-methods lock (a master code
 * cannot be renamed while it is being saved here).
 * @param {string} merchantId
 * @param {object} input validated body (validateReplaceMerchantPaymentMethods)
 * @param {import('../../shared/utils/context').RequestContext} ctx
 */
async function replacePaymentMethods(merchantId, input, ctx) {
	const merchant = await findMerchantById(merchantId);
	if (!merchant) return merchantNotFound(merchantId);
	// Settings documents are created with the merchant; an old merchant without one gets the defaults.
	await getMerchantSettings(merchantId);

	return lockManager.withLock(
		lockKey.paymentMethods(),
		async () => {
			const issues = await unknownCodeIssues(input);
			if (issues.length > 0) {
				return fail(HttpStatus.BAD_REQUEST, issues[0].message, ErrorCodes.VALIDATION_ERROR, { issues });
			}
			const paymentMethods = {
				card: { enabled: input.card.enabled },
				upi: { enabled: input.upi.enabled },
				netbanking: { enabled: input.netbanking.enabled, banks: input.netbanking.banks ?? ALL },
				wallet: { enabled: input.wallet.enabled, wallets: input.wallet.wallets ?? ALL },
				updatedAt: new Date(),
				updatedBy: ctx.actor?.id ?? null,
			};
			const after = await withTransaction(async (session) => {
				const before = await MerchantSettings.findOneAndUpdate(
					{ merchantId },
					{ $set: { paymentMethods } },
					{ returnDocument: 'before', session }
				)
					.lean()
					.exec();
				const previous = normalizePaymentMethods(before?.paymentMethods);
				const next = normalizePaymentMethods(paymentMethods);
				const strip = ({ updatedAt: _updatedAt, ...rest }) => rest;
				await recordActivity({
					ctx,
					action: ActivityActions.MERCHANT_PAYMENT_METHODS_UPDATED,
					resourceType: ActivityResourceTypes.MERCHANT_SETTINGS,
					resourceId: before?._id ?? null,
					merchantId,
					description: `Payment methods of "${merchant.name}" saved`,
					changes: { before: strip(previous), after: strip(next) },
					session,
				});
				return next;
			});
			return ok(after, 'Payment methods saved');
		},
		{ waitMs: LOCK_WAIT_MS }
	);
}

Object.assign(module.exports, {
	ALL,
	normalizePaymentMethods,
	getMerchantPaymentMethods,
	getPaymentMethods,
	replacePaymentMethods,
});
