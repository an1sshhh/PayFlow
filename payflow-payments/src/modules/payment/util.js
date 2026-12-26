const crypto = require('crypto');

const mongoose = require('mongoose');
const NodeCache = require('node-cache');

const { AcquirerFactory } = require('./acquirers/AcquirerFactory');
const { daily_limit_amount, failed_transaction, number_of_orders } = require('./rules_utils');
const { viewTypes } = require('./types.js');
const geoip = require('../../../geoip/lib/geoip.js'); // Use the local geoip module
const config = require('../../config.js');
const encrypt_password = require('../../config.js').encrypt_password;
const Acquirer = require('../../database/models/acquirer.js');
const AcquirerDowntime = require('../../database/models/acquirerDowntime.js');
const Merchant = require('../../database/models/merchant.js');
const merchant = require('../../database/models/merchant.js');
const MrtCardTokenDetails = require('../../database/models/mrt_card_token_details.js');
const MstCardTokenDetails = require('../../database/models/mst_card_token_details.js');
const Order = require('../../database/models/order.js'); // Assuming this is 'order_model'
const OrderJourney = require('../../database/models/orderJourney.js');
const PaymentLedger = require('../../database/models/paymentLedger.js');
const restrictbinrange = require('../../database/models/restrictBinRange.js');
const restrictemail = require('../../database/models/restrictEmail.js');
const restrictipaddress = require('../../database/models/restrictiPaddress.js');
const restrictmobilenumber = require('../../database/models/restrictMobileNumber.js');
const restrictusercountry = require('../../database/models/restrictUserCountry.js');
const riskSetting = require('../../database/models/ruleSetting.js');
const SelfLedgerSchema = require('../../database/models/selfLedger.js');
const SiteConfigSchema = require('../../database/models/siteConfig.js');
const StatusCode = require('../../database/models/statusCode.js');
const xlsCardDetails = require('../../database/models/xlsCardDetails.js');
const { axios } = require('../../shared/axios/axiosLogger.js');
const emailService = require('../../shared/EmailService.js');
const { logType } = require('../../shared/loggers/types.js');
const { checkBinRangeRestriction } = require('../../shared/utils/binRangeEvaluator.js');
const { isValidMongoId } = require('../../shared/utils/common.js');
const { decryptCard, isCardRestricted } = require('../../shared/utils/encrypt.js');
const { buildGA4OrderContext } = require('../../shared/utils/ga4OrderContext.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const extraLoggerTypes = require('../../types/enums/extraLogger.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { StepStatus } = require('../../types/stepStatus.js');

// Cache for risk data to avoid repeated database queries
const riskDataCache = new NodeCache({ stdTTL: 300 }); // 5 minutes cache

/**
 * Helper to pick enabled payment methods.
 */
function extractMethods(services) {
	const methodMap = {
		creditcards: 'card',
		debitcards: 'card',
		banks: 'netbanking',
		wallets: 'wallet',
		upis: 'upi',
	};

	if (!services || typeof services !== 'object') {
		return [];
	}

	return Object.entries(services)
		.filter(([key, value]) => {
			// Ensure the service entry is valid, selected, and has a corresponding method in our map
			return value?.selected && methodMap[key];
		})
		.map(([key]) => methodMap[key]);
}

// rule_engine integration

/**
 * Fetches DB data for the given rule type.
 */
async function getValue({ type, value, order, schema, merchantInfo }) {
	const fnMap = {
		failedTransactions: failed_transaction,
		total_amount: daily_limit_amount,
		noOfOrders: number_of_orders,
	};
	const fn = fnMap[type];
	return fn ? await fn({ value, order, schema, merchantInfo }) : null;
}

/**
 * Safe array intersection.
 */
function arrayIntersection(a, b) {
	if (!Array.isArray(a) || !Array.isArray(b)) return [];
	return a.filter((v) => b.includes(v));
}

/**
 * All supported comparison operators.
 */
const operatorFuncs = {
	'=': (l, r) => l == r,
	'!=': (l, r) => l != r,
	'>': (l, r) => l > r,
	'<': (l, r) => l < r,
	'>=': (l, r) => l >= r,
	'<=': (l, r) => l <= r,
	contains: (l, r) => {
		if (l == null) return false;
		const esc = String(r).replace(/[-\\^$*+?.()|[\]{}]/g, '\\$&');
		return new RegExp(esc, 'i').test(String(l));
	},
	like: (l, r) => operatorFuncs.contains(l, r),
	in: (l, r) => {
		if (typeof l === 'string') return Array.isArray(r) && r.includes(l);
		if (Array.isArray(l)) return Array.isArray(r) && arrayIntersection(l, r).length > 0;
		return false;
	},
	'not in': (l, r) => !operatorFuncs.in(l, r),
};

/**
 * Recursively evaluates one schema’s rules against the order.
 */
async function ruleCheck({ order, schema, merchantInfo }) {
	const { condition, rules } = schema.query;
	const results = [];
	let pendingInfo = null;

	for (const rule of rules) {
		if (rule.field === 'additional_info_key') {
			pendingInfo = extractPendingInfo(order, rule);
			continue;
		}

		if (rule.rules) {
			results.push(await evaluateSubRules(rule, order, merchantInfo));
			continue;
		}

		results.push(await evaluateRule(rule, order, merchantInfo, schema, pendingInfo));
	}

	return applyCondition(condition, results);
}

function extractPendingInfo(order, rule) {
	const ai = order.additional_info?.[rule.value];
	return ai != null ? ai : 'N/A';
}

async function evaluateSubRules(rule, order, merchantInfo) {
	// recurse into nested rules
	return ruleCheck({
		order,
		schema: { query: { condition: rule.condition, rules: rule.rules } },
		merchantInfo,
	});
}

async function evaluateRule(rule, order, merchantInfo, schema, pendingInfo) {
	// left value: either the pendingInfo or the direct field
	const leftValue = rule.field === 'additional_info_value' ? pendingInfo : order[rule.field];

	// maybe fetch from DB
	const valueObj = (await getValue({ ...rule, order, schema, merchantInfo })) || {};
	const actualValue = valueObj.value != null ? valueObj.value : leftValue;

	// apply operator
	const testFn = operatorFuncs[rule.operator] || (() => false);
	let passed = testFn(actualValue, rule.value);

	// handle false_pass inversion
	if (valueObj.false_pass) passed = !passed;

	// handle skip logic
	if (passed && valueObj.skip && !valueObj.false_pass && valueObj.acquirer === schema.acquirer) {
		passed = false;
	}

	return passed;
}

function applyCondition(condition, results) {
	return condition === 'and' ? results.every(Boolean) : results.some(Boolean);
}

/**
 * Main entry point: evaluates all schemas and picks the highest-priority match.
 */
async function rule_engine({ order, merchantInfo }) {
	// Normalize some order fields
	order.currency_code = order.curr_code;
	order.supplier_code = order.desc;
	if (order.payment_method_details?.card_details) {
		order.payment_type = order.payment_method_details.card_details.card_type;
	}

	// Active acquirers sorted by priority
	const activeAcquirers = merchantInfo.acquirers
		.filter((a) => a.status)
		.sort((a, b) => parseFloat(a.proprity) - parseFloat(b.proprity));

	// No schemas → return top priority immediately
	if (!merchantInfo.rules?.length) {
		return activeAcquirers[0] ? { ...activeAcquirers[0], rule_matched: false } : null;
	}

	// Evaluate each schema in parallel
	const matches = [];
	await Promise.all(
		merchantInfo.rules.map(async (schema) => {
			if (!schema.status) return;
			if (await ruleCheck({ order, schema, merchantInfo })) {
				matches.push(schema.acquirer);
			}
		})
	);

	// Pick among matched, else fallback.
	// `rule_matched: true` means a rule explicitly selected this acquirer — callers
	// must respect it strictly (no priority fallback). `rule_matched: false` means
	// the winner is just the top-priority fallback — callers may fall through to
	// the priority loop when it is down or fails.
	const hits = activeAcquirers.filter((a) => matches.includes(a.name));
	const winner = hits.length ? hits[0] : activeAcquirers[0] || null;

	return winner ? { ...winner, rule_matched: hits.length > 0 } : null;
}

/**
 * Expose comparison helper for external use.
 */
function condition_check(l, op, r) {
	return operatorFuncs[op] ? operatorFuncs[op](l, r) : false;
}

async function tryAcquirer(reqId, acquirer, acquirers_info, order, merchantInfo, orderId, req, options = {}) {
	const { notifyEnabled = false, queryParameters, devicetype } = options;

	const initial_status = order.status;

	// Validate acquirer info
	if (!acquirers_info?.type || !acquirers_info?.code) {
		console.error(`Acquirer details for ${acquirer.name || acquirers_info._id} not found or invalid type/code.`);
		return {
			success: false,
			message: 'Acquirer not found',
			shouldContinue: true,
			stepStatus: StepStatus.ACQ_NOT_FOUND,
		};
	}

	if (!acquirer.credential) {
		console.error(
			`Credentials not found for acquirer ${acquirers_info.name} (${acquirer.name || acquirers_info._id}). Skipping.`
		);
		return {
			success: false,
			message: 'Acquirer credentials missing',
			shouldContinue: true,
			stepStatus: StepStatus.ACQ_CRED_MISSING,
		};
	}

	// Parse and validate acquirer type
	const [acq, mode] = (acquirers_info?.type ?? '').split('.');

	if (!acq || !mode) {
		console.error(`Invalid acquirer type format for ${acquirers_info.name}: ${acquirers_info.type}. Skipping.`);
		return {
			success: false,
			message: 'Invalid acquirer type format',
			shouldContinue: true,
			stepStatus: StepStatus.ACQ_TYPE_INVALID,
		};
	}

	const formattedMode = mode.toUpperCase();

	if (!['SEAMLESS', 'NONSEAMLESS'].includes(formattedMode)) {
		console.error(`Invalid mode for acquirer ${acquirers_info.name}: ${formattedMode}. Skipping.`);
		return {
			success: false,
			message: 'Invalid acquirer mode',
			shouldContinue: true,
			stepStatus: StepStatus.ACQ_MODE_INVALID,
		};
	}

	if (formattedMode === 'SEAMLESS' && merchantInfo.template !== 'TezJet' && merchantInfo.template !== 'ENBD_Template') {
		// TODO:- update order model with status INPROGRESS

		order = await Order.findByIdAndUpdate(
			orderId,
			{
				status: 'INPROGRESS', // need to set INPROGRESS after development
				acquirer_info: acquirer.credential,
				acquirer_type: acquirers_info.type,
				acquirer_id: acquirers_info._id,
			},
			{ new: true, lean: true }
		);

		//if acquireer is juspay then return different redirection
		if (acq.toUpperCase() === 'JUSPAY') {
			const retryValue = queryParameters?.retry || false;
			const qr_code = queryParameters?.qr_code || false;
			//for acquirer juspay need to call create order function to get all the method details
			const acquirerClient = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);
			const acquirerResponse = await acquirerClient.createOrder(reqId, order, merchantInfo, acquirer.credential);
			let integration_qr_result = null;

			if (qr_code) {
				integration_qr_result = await acquirerClient.generateQRCode(order, merchantInfo, acquirer.credential);
			}

			if (integration_qr_result?.status) {
				// Extra Logger
				await extraLogger(
					reqId,
					order,
					{ qr_code, retryValue, integration_qr_result },
					extraLoggerTypes.JUSPAY_SL_EXTRA_STEP_QR_CODE
				);
				return {
					status: true,
					qr_src: integration_qr_result.form.src,
				};
			}

			if (acquirerResponse?.success) {
				// Extra Logger
				await extraLogger(
					reqId,
					order,
					{ acquirerResponse, qr_code, retryValue, integration_qr_result, viewName: 'indigo_hostedpage' },
					extraLoggerTypes.JUSPAY_SL_EXTRA_STEP
				);
				return {
					success: true,
					response: {
						success: true,
						statusCode: HttpStatus.OK,
						// Pass render_type and render_data directly from acquirerResponse
						render_type: viewTypes.RENDER,
						render_data: {
							view_name: 'indigo_hostedpage',
							order: {
								_id: order._id instanceof mongoose.Types.ObjectId ? order._id.toString() : String(order._id),
								amount: order.amount,
								currency: order.currency,
								merchant_order_token: order.merchant_order_token,
								email: order.email,
								phone: order.phone,
							},
							additional_info: order.additional_info,
							merchant: {
								_id:
									merchantInfo._id instanceof mongoose.Types.ObjectId
										? merchantInfo._id.toString()
										: String(merchantInfo._id),
								name: merchantInfo.name,
							},
							acquirer: {
								_id:
									acquirers_info._id instanceof mongoose.Types.ObjectId
										? acquirers_info._id.toString()
										: String(acquirers_info._id),
								type: acquirers_info.type,
								name: acquirers_info.name,
							},
							upi_data: acquirerResponse.render_data.UPIMethods,
							acquire_resp: acquirerResponse,
							savedcardlist: acquirerResponse.render_data?.cardslist ?? [],
							NBPaymentMethods: acquirerResponse.render_data?.NBPaymentMethods ?? [],
							WALLETPaymentMethods: acquirerResponse.render_data?.WALLETMethods ?? [],
							CARDPaymentMethods: acquirerResponse.render_data?.CARDMethods ?? [],
							UPIPaymentMethods: acquirerResponse.render_data?.UPIPaymentMethods ?? [],

							acquirer_detail: acquirer.credential,
							block_country: [],
							customerId: acquirerResponse.render_data.customerId || '',
							retryvalue: retryValue,
							device_type: (devicetype ? devicetype.toUpperCase() : '') === 'DESKTOP',
							dec_key: encrypt_password,
							date_created: new Date(),
							adodbeurl:
								process.env.ADOBE_URL ||
								'https://assets.adobedtm.com/0e123c966ba7/27d4a2d39805/launch-6748e6443f49-development.min.js',
						},
					},
					message: `Order created with ${acquirers_info.name}`, // Optional: for logging or display
					order: { ...order, initial_status: initial_status },
				};
			} else {
				// Extra Logger
				await extraLogger(
					reqId,
					order,
					{ acquirerResponse, qr_code, retryValue, integration_qr_result },
					extraLoggerTypes.JUSPAY_SL_EXTRA_FAILED,
					logType.error
				);
				console.error(
					`Failed to create order with ${acquirers_info.name}: ${acquirerResponse ? acquirerResponse.message : 'No response'
					}`
				);
				return {
					success: false,
					message: `Failed to create order with ${acquirers_info.name}: ${acquirerResponse ? acquirerResponse.message : 'No response'
						}`,
					stepStatus: StepStatus.CAPTURE_FAILED,
				};
			}
		}

		// A merchant that sends card_token_details but does not have
		// card_tokenization enabled silently falls through to the full card-entry
		// page instead of the CVV page. Say so rather than leaving it to guesswork.
		if (order.additional_info?.card_token_details && !merchantInfo.card_tokenization) {
			await extraLogger(
				reqId,
				order,
				{
					mid: merchantInfo.mid,
					reason: 'merchant.card_tokenization is not enabled, rendering the full card-entry page',
				},
				'CARD_TOKEN_PAGE_SKIPPED',
				logType.info
			);
		}

		if (merchantInfo.card_tokenization && order.additional_info?.card_token_details) {
			let validate_card_token = await validate_token(
				order.additional_info.card_token_details,
				merchantInfo.mid,
				order.additional_info.cust_id
			);
			if (!validate_card_token.status) {
				// Extra Logger
				await extraLogger(reqId, order, { validate_card_token }, extraLoggerTypes.CARD_TOKEN_ERROR, logType.error);
				return {
					status: false,
					message: validate_card_token.message,
				};
			}

			// Extra Logger
			await extraLogger(
				reqId,
				order,
				{
					isCardTokenHTMLPresent: merchantInfo.card_token_payment_html
						? 'HTML Present for card tokenization'
						: 'No HTML Present for card tokenization',
				},
				'CARD_TOKEN_HTML_CHECK'
			);

			delete merchantInfo.client_private_rsa;
			delete merchantInfo.client_public_rsa;

			if (merchantInfo.card_token_payment_html) {
				let mask_card_details = validate_card_token.mst_card_details.mask_card_details;

				let html = merchantInfo.card_token_payment_html
					.replace('{{mask_card_number}}', mask_card_details.split('|')[1])
					.replace('{{expiry}}', mask_card_details.split('|')[2])
					.replace('{{mask_name}}', mask_card_details.split('|')[0])
					.replace(
						'{{order}}',
						JSON.stringify({
							_id: order._id instanceof mongoose.Types.ObjectId ? order._id.toString() : String(order._id),
							amount: order.amount / 100, // Convert to actual currency amount
							currency: order.curr_code,
							merchant_order_token: order.merchant_order_token,
							email: order.email,
							phone: order.phone,
						})
					)
					.replace(
						'{{merchant}}',
						JSON.stringify({
							_id:
								merchantInfo._id instanceof mongoose.Types.ObjectId
									? merchantInfo._id.toString()
									: String(merchantInfo._id),
							name: merchantInfo.name,
							mid: merchantInfo.mid,
						})
					)
					.replace(
						'{{acquirer}}',
						JSON.stringify({
							_id:
								acquirers_info._id instanceof mongoose.Types.ObjectId
									? acquirers_info._id.toString()
									: String(acquirers_info._id),
							type: acquirers_info.type,
							name: acquirers_info.name,
						})
					);

				return {
					success: true,
					response: {
						success: true,
						statusCode: HttpStatus.OK,
						// Pass render_type and render_data directly from acquirerResponse
						render_type: viewTypes.RENDER,
						render_data: {
							view_name: 'hostpage_card_token_dynamic',
							resp: {},
							order: {
								_id: order._id instanceof mongoose.Types.ObjectId ? order._id.toString() : String(order._id),
								amount: order.amount / 100, // Convert to actual currency amount
								currency: order.curr_code,
								merchant_order_token: order.merchant_order_token,
								email: order.email,
								phone: order.phone,
							},
							mask_name: validate_card_token.mst_card_details.mask_card_details.split('|')[0],
							mask_card_number: validate_card_token.mst_card_details.mask_card_details.split('|')[1],
							expiry: validate_card_token.mst_card_details.mask_card_details.split('|')[2],
							retryvalue: 0,
							merchant: {
								_id:
									merchantInfo._id instanceof mongoose.Types.ObjectId
										? merchantInfo._id.toString()
										: String(merchantInfo._id),
								name: merchantInfo.name,
								mid: merchantInfo.mid,
							},
							acquirer: {
								_id:
									acquirers_info._id instanceof mongoose.Types.ObjectId
										? acquirers_info._id.toString()
										: String(acquirers_info._id),
								type: acquirers_info.type,
								name: acquirers_info.name,
							},
							payment_html: html,
						},
						message: `Order created with ${acquirers_info.name}`, // Optional: for logging or display
						order: { ...order, initial_status: initial_status },
						stepStatus: StepStatus.CAPTURE_CREATED,
					},
				};
			} else {
				delete merchantInfo.card_token_payment_html;
				merchantInfo.set
					? merchantInfo.set('card_token_payment_html', undefined, { strict: false })
					: delete merchantInfo.card_token_payment_html;

				return {
					success: true,
					response: {
						success: true,
						statusCode: HttpStatus.OK,
						// Pass render_type and render_data directly from acquirerResponse
						render_type: viewTypes.RENDER,
						render_data: {
							view_name: 'hostpage_card_token',
							resp: {},
							mask_name: validate_card_token.mst_card_details.mask_card_details.split('|')[0],
							mask_card_number: validate_card_token.mst_card_details.mask_card_details.split('|')[1],
							expiry: validate_card_token.mst_card_details.mask_card_details.split('|')[2],
							// N-Genius charges a stored card token with recaptureCsc:false, so no CVV is
							// collected for that flow. Only ngeniusstandard.seamless can use the token —
							// every other acquirer still charges the raw PAN and needs the CVV. When the
							// merchant has a max_token_limit (> 0) and the amount is above it, the token isn't
							// used, so the CVV must be collected. A limit of 0 means no limit.
							// The token is only charged for a merchant on scenario_1 or scenario_2; with both
							// off the saved card is charged with the CVV like any other card (the N-Genius
							// client applies the same rule, so a submit without CVV can't use the token).
							skip_cvv: Boolean(
								(merchantInfo.scenario_1 || merchantInfo.scenario_2) &&
									validate_card_token.card_token_details?.card_token_ni &&
									acquirers_info.type === 'ngeniusstandard.seamless' &&
									(!Number(merchantInfo.max_token_limit) ||
										Number(order.amount) <= Number(merchantInfo.max_token_limit))
							),
							// Scenario 1 (merchant.scenario_1): Intent → Redirect URL → token payment → callback,
							// with no confirmation step. The page still loads (3DS needs a browser) but shows only
							// a processing loader and fires the payment itself. Only possible when the charge needs
							// no customer input at all — same condition as skip_cvv above. Over the limit, the
							// page is shown with the prefilled card and asks for the CVV instead.
							// A scenario_2 merchant whose request didn't ask for option "direct" gets the
							// redirect flow, so it falls back to Scenario 1. A direct order only auto-submits here
							// when the merchant has is_step_direct (the intent returned the capture link instead of
							// charging inline); otherwise it was already charged in the intent call.
							auto_submit: Boolean(
								(merchantInfo.scenario_1 ||
									(merchantInfo.scenario_2 &&
										(order.additional_info?.card_token_details?.option !== 'direct' || merchantInfo.is_step_direct))) &&
									validate_card_token.card_token_details?.card_token_ni &&
									acquirers_info.type === 'ngeniusstandard.seamless' &&
									(!Number(merchantInfo.max_token_limit) ||
										Number(order.amount) <= Number(merchantInfo.max_token_limit))
							),
							retryvalue: 0, // Ensure retryValue is defined
							order: {
								_id: order._id instanceof mongoose.Types.ObjectId ? order._id.toString() : String(order._id),
								amount: order.amount,
								curr_code: order.curr_code,
								merchant_order_token: order.merchant_order_token,
								email: order.email,
								phone: order.phone,
								trans_id: order.trans_id,
							},
							merchant: {
								_id:
									merchantInfo._id instanceof mongoose.Types.ObjectId
										? merchantInfo._id.toString()
										: String(merchantInfo._id),
								name: merchantInfo.name,
								mid: merchantInfo.mid,
							},
							acquirer: {
								_id:
									acquirers_info._id instanceof mongoose.Types.ObjectId
										? acquirers_info._id.toString()
										: String(acquirers_info._id),
								type: acquirers_info.type,
								name: acquirers_info.name,
							},
						},
						message: `Order created with ${acquirers_info.name}`, // Optional: for logging or display
						order: { ...order, initial_status: initial_status },
						stepStatus: StepStatus.CAPTURE_CREATED,
					},
				};
			}
		}

		let viewName = merchantInfo.template || 'seamless';
		console.log('Acquirer:', acq.toUpperCase(), 'Mode:', formattedMode, 'Merchant Template:', merchantInfo.template);
		if (acq.toUpperCase() === 'NGENIUS' && formattedMode === 'SEAMLESS') {
			viewName = 'seamless_enbd';
		}
		if (acq.toUpperCase() === 'NGENIUSSTANDARD' && formattedMode === 'SEAMLESS') {
			// Use the merchant's configured checkout template when set, otherwise
			// fall back to the generic seamless checkout page.
			viewName = merchantInfo.template || 'seamless';
		}
		if (acq.toUpperCase() === 'HYPERPAY' && formattedMode === 'SEAMLESS') {
			viewName = merchantInfo.template || 'seamless_bookingBash1';
		}
		let card_block_active = false;
		if (merchantInfo.template && merchantInfo.template === 'TezJet') {
			// Handle MBANK specific logic here
			viewName = 'hostpage_tez';
			card_block_active = true; // Assuming card block is active for MBANK
		}

		// Extra Logger
		await extraLogger(
			reqId,
			order,
			{
				Template: merchantInfo.template,
				viewName: viewName,
			},
			extraLoggerTypes.TEMPLATE_AND_VIEW
		);
		// VAC (Visa Alias Card) – re-fetch live card details on every capture
		// so the checkout page can pre-fill card number/expiry and restrict to card-only with CVV.
		// Details are attached transiently to the order object and are NEVER persisted to DB.
		if (order.additional_info?.card_token?.flag === true) {
			const { getVacCardDetailsService } = require('../order/service.js'); // lazy require – avoids circular dep at load time
			const vacResult = await getVacCardDetailsService({
				card_details: order.additional_info.card_token,
				requestId: reqId,
				mid: merchantInfo.mid,
				merchantOrderToken: order.merchant_order_token,
				trans_id: order.trans_id,
			});
			if (!vacResult.success) {
				// await Order.updateOne(
				// 	{ _id: orderId },
				// 	{
				// 		status: 'FAIL',
				// 		message: vacResult.message || 'Failed to retrieve card details from VAC',
				// 		supplier_message: vacResult.message || 'VAC card lookup failed',
				// 	}
				// );
				// return {
				// 	success: false,
				// 	statusCode: HttpStatus.BAD_REQUEST,
				// 	render_type: 'render',
				// 	render_data: {
				// 		errormsg: vacResult.message || 'Failed to retrieve card details from VAC',
				// 		view_name: 'error',
				// 	},
				// 	message: vacResult.message || 'Failed to retrieve card details from VAC',
				// 	order: { ...order, initial_status },
				// 	stepStatus: StepStatus.FAILED,
				// };

				await extraLogger(
					reqId,
					order,
					{
						message: vacResult.message || 'VAC card lookup failed',
						vac_data: vacResult.data || null,
					},
					'VAC card lookup failed in capture, falling back to manual card entry',
					logType.warn
				);
			}
			// Transient only – NOT saved to DB
			order = { ...order, vac_card_details: vacResult.data };

			// Belt-and-suspenders: cardholder name must be present for checkout page prefill
			// (should have been rejected at intent creation time, but safeguard here too)
			if (!order.additional_info.card_token.card_fname || !order.additional_info.card_token.card_lname) {
				await Order.updateOne(
					{ _id: orderId },
					{
						status: 'FAIL',
						message: 'Cardholder name missing for VAC order',
						supplier_message: 'VAC render failed: card_fname or card_lname missing in card_token',
					}
				);
				return {
					success: false,
					statusCode: HttpStatus.BAD_REQUEST,
					render_type: 'render',
					render_data: {
						errormsg: 'Cardholder name (card_fname/card_lname) is required for VAC orders',
						view_name: 'error',
					},
					message: 'Cardholder name missing for VAC order',
					order: { ...order, initial_status },
					stepStatus: StepStatus.FAILED,
				};
			}
		}

		// Active acquirers for this merchant, ordered by priority – exposed to the
		// checkout page as `allAcquirer` so the client can pick the acquirer it needs
		// (e.g. ngenius.seamless) and post it back on the seamless payment call.
		const acquirer_ids = (merchantInfo.acquirers || [])
			.filter((result) => result.status)
			.sort((a, b) => (a.proprity ?? a.priority ?? 0) - (b.proprity ?? b.priority ?? 0));

		return {
			success: true,
			response: {
				success: true,
				statusCode: HttpStatus.OK,
				// Pass render_type and render_data directly from acquirerResponse
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: viewName,
					ga4Tags: merchantInfo.ga4Tags || [],
					order: {
						...buildGA4OrderContext(order),
						// Fields needed by the checkout_enbd.js page logic (not just GA4):
						amount: order.amount / 100, // Convert from paisa/fils to base currency unit
						cancel_url: order.pg_cancel_url || '',
						additional_info: order.additional_info || {},
						billing_details: order.billing_details || {},
						fetch_card: order.additional_info?.card_token?.flag === true,
						vac_card_details: order.vac_card_details || null,
					},
					// VAC (Visa Alias Card): card_token.flag=true → card-only mode.
					// vac_card_details is resolved fresh on each capture and passed
					// transiently here – it is NEVER stored in the database.
					fetch_card: order.additional_info?.card_token?.flag === true,
					vac_card_details: order.vac_card_details || null,
					merchant: {
						_id:
							merchantInfo._id instanceof mongoose.Types.ObjectId
								? merchantInfo._id.toString()
								: String(merchantInfo._id),
						name: merchantInfo.name,
						points_multiplier: merchantInfo.points_multiplier,
						// Apple Pay merchant identifier registered in the Apple Developer portal
						APPLE_PAY_MERCHANT_ID: merchantInfo.APPLE_PAY_MERCHANT_ID || '',
						mid: merchantInfo.mid,
						password: merchantInfo.password,
					},
					allAcquirer: acquirer_ids,
					acquirer: {
						_id:
							acquirers_info._id instanceof mongoose.Types.ObjectId
								? acquirers_info._id.toString()
								: String(acquirers_info._id),
						type: acquirers_info.type,
						name: acquirers_info.name,
						// Non-sensitive base URL exposed to the checkout page so the
						// Copy & Pay widget script can be loaded from the correct HyperPay host.
						HYPERPAY_URL: acquirer?.credential?.HYPERPAY_URL || '',
						// Payment method visibility flags from credential config
						showApplePay: acquirer?.credential?.showApplePay || '',
						showSamsungPay: acquirer?.credential?.showSamsungPay || '',
						showGooglePay: acquirer?.credential?.showGooglePay || '',
						// Session timeout in minutes from acquirer credential (dynamic, set per acquirer)
						credential: {
							session_timeout: acquirer?.credential?.session_timeout || '',
						},
					},
					merchant_info: merchantInfo,
					dec_key: config.encrypt_password,
					card_block_active: card_block_active, // Pass card block status
					redirection_type: 'seamless',
					acquirerResponse: '',
					merchant_service_object: '',
					serivce_disabled: '',
					balancePayload: merchantInfo.balance_api_body || {},
				},
				message: `Order created with ${acquirers_info.name}`, // Optional: for logging or display
				order: { ...order, initial_status: initial_status },
				stepStatus: StepStatus.CAPTURE_CREATED,
			},
		};
	}

	try {
		if (formattedMode === 'SEAMLESS'
			&& (merchantInfo.template === 'TezJet' || merchantInfo.template === 'ENBD_Template')) {
			// Get merchant service object with payment service handling
			let merchant_service_object = await handelPaymentService(merchantInfo, order);

			// Sort acquirers by priority
			merchant_service_object.acquirers.sort((a, b) => {
				return a.proprity - b.proprity;
			});

			// Filter active acquirers
			let acquirer_ids = merchant_service_object.acquirers.filter((result) => result.status);

			//if tempalte is TezJet then view name is hostpage_tez else if ENBD_Template then view name is ENBD_hostpage
			let view_name = merchantInfo.template === 'TezJet' ? 'hostpage_tez' : 'seamless_enbd';

			// Initialize service selections
			merchant_service_object.services.wallets.selected = false;
			merchant_service_object.services.creditcards.selected = false;
			merchant_service_object.services.debitcards.selected = false;
			merchant_service_object.services.wallets.methods = {};
			let card_page_selected = false;
			let serivce_disabled = true;
			let card_block_active = false;

			// Process each active acquirer
			let cardAcquirer;
			for (let acc of acquirer_ids) {
				if (acc.type == 'myo.nonseamless') {
					serivce_disabled = false;
					merchant_service_object.services.wallets.selected = true;
					merchant_service_object.services.wallets.methods.MyO = {
						selected: true,
						name: 'MyO!',
						mopcode: '',
						mopdesc: '',
						fixedfees: 1,
					};
				}
				if (acc.type == 'mbank.seamless') {
					serivce_disabled = false;
					merchant_service_object.services.wallets.selected = true;
					merchant_service_object.services.wallets.methods.M_Bank = {
						selected: true,
						name: 'M Bank',
						mopcode: '',
						mopdesc: '',
						fixedfees: 1,
					};
				}
				if (
					acc.type == 'themap.nonseamless' ||
					acc.type == 'demirbank.seamless' ||
					acc.type == 'payer.nonseamless' ||
					acc.type == 'themap.seamless'
				) {
					merchant_service_object.services.creditcards.selected = true;
					merchant_service_object.services.debitcards.selected = true;

					if (acc.type == 'themap.nonseamless') {
						cardAcquirer = acc;
						if (!card_page_selected) {
							serivce_disabled = false;
							card_block_active = false;
							card_page_selected = true;
						}
					} else if (acc.type == 'payer.nonseamless') {
						//NOSONAR
						cardAcquirer = acc;
						if (!card_page_selected) {
							serivce_disabled = false;
							card_block_active = false;
							card_page_selected = true;
						}
					} else if (acc.type == 'demirbank.seamless') {
						//NOSONAR
						cardAcquirer = acc;
						if (!card_page_selected) {
							serivce_disabled = false;
							card_block_active = true;
							card_page_selected = true;
						}
					} else if (acc.type == 'themap.seamless') {
						//NOSONAR
						cardAcquirer = acc;
						if (!card_page_selected) {
							serivce_disabled = false;
							card_block_active = true;
							card_page_selected = true;
						}
					}
				}
			}

			await Order.updateOne(
				{ _id: orderId },
				{
					status: 'INPROGRESS', //status to be updated but due some error cannot update right now
					// acquirer_info: acquirer.credential,
					// acquirer_type: acquirers_info.type,
					// acquirer_id: acquirer.name,
				}
			);

			merchant_service_object.acquirers.forEach((acq) => {
				delete acq.credential;
			});

			// Extra Logger
			await extraLogger(
				reqId,
				order,
				{
					viewName: view_name,
					message: `Order created with ${acquirers_info.name}`,
				},
				'TEMPLATE_AND_VIEW'
			);

			return {
				success: true,
				response: {
					success: true,
					statusCode: HttpStatus.OK,
					// Pass render_type and render_data directly from acquirerResponse
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: view_name,
						ga4Tags: merchantInfo.ga4Tags || [],
						order: {
							...buildGA4OrderContext(order),
							// Fields needed by the checkout_enbd.js page logic (not just GA4):
							additional_info: order.additional_info ?? {},
						},
						merchant: {
							_id:
								merchantInfo._id instanceof mongoose.Types.ObjectId
									? merchantInfo._id.toString()
									: String(merchantInfo._id),
							name: merchantInfo.name,
							mid: merchantInfo.mid,
							password: merchantInfo.password,
							points_multiplier: merchantInfo.points_multiplier,
						},
						trans_id: order.trans_id,
						allAcquirer: acquirer_ids,
						merchant_info: merchantInfo,
						dec_key: config.encrypt_password,
						redirection_type: 'seamless',
						acquirerResponse: '',
						merchant_service_object: merchant_service_object,
						serivce_disabled: '',
						balancePayload: merchantInfo.balance_api_body || {},
					},
					message: `Order created with ${acquirers_info.name}`, // Optional: for logging or display
					order: { ...order, initial_status: initial_status },
					stepStatus: StepStatus.CAPTURE_CREATED,
				},
			};
		}

		const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);
		const acquirerResponse = await client.createOrder(reqId, order, merchantInfo, acquirer.credential);

		// Handle acquirer down scenario (Flow-2 specific)
		if (acquirerResponse.acquirer_down) {
			const activeAcquirersCount = merchantInfo.acquirers.filter((acq) => acq.status).length;

			if (activeAcquirersCount > 1) {
				try {
					// Extra Logger
					await extraLogger(
						reqId,
						order,
						{
							acquirer_id: acquirers_info._id,
							merchant_id: merchantInfo._id,
							code: acquirers_info.code,
							type: acquirers_info.type,
							name: acquirers_info.name,
						},
						extraLoggerTypes.ACQUIRER_DOWN,
						logType.error
					);
					const acquirerIdStr =
						acquirers_info._id instanceof mongoose.Types.ObjectId
							? acquirers_info._id.toString()
							: String(acquirers_info._id);

					const existingDowntime = await AcquirerDowntime.findOne({
						acquirer_id: acquirerIdStr,
					});

					if (existingDowntime) {
						// If record exists, increment the count
						await AcquirerDowntime.updateOne(
							{
								acquirer_id: acquirers_info._id,
							},
							{
								$inc: { count: 1 },
								error: acquirerResponse.message || 'Acquirer down',
								updatedAt: new Date(),
							}
						);
					} else {
						// If record doesn't exist, create new one with count = 1
						await AcquirerDowntime.create({
							acquirer_id: acquirers_info._id,
							code: acquirers_info.code,
							type: acquirers_info.type,
							name: acquirers_info.name,
							error: acquirerResponse.message || 'Acquirer down',
							count: 1,
							createdAt: new Date(),
						});
					}
				} catch (error) {
					console.error(`Error handling acquirer downtime record for ${acquirers_info.name}:`, error);
					return {
						success: false,
						message: `Error handling acquirer downtime record for ${acquirers_info.name}: ${error.message}`,
						shouldContinue: true,
					};
				}
			}

			if (notifyEnabled) {
				const result = await emailService.sendAcquirerEmail(
					{ ...acquirerResponse, acquirer: { name: acquirers_info.name, type: acquirers_info.type } },
					merchantInfo
				);
				// Extra Logger
				await extraLogger(
					reqId,
					order,
					{
						message: `Acquirer email sent: ${result.status ? 'Success' : 'Failed'}`,
					},
					extraLoggerTypes.ACQUIRER_DOWN_EMAIL,
					logType.error
				);
			}
			return { success: false, message: 'Acquirer is down', shouldContinue: true };
		}

		// Handle successful response
		if (acquirerResponse?.success) {
			const acquirerIdStr =
				acquirers_info._id instanceof mongoose.Types.ObjectId
					? acquirers_info._id.toString()
					: String(acquirers_info._id);

			const existingDowntime = await AcquirerDowntime.findOne({
				acquirer_id: acquirerIdStr,
			});
			if (existingDowntime) {
				try {
					// Decrease count by 1
					if (typeof existingDowntime.count === 'number' && existingDowntime.count > 1) {
						await AcquirerDowntime.updateOne(
							{
								acquirer_id:
									acquirers_info._id instanceof mongoose.Types.ObjectId
										? acquirers_info._id.toString()
										: String(acquirers_info._id),
							},
							{
								$inc: { count: -1 },
								updatedAt: new Date(),
							}
						);
					} else {
						await AcquirerDowntime.deleteOne({ acquirer_id: acquirerIdStr, _id: existingDowntime._id });
					}
				} catch (error) {
					console.error(`Error decrementing downtime record count for acquirer ${acquirers_info.name}:`, error);
				}
			}
			const acquirerId = acquirer.name;
			const orderUpdatePayload = {
				status: 'INPROGRESS',
				acquirer_info: acquirer.credential,
				acquirer_type: acquirerResponse.acquirer_type || acquirers_info.type,
				acquirer_id: acquirerId,
				acquirer_name: acquirers_info.name,
			};
			if (acquirerResponse.acquirer_transaction_id) {
				orderUpdatePayload.acquirer_transaction_id = acquirerResponse.acquirer_transaction_id;
				orderUpdatePayload.temp_order_id = acquirerResponse.acquirer_transaction_id;
			}
			if (acquirerResponse.acquirer_status_url) {
				orderUpdatePayload.acquirer_status_url = acquirerResponse.acquirer_status_url;
			}
			order = await Order.findByIdAndUpdate(orderId, orderUpdatePayload, { new: true, lean: true });

			try {
				await new OrderJourney({
					orderid: order?._id,
					title: `${acquirers_info?.name || 'Acquirer'} Order Creation Success`,
					useragent: JSON.stringify(req.headers['user-agent']),
					ipaddress: req.socket.remoteAddress,
				}).save();
			} catch (journeyErr) {
				extraLogger(extraLoggerTypes.ERROR, 'capturePayment: failed to save order journey', {
					error: journeyErr?.message,
				});
			}
			return {
				success: true,
				acquirerResponse: acquirerResponse,
				response: {
					success: true,
					statusCode: HttpStatus.OK,
					render_type: acquirerResponse.render_type,
					render_data: acquirerResponse.render_data,
					message: `Order created with ${acquirers_info.name}`,
					order: { ...order, initial_status: initial_status },
					stepStatus: StepStatus.CAPTURE_CREATED,
				},
			};
		} else {
			// Extra Logger
			await extraLogger(
				reqId,
				order,
				{
					message: `Failed to create order with ${acquirers_info.name}: ${acquirerResponse ? acquirerResponse.message : 'No response'
						}`,
				},
				extraLoggerTypes.ACQUIRER_ORDER_CREATION_FAILED,
				logType.error
			);
			console.error(
				`Failed to create order with ${acquirers_info.name}: ${acquirerResponse ? acquirerResponse.message : 'No response'
				}`
			);

			try {
				await new OrderJourney({
					orderid: order?._id,
					title: `${acquirers_info.name || 'Acquirer'} Order Creation Failed`,
					useragent: JSON.stringify(req.headers['user-agent']),
					ipaddress: req.socket.remoteAddress,
				}).save();
			} catch (journeyErr) {
				extraLogger(extraLoggerTypes.ERROR, 'capturePayment: failed to save order journey', {
					error: journeyErr?.message,
				});
			}

			return {
				success: false,
				message: acquirerResponse ? acquirerResponse.message : 'Some error occurred while creating the order',
				stepStatus: StepStatus.CAPTURE_FAILED,
			};
		}
	} catch (error) {
		console.error(`Critical error during order creation with ${acquirers_info.name}: ${error.message}`, error);
		const errMsg = error.message || 'Critical error occurred during order creation';
		try {
			await Order.updateOne(
				{ _id: orderId },
				{
					status: 'FAIL',
					message: errMsg,
					failure_reason: {
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: errMsg,
						step: 'CREATE_ORDER',
						raw: null,
					},
				}
			);
		} catch (_dbErr) {
			console.error('Failed to persist tryAcquirer catch failure to DB:', _dbErr);
			try {
				await new OrderJourney({
					orderid: order?._id,
					title: `${acquirers_info.name || 'Acquirer'} Order Creation Failed`,
					useragent: JSON.stringify(req.headers['user-agent']),
					ipaddress: req.socket.remoteAddress,
					failure_reason: {
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: errMsg,
						step: 'CREATE_ORDER',
						raw: null,
					},
				}).save();
			} catch (journeyErr) {
				extraLogger(extraLoggerTypes.ERROR, 'capturePayment: failed to save order journey', {
					error: journeyErr?.message,
				});
			}
		}

		return {
			success: false,
			message: errMsg,
			stepStatus: StepStatus.CAPTURE_FAILED,
		};
	}
}

async function checkAcquirerDowntime(acquirerId, downtimePeriod) {
	try {
		// Fetch both acquirer details and downtime record in parallel
		const [acquirer, downtimeRecord] = await Promise.all([
			Acquirer.findById(acquirerId, { maxDowntimeCount: 1 }).lean(),
			AcquirerDowntime.findOne({ acquirer_id: acquirerId }).lean(),
		]);

		// No downtime record exists - acquirer is not down
		if (!downtimeRecord) {
			return false;
		}

		// Get maxDowntimeCount from acquirer or default to 5
		const maxDowntimeCount = acquirer?.maxDowntimeCount || 5;

		// Check if downtime period has expired
		const isDowntimeExpired = downtimeRecord.updatedAt < downtimePeriod;

		// Clean up expired records or records with invalid counts
		if (downtimeRecord.count <= 0 || (downtimeRecord.count >= maxDowntimeCount && isDowntimeExpired)) {
			await AcquirerDowntime.deleteOne({
				acquirer_id: acquirerId,
				_id: downtimeRecord._id,
			});
			return false; // After cleanup, acquirer is considered not down
		}

		// If count meets or exceeds the threshold, acquirer is down
		return downtimeRecord.count >= maxDowntimeCount;
	} catch (error) {
		console.error(`Error checking acquirer downtime for ${acquirerId}:`, error);
		return false;
	}
}

async function handelPaymentService(merchant_info, order) {
	const pm = {
		creditcards: 'CREDIT_CARD',
		debitcards: 'DEBIT_CARD',
		// upis: 'UPI',
		// banks: 'BANKS',
		wallets: 'WALLETS',
	};

	//To check the length of status:true acquirers of merchant
	//if the length is 1 then pick up the acquirer services
	//if the length is more than 1 then pick up the merchant services
	const active_acquirer = [];
	for (const acquirer of merchant_info.acquirers) {
		if (acquirer.status) {
			active_acquirer.push(acquirer);
		}
	}

	if (active_acquirer.length == 1) {
		const acq_data = await getAcquirerServices(active_acquirer[0]);
		merchant_info.services = acq_data.services;
		merchant_info.is_qr_code = false;
		merchant_info.is_bank_transfer = false;
	}
	if (order.payment_service && order.payment_service.length > 0) {
		const merchant_parse_info = JSON.parse(JSON.stringify(merchant_info));
		const merchant_services = merchant_parse_info.services;
		Object.keys(merchant_services).forEach((service) => {
			if (order.payment_service.includes(pm[service])) {
				merchant_parse_info.services[service].selected = true;
			} else {
				merchant_parse_info.services[service].selected = false;
			}
		});
		return merchant_parse_info;
	} else {
		return merchant_info;
	}
}

async function getAcquirerServices(active_acquirers) {
	try {
		// Mongoose will automatically cast a hex string to ObjectId
		const acq_data = await Acquirer.findById(active_acquirers.name, {
			'services.upis': 0,
			'services.banks': 0,
			'services.creditcards.fixedfees': 0,
			'services.creditcards.gst': 0,
			'services.creditcards.above': 0,
			'services.creditcards.abovecharge': 0,
			'services.creditcards.abovetype': 0,
			'services.creditcards.below': 0,
			'services.creditcards.belowcharge': 0,
			'services.creditcards.belowtype': 0,
			'services.debitcards.fixedfees': 0,
			'services.debitcards.gst': 0,
			'services.debitcards.above': 0,
			'services.debitcards.abovecharge': 0,
			'services.debitcards.abovetype': 0,
			'services.debitcards.below': 0,
			'services.debitcards.belowcharge': 0,
			'services.debitcards.belowtype': 0,
		});
		return acq_data;
	} catch (e) {
		console.error('Error in getAcquirerServices: ', e);
	}
}
async function getMerchantData(orderid) {
	if (!orderid) {
		throw new Error('Order ID is required');
	}

	try {
		const is_data = await isValidMongoId(orderid);

		const order = await Order.findOne(
			{
				$or: [is_data ? { _id: orderid } : { trans_id: orderid }, { merchant_order_token: orderid }],
			},
			{
				merchant: 1,
			}
		);

		if (!order?.merchant?.id) {
			throw new Error('Order or Merchant not found');
		}

		const merchant_info = await Merchant.findOne(
			{
				_id: order.merchant.id,
			},
			{
				mid: 1,
				password: 1,
			}
		);

		if (!merchant_info) {
			throw new Error('Merchant info not found');
		}

		return merchant_info;
	} catch (error) {
		console.error('Error in merchant_data', error);
		throw error; // rethrow the error to be handled by the caller
	}
}

async function onPageVelocityCheck(merchantInfo, orderDetails, body, plainEmail, plainMobile) {
	try {
		// Input validation
		const PAYMENT_METHOD_CONFIG = {
			UPI: {
				thresholdField: 'upiThresholdAmount',
				limitField: 'upiLimitAmount',
				countMessage: 'UPI per transaction count limit reached',
				amountMessage: 'UPI per transaction amount limit reached',
			},
			WL: {
				thresholdField: 'walletThresholdAmount',
				limitField: 'walletLimitAmount',
				countMessage: 'Wallet per transaction count limit reached',
				amountMessage: 'Wallet per transaction amount limit reached',
			},
			NETBANKING: {
				thresholdField: 'bankThresholdAmount',
				limitField: 'bankLimitAmount',
				countMessage: 'Bank per transaction count limit reached',
				amountMessage: 'Bank per transaction amount limit reached',
			},
			CARD: {
				thresholdField: 'creditCardThresholdAmount',
				limitField: 'creditCardLimitAmount',
				countMessage: 'Card per transaction count limit reached',
				amountMessage: 'Card per transaction amount limit reached',
			},
		};
		if (!merchantInfo?.velocityMappings || !orderDetails?.amount || !body?.payment_method_details?.type) {
			return { status: true }; // Allow if required data is missing
		}

		const paymentType = body.payment_method_details.type;
		const config = PAYMENT_METHOD_CONFIG[paymentType];

		if (!config) {
			console.warn(`Unsupported payment method type: ${paymentType}`);
			return { status: true };
		}

		const conditions = merchantInfo.velocityMappings;
		const thresholdAmount = conditions[config.thresholdField];
		const limitAmount = conditions[config.limitField];

		// Skip check if limits are not configured
		if (!thresholdAmount || thresholdAmount <= 0 || !limitAmount || limitAmount <= 0) {
			return { status: true };
		}

		// Build match query
		const matchQuery = {
			customer_email: plainEmail,
			customer_mobile: plainMobile,
			'payment_method_details.type': paymentType,
		};

		// Get start of day in UTC
		const now = new Date();
		const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());

		// Optimized aggregation pipeline
		const aggregationResult = await Order.aggregate([
			{
				$match: {
					...matchQuery,
					createdAt: { $gte: startOfDay },
				},
			},
			{
				$group: {
					_id: null,
					count: { $sum: 1 },
					totalAmount: { $sum: '$amount' },
				},
			},
		]);

		// Check limits if results exist
		if (aggregationResult.length > 0) {
			const { count } = aggregationResult[0];
			const currentAmount = Number(orderDetails.amount);

			// Check transaction count limit
			if (count >= thresholdAmount) {
				return {
					status: false,
					message: config.countMessage,
					details: {
						currentCount: count,
						threshold: thresholdAmount,
						paymentType,
					},
				};
			}

			// Check transaction amount limit
			if (currentAmount > limitAmount) {
				return {
					status: false,
					message: config.amountMessage,
					details: {
						currentAmount: currentAmount / 100, // Convert to actual currency amount
						limit: limitAmount / 100,
						paymentType,
					},
				};
			}
		}

		return { status: true };
	} catch (error) {
		console.error('Error in onPageVelocityCheck:', error);

		// Fail-safe: allow transaction to proceed if velocity check fails
		return { status: true };
	}
}

async function analyzeRiskScore(order, req) {
	try {
		// Early return if order doesn't have velocity_score
		if (!order || typeof order.velocity_score !== 'number') {
			console.warn('Invalid order or missing velocity_score');
			return order?.velocity_score || 0;
		}

		// Extract IP address more efficiently
		const clientIP = extractClientIP(req);
		if (!clientIP) {
			console.warn('Unable to extract client IP address');
			return order.velocity_score;
		}

		// Get cached risk data or fetch from database
		let riskData = riskDataCache.get('risk_settings');
		if (!riskData) {
			riskData = await riskSetting.find({}).lean(); // Use lean() for better performance
			if (riskData.length > 0) {
				riskDataCache.set('risk_settings', riskData);
			}
		}

		if (!riskData || riskData.length === 0) {
			return order.velocity_score;
		}

		const billingRisk = riskData[0].billing_risk;
		if (!Array.isArray(billingRisk)) {
			return order.velocity_score;
		}

		// Create a map for faster risk rule lookup
		const riskRulesMap = new Map(billingRisk.map((item) => [item.name, item]));

		let updatedScore = order.velocity_score;

		// Run risk checks in parallel for better performance
		const riskChecks = await Promise.allSettled([
			checkProxyRisk(req, riskRulesMap),
			checkIPVelocityRisk(clientIP, riskRulesMap),
			checkCountryRisk(clientIP, riskRulesMap),
		]);

		// Apply risk score adjustments
		riskChecks.forEach((result, index) => {
			if (result.status === 'fulfilled' && result.value) {
				updatedScore -= result.value;
			} else if (result.status === 'rejected') {
				console.error(`Risk check ${index} failed:`, result.reason);
			}
		});

		return Math.max(0, updatedScore); // Ensure score doesn't go below 0
	} catch (error) {
		console.error('Error in analyzeRiskScore:', error);
		return order?.velocity_score || 0; // Return original score on error
	}
}
function extractClientIP(req) {
	// Add null check for req and req.headers
	if (!req?.headers) {
		return null;
	}

	const xForwardedFor = req.headers['x-forwarded-for'];

	if (xForwardedFor) {
		// Handle comma-separated list of IPs (take the first one)
		return xForwardedFor.split(',')[0].trim();
	}

	return req.connection?.remoteAddress || req.socket?.remoteAddress || req.connection?.socket?.remoteAddress || null;
}

async function checkProxyRisk(req, riskRulesMap) {
	const proxyRule = riskRulesMap.get('Is Proxy');
	if (!proxyRule || !req.headers['x-forwarded-for']) {
		return 0;
	}
	return proxyRule.to || 0;
}

async function checkIPVelocityRisk(clientIP, riskRulesMap) {
	const ipRule = riskRulesMap.get('IP Velocity');
	if (!ipRule) {
		return 0;
	}

	try {
		const restrictedIP = await restrictipaddress.findOne({ value: clientIP }, { _id: 1 }).lean();

		return restrictedIP ? ipRule.to || 0 : 0;
	} catch (error) {
		console.error('Error checking IP velocity risk:', error);
		return 0;
	}
}

async function checkCountryRisk(clientIP, riskRulesMap) {
	const countryRule = riskRulesMap.get('Is High Risk Country');
	if (!countryRule) {
		return 0;
	}

	try {
		// Use the local geoip module from your workspace
		const geoData = geoip.lookup(clientIP);
		if (!geoData?.country) {
			return 0;
		}

		// Check if country is in restricted list
		const restrictedCountry = await restrictusercountry
			.findOne({ value: geoData.country.toLowerCase() }, { _id: 1 })
			.lean();

		return restrictedCountry ? countryRule.to || 0 : 0;
	} catch (error) {
		console.error('Error checking country risk:', error);
		return 0;
	}
}

async function trapBlockedRequest(order, req, originalText) {
	try {
		// Extract IP address using existing helper function
		const clientIP = extractClientIP(req);
		if (!clientIP) {
			console.warn('Unable to extract client IP for blocked request check');
			return { status: true }; // Allow if IP can't be determined
		}

		// Get cached risk data or fetch from database
		let riskData = riskDataCache.get('risk_settings');
		if (!riskData) {
			riskData = await riskSetting.find({}).lean();
			if (riskData.length > 0) {
				riskDataCache.set('risk_settings', riskData);
			}
		}

		if (!riskData || riskData.length === 0) {
			return { status: true };
		}

		const permanentAttributes = riskData[0]?.parmanent?.attribute;
		if (!Array.isArray(permanentAttributes)) {
			return { status: true };
		}

		// Create a map for faster attribute lookup
		const attributeMap = new Map(permanentAttributes.map((item) => [item.item_text, item]));

		let card_details = originalText?.payment_method_details?.card_details || {};

		// Run blocking checks in parallel for better performance
		const blockingChecks = await Promise.allSettled([
			checkCountryBlocking(clientIP, attributeMap),
			checkBinBlocking(card_details, attributeMap),
		]);

		// Check if any blocking condition is met
		for (const result of blockingChecks) {
			if (result.status === 'fulfilled' && result.value && !result.value.status) {
				return result.value; // Return the blocking result
			} else if (result.status === 'rejected') {
				console.error('Blocking check failed:', result.reason);
			}
		}

		return { status: true }; // Allow if no blocking conditions are met
	} catch (error) {
		console.error('Error in trapBlockedRequest:', error);

		// Fail-safe: allow transaction if blocking check fails
		return { status: true };
	}
}

async function checkCountryBlocking(clientIP, attributeMap) {
	const countryAttribute = attributeMap.get('Country');
	if (!countryAttribute) {
		return { status: true };
	}

	try {
		// Use the local geoip module
		const geoData = geoip.lookup(clientIP);
		if (!geoData?.country) {
			return { status: true };
		}

		// Check if country is in blocked list
		const blockedCountry = await restrictusercountry
			.findOne({ value: geoData.country.toLowerCase() }, { _id: 1 })
			.lean();

		if (blockedCountry) {
			return {
				status: false,
				message: 'User country blocked',
			};
		}

		return { status: true };
	} catch (error) {
		console.error('Error checking country blocking:', error);
		return { status: true }; // Allow on error
	}
}

async function checkBinBlocking(originalText, attributeMap) {
	// Early return if no card data or BIN attribute not configured
	if (!originalText?.card_number) {
		return { status: true };
	}

	const binAttribute = attributeMap.get('Bin');
	if (!binAttribute) {
		return { status: true };
	}

	try {
		const cardNumber = String(originalText.card_number).replace(/\s+/g, '');

		if (cardNumber.length < 6) {
			return { status: true }; // Invalid card number format
		}

		// The restrictbinrange schema is { from, to } — it has no `value` field, so
		// the previous findOne({ value: bin }) could never match and this check was
		// a no-op. Single BINs are stored as from === to, which the shared range
		// evaluator handles alongside real ranges.
		const globalRanges = await restrictbinrange.find({}, { from: 1, to: 1 }).lean();

		return checkBinRangeRestriction(cardNumber, globalRanges, 'Card BIN is blocked');
	} catch (error) {
		console.error('Error checking BIN blocking:', error);
		return { status: true }; // Allow on error
	}
}

async function validateMerchantCaptureRequest(order, req, originalText, merchant) {
	try {
		// Extract IP address using existing helper function
		const clientIP = extractClientIP(req);
		if (!clientIP) {
			console.warn('Unable to extract client IP for merchant validation');
			return { status: true }; // Allow if IP can't be determined
		}

		// Parse merchant monitoring info
		const merchantInfo = merchant?.monitoring;
		if (!merchantInfo) {
			return { status: true }; // Allow if no monitoring restrictions
		}

		// Run all validation checks in parallel for better performance
		const validationChecks = await Promise.allSettled([
			validateIssuerCountryRestriction(clientIP, merchantInfo),
			validateUserCountryRestriction(clientIP, merchantInfo),
			validateCardRestriction(originalText, merchantInfo),
			validateBinRangeRestriction(originalText, merchantInfo),
			validateEmailRestriction(order, merchantInfo),
			validateMobileRestriction(order, merchantInfo),
			validateDomainRestriction(order, merchantInfo),
			validateUPIRestriction(originalText, merchantInfo),
		]);

		// Check if any validation failed
		for (const result of validationChecks) {
			if (result.status === 'fulfilled' && result.value && !result.value.status) {
				return result.value; // Return the blocking result
			} else if (result.status === 'rejected') {
				console.error('Merchant validation check failed:', result.reason);
			}
		}

		return { status: true }; // Allow if all checks pass
	} catch (error) {
		console.error('Error in validateMerchantCaptureRequest:', error);

		// Fail-safe: return error status for security
		return {
			status: false,
			message: 'Validation failed due to system error',
		};
	}
}

/**
 * Validate issuer country restrictions
 */
async function validateIssuerCountryRestriction(clientIP, merchantInfo) {
	if (!merchantInfo.restrictissuercountry?.length) {
		return { status: true };
	}

	try {
		const geoData = geoip.lookup(clientIP);
		if (!geoData?.country) {
			return { status: true };
		}

		const blockedCountry = merchantInfo.restrictissuercountry.find(
			(item) => item.value.toUpperCase() === geoData.country.toUpperCase()
		);

		if (blockedCountry) {
			return {
				status: false,
				message: 'Merchant Level Issuer Country is Blocked',
			};
		}

		return { status: true };
	} catch (error) {
		console.error('Error checking issuer country restriction:', error);
		return { status: true };
	}
}

/**
 * Validate user country restrictions
 */
async function validateUserCountryRestriction(clientIP, merchantInfo) {
	if (!merchantInfo.restrictusercountry?.length) {
		return { status: true };
	}

	try {
		const geoData = geoip.lookup(clientIP);
		if (!geoData?.country) {
			return { status: true };
		}

		const blockedCountry = merchantInfo.restrictusercountry.find(
			(item) => item.value.toUpperCase() === geoData.country.toUpperCase()
		);

		if (blockedCountry) {
			return {
				status: false,
				message: 'Merchant Level User Country is Blocked',
			};
		}

		return { status: true };
	} catch (error) {
		console.error('Error checking user country restriction:', error);
		return { status: true };
	}
}

/**
 * Validate card restrictions
 */
async function validateCardRestriction(originalText, merchantInfo) {
	if (!merchantInfo.restrictcard?.length || !originalText.card_number) {
		return { status: true };
	}

	try {
		// Matches both legacy AES-encrypted values and SHA-256 hex digests of the
		// digits-only card number (see shared/utils/encrypt.js isCardRestricted).
		const blocked = await isCardRestricted(originalText.card_number, merchantInfo.restrictcard, decryptCard);
		if (blocked) {
			return {
				status: false,
				message: 'Merchant Level User Card is Blocked',
			};
		}

		return { status: true };
	} catch (error) {
		console.error('Error checking card restriction:', error);
		return { status: true };
	}
}

/**
 * Validate BIN range restrictions against merchant `monitoring.restrictbinrange`.
 *
 * Matching and precedence live in shared/utils/binRangeEvaluator.js so that this
 * check, the global BIN range check and the duplicate in payment/service.js all
 * make the same decision. See that file for the specificity ladder and the
 * `status` semantics.
 */
async function validateBinRangeRestriction(originalText, merchantInfo) {
	// Support both camelCase (originalText.cardNumber) and snake_case (originalText.card_number)
	const rawCard = originalText?.cardNumber || originalText?.card_number;
	if (!merchantInfo?.restrictbinrange?.length || !rawCard) {
		return { status: true };
	}

	try {
		return checkBinRangeRestriction(rawCard, merchantInfo.restrictbinrange, 'BIN not allowed');
	} catch (error) {
		console.error('Error checking BIN range restriction:', error);
		return { status: true };
	}
}
/**
 * Validate email restrictions
 */
async function validateEmailRestriction(order, merchantInfo) {
	if (!merchantInfo.restrictemail?.length || !order.customer_email) {
		return { status: true };
	}

	try {
		const userEmail = process.env.IS_PII === 'Y' ? decryptCard(order.customer_email) : order.customer_email;

		const blockedEmail = merchantInfo.restrictemail.find((item) => item.value === userEmail);

		if (blockedEmail) {
			return {
				status: false,
				message: 'Merchant Level User Email address is Blocked',
			};
		}

		return { status: true };
	} catch (error) {
		console.error('Error checking email restriction:', error);
		return { status: true };
	}
}

/**
 * Validate mobile restrictions
 */
async function validateMobileRestriction(order, merchantInfo) {
	if (!merchantInfo.restrictmobilenumber?.length || !order.customer_mobile) {
		return { status: true };
	}

	try {
		const userMobile = order.customer_mobile;

		const blockedMobile = merchantInfo.restrictmobilenumber.find((item) => item.value === userMobile);

		if (blockedMobile) {
			return {
				status: false,
				message: 'Merchant Level User Mobile Number is Blocked',
			};
		}

		return { status: true };
	} catch (error) {
		console.error('Error checking mobile restriction:', error);
		return { status: true };
	}
}

/**
 * Validate domain restrictions
 */
async function validateDomainRestriction(order, merchantInfo) {
	if (!merchantInfo.restrictdomain?.length || !order.success_url) {
		return { status: true };
	}

	try {
		const domain = new URL(order.success_url);

		const blockedDomain = merchantInfo.restrictdomain.find((item) => item.value + '/' === domain.href);

		if (blockedDomain) {
			return {
				status: false,
				message: 'Merchant Level Domain is blocked',
			};
		}

		return { status: true };
	} catch (error) {
		console.error('Error checking domain restriction:', error);
		return { status: true };
	}
}

/**
 * Validate UPI restrictions
 */
async function validateUPIRestriction(originalText, merchantInfo) {
	if (!merchantInfo.restrictupi?.length || !originalText.upi_id) {
		return { status: true };
	}

	try {
		const blockedUPI = merchantInfo.restrictupi.find((item) => item.value === originalText.upi_id);

		if (blockedUPI) {
			return {
				status: false,
				message: 'Merchant Level VPA is Blocked',
			};
		}

		return { status: true };
	} catch (error) {
		console.error('Error checking UPI restriction:', error);
		return { status: true };
	}
}

/**
 * Validate global IP address restrictions
 */
async function validateGlobalIPRestriction(clientIP) {
	try {
		const restrictedIP = await restrictipaddress.findOne({ value: clientIP }, { _id: 1 }).lean();

		if (restrictedIP) {
			return {
				status: false,
				message: 'IP Address is Blocked',
			};
		}

		return { status: true };
	} catch (error) {
		console.error('Error checking global IP restriction:', error);
		return { status: true };
	}
}

/**
 * Validate global country restrictions (both issuer and user country)
 */
async function validateGlobalCountryRestriction(clientIP) {
	try {
		const geoData = geoip.lookup(clientIP);
		if (!geoData?.country) {
			return { status: true };
		}

		// Check if country is blocked (combines both issuer and user country checks)
		const restrictedCountry = await restrictusercountry.findOne({ value: geoData.country }, { _id: 1 }).lean();

		if (restrictedCountry) {
			return {
				status: false,
				message: 'User Country is Blocked',
			};
		}

		return { status: true };
	} catch (error) {
		console.error('Error checking global country restriction:', error);
		return { status: true };
	}
}

/**
 * Validate global email restrictions
 */
async function validateGlobalEmailRestriction(order) {
	if (!order.customer_email) {
		return { status: true };
	}

	try {
		const userEmail = process.env.IS_PII === 'Y' ? decryptCard(order.customer_email) : order.customer_email;

		const restrictedEmail = await restrictemail.findOne({ value: userEmail }, { _id: 1 }).lean();

		if (restrictedEmail) {
			return {
				status: false,
				message: 'User Email address is Blocked',
			};
		}

		return { status: true };
	} catch (error) {
		console.error('Error checking global email restriction:', error);
		return { status: true };
	}
}

/**
 * Validate global mobile restrictions
 */
async function validateGlobalMobileRestriction(order) {
	if (!order.customer_mobile) {
		return { status: true };
	}

	try {
		const userMobile = order.customer_mobile; // Placeholder

		const restrictedMobile = await restrictmobilenumber.findOne({ value: userMobile }, { _id: 1 }).lean();

		if (restrictedMobile) {
			return {
				status: false,
				message: 'User Mobile Number is Blocked',
			};
		}

		return { status: true };
	} catch (error) {
		console.error('Error checking global mobile restriction:', error);
		return { status: true };
	}
}

/**
 * Validate global card restrictions
 */
async function validateGlobalCardRestriction(originalText) {
	if (!originalText?.card_number) {
		return { status: true };
	}

	// Placeholder for future logic
	return { status: true };
}

/**
 * Validate global BIN range restrictions (the shared `restrictbinrange` collection).
 *
 * Previously this only ever compared a 6-digit prefix, so any 8-digit global
 * range was unreachable. It also ran a findOne({ value: bin }) exact-BIN check
 * against a schema that has no `value` field, which could never match. Both are
 * now handled by the shared evaluator, which derives the prefix length from each
 * entry's own bounds.
 */
async function validateGlobalBinRangeRestriction(originalText) {
	if (!originalText?.card_number) {
		return { status: true };
	}

	try {
		const cardNumber = String(originalText.card_number).replace(/\s+/g, '');
		if (cardNumber.length < 6) {
			return { status: true };
		}

		const binRanges = await restrictbinrange
			.find({
				from: { $exists: true },
				to: { $exists: true },
			})
			.lean();

		return checkBinRangeRestriction(cardNumber, binRanges, 'Card BIN is Blocked');
	} catch (error) {
		console.error('Error checking global BIN range restriction:', error);
		return { status: true };
	}
}

async function validateCaptureRequest(order, req, originalText) {
	try {
		// Extract IP address using existing helper function
		const clientIP = extractClientIP(req);
		if (!clientIP) {
			console.warn('Unable to extract client IP for capture validation');
			return { status: true }; // Allow if IP can't be determined
		}

		// Uncomment if IP address matching is required
		// if (clientIP !== order.ipaddress) {
		//     return {
		//         status: false,
		//         message: "IP Address Mismatch"
		//     };
		// }

		// Run all validation checks in parallel for better performance
		const validationChecks = await Promise.allSettled([
			validateGlobalIPRestriction(clientIP),
			validateGlobalCountryRestriction(clientIP),
			validateGlobalEmailRestriction(order),
			validateGlobalMobileRestriction(order),
			validateGlobalCardRestriction(originalText),
			validateGlobalBinRangeRestriction(originalText),
		]);

		// Check if any validation failed
		for (const result of validationChecks) {
			if (result.status === 'fulfilled' && result.value && !result.value.status) {
				return result.value; // Return the blocking result
			} else if (result.status === 'rejected') {
				console.error('Global validation check failed:', result.reason);
			}
		}

		return { status: true }; // Allow if all checks pass
	} catch (error) {
		console.error('Error in validateCaptureRequest:', error);

		// Fail-safe: return error status for security
		return {
			status: false,
			message: 'Validation failed due to system error',
		};
	}
}

async function validate_token(cardTokenData, mid, custId) {
	try {
		// Only plain strings reach the lookup — an object like { "$ne": null } would match any token.
		if (typeof cardTokenData?.card_token !== 'string' || typeof cardTokenData?.payflow_id !== 'string') {
			return {
				status: false,
				message: 'Card token not found',
			};
		}
		// A token can only be used by the customer it was saved for.
		if (typeof custId !== 'string' || !custId.trim()) {
			return {
				status: false,
				message: 'cust_id is required when paying with card_token_details',
			};
		}

		let merchantMid = cardTokenData.mid ? cardTokenData.mid : mid;

		if (cardTokenData.mid) {
			let checkMerchant = await merchant.findOne({
				mid: cardTokenData.mid,
				password: cardTokenData.pwd,
				status: 'A',
			});
			if (!checkMerchant) {
				return {
					status: false,
					message: 'Invalid merchant credentials for card tokenization',
				};
			}
		}

		let cardTokenDetails = await MrtCardTokenDetails.findOne({
			customer_id: custId,
			card_token: cardTokenData.card_token,
			payflow_id: cardTokenData.payflow_id,
			MID: merchantMid,
			is_deleted: false,
		});

		// Same message whether the token doesn't exist or belongs to another customer,
		// so the error can't be used to discover other customers' tokens.
		if (!cardTokenDetails) {
			return {
				status: false,
				message: 'Card token not found for this customer',
			};
		}
		if (cardTokenDetails.is_blocked) {
			return {
				status: false,
				message: 'Card token is blocked',
			};
		}
		let mstCardDetails = await MstCardTokenDetails.findOne({
			_id: cardTokenDetails.card_id,
			is_deleted: false,
		});
		if (!mstCardDetails) {
			return {
				status: false,
				message: 'Card details not found',
			};
		}
		if (mstCardDetails && mstCardDetails.is_blocked) {
			return {
				status: false,
				message: 'Card token is blocked',
			};
		}
		return {
			status: true,
			card_token_details: cardTokenDetails,
			mst_card_details: mstCardDetails,
			message: 'Card token is valid',
		};
	} catch (err) {
		console.log('Error in validate card token', err);
		return {
			status: false,
			message: 'Error in validate card token: ' + err.message,
		};
	}
}

async function handleSuccessfulPayment(order, intgrStatus) {
	try {
		const acquirerStatuses = await Acquirer.findById(order.acquirerId, { statusMapping: 1 }).lean();
		if (!acquirerStatuses?.statusMapping) return;

		const dbStatus = acquirerStatuses.statusMapping.find((mapping) => mapping.aqcode === intgrStatus.status_code);
		if (!dbStatus) return;

		const dbStatusCodes = await StatusCode.findOne({ code: dbStatus.code });
		if (!dbStatusCodes) return;

		await Order.updateOne(
			{ _id: order._id },
			{
				status: dbStatusCodes.abbreviation,
				message: dbStatusCodes.message,
				supplierMessage: intgrStatus.message || undefined,
				acquirerTransactionId: intgrStatus.acquirer_transaction_id || undefined,
			}
		);
	} catch (error) {
		console.error('Error in handleSuccessfulPayment:', error);
	}
}
async function getMultipleHostData(host) {
	let conn;
	try {
		conn = mongoose.createConnection(host);

		let payment_ledger_model = conn.model('payment_ledger', PaymentLedger);
		let site_config_model = conn.model('sites_config', SiteConfigSchema);
		let self_ledger_model = conn.model('self_ledger', SelfLedgerSchema);

		let data, selfLedgerData, site;

		try {
			data = await payment_ledger_model.aggregate([
				{
					$sort: {
						createdAt: -1,
						_id: -1,
					},
				},
				{
					$group: {
						_id: '$merchant_id',
						name: {
							$first: '$merchant',
						},
						ballance: {
							$first: '$ballance',
						},
					},
				},
			]);
		} catch (err) {
			console.error('Error aggregating payment ledger:', err);
			data = [];
		}

		try {
			selfLedgerData = await self_ledger_model.findOne({}).sort({ _id: -1 });
		} catch (err) {
			console.error('Error fetching self ledger data:', err);
			selfLedgerData = null;
		}

		try {
			site = await site_config_model.findOne(
				{},
				{
					name: 1,
					desc: 1,
				}
			);
		} catch (err) {
			console.error('Error fetching site config:', err);
			site = null;
		}

		return {
			status: true,
			data,
			site,
			selfLedgerData,
		};
	} catch (err) {
		console.error('Connection or query error in getMultipleHostData:', err);
		return {
			status: false,
			error: err.message,
		};
	} finally {
		if (conn && typeof conn.close === 'function') {
			try {
				await conn.close();
			} catch (closeErr) {
				console.error('Error closing mongoose connection:', closeErr);
			}
		}
	}
}

async function host_total(host_data) {
	let final_amount = 0;
	for (const total of host_data.data) {
		final_amount = final_amount + total.ballance;
	}
	return final_amount;
}

async function get_acquirer_balance() {
	try {
		const response = await axios({
			method: 'POST',
			url: config.payout_acquirer_balance.url,
			headers: {
				'x-api-key': config.payout_acquirer_balance.api_key,
				merchantid: config.payout_acquirer_balance.merchantid,
				sec: config.payout_acquirer_balance.sec,
				'Content-Type': 'application/json',
			},
			data: {
				url: config.payout_acquirer_balance.site_url,
				type: 'json',
			},
		});

		return {
			status: true,
			parse_response: response.data,
		};
	} catch (error) {
		return {
			status: false,
			error: error.message,
		};
	}
}

async function decryptCardDetails(order, aesAlt) {
	// Get the xlsCardDetails document
	const xlsCardDetailsDoc = await xlsCardDetails
		.findOne({ orderId: new mongoose.Types.ObjectId(order._id), trans_id: order.trans_id }, { payflow_id: 1 })
		.lean();
	if (!xlsCardDetailsDoc || !xlsCardDetailsDoc.payflow_id) {
		return {
			success: false,
			statusCode: '400',
			message: 'XLS Card Details not found for this order',
		};
	}

	// Extract the payflow_id string value
	const payflowIdValue = xlsCardDetailsDoc.payflow_id;

	// Get the card_id from mrt_card_token_details using the payflow_id string
	const mrtCardTokenDoc = await MrtCardTokenDetails.findOne({ payflow_id: payflowIdValue }, { card_id: 1 }).lean();

	if (!mrtCardTokenDoc || !mrtCardTokenDoc.card_id) {
		return {
			success: false,
			statusCode: '400',
			message: 'Card token details not found for this payflow_id',
		};
	}

	// Get the encrypted card details
	const encCardDetailsDoc = await MstCardTokenDetails.findOne(
		{ _id: new mongoose.Types.ObjectId(mrtCardTokenDoc.card_id) },
		{ enc_card_details: 1 }
	).lean();

	if (!encCardDetailsDoc || !encCardDetailsDoc.enc_card_details) {
		return {
			success: false,
			statusCode: '400',
			message: 'Encrypted card details not found',
		};
	}

	const key = Buffer.from(config.merchant_aes_key, 'hex');
	const salt = Buffer.from(aesAlt, 'hex');
	const decipher = crypto.createDecipheriv('aes-256-gcm', key, salt);

	let cardNumber = decipher.update(encCardDetailsDoc.enc_card_details, 'hex', 'utf8');
	// cardNumber += decipher.final('utf8');

	// Parse the decrypted card details (format: "Name | CardNumber | MM/YY")
	const cardParts = cardNumber.split('|');
	if (cardParts.length >= 2) {
		cardNumber = cardParts[1].trim(); // Extract just the card number part
	}
	return cardNumber;
}

module.exports = {
	extractMethods,
	rule_engine,
	condition_check,
	arrayIntersection,
	tryAcquirer,
	checkAcquirerDowntime,
	handelPaymentService,
	getAcquirerServices,
	getMerchantData,
	onPageVelocityCheck,
	analyzeRiskScore,
	trapBlockedRequest,
	validateMerchantCaptureRequest,
	validateCaptureRequest,
	validateBinRangeRestriction,
	validateCardRestriction,
	validate_token,
	handleSuccessfulPayment,
	host_total,
	getMultipleHostData,
	get_acquirer_balance,
	decryptCardDetails,
};
