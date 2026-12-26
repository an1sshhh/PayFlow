const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const path = require('path');

const mongoose = require('mongoose');
const jose = require('node-jose');

const { evaluateStatusCheckLimit } = require('./statusCheckLimit.js');
const {
	convertCurrency,
	attachWhitelabelName,
	encryptData,
	buildResponse,
	buildStatusResponse,
	validateOrderExists,
	processCardAndOrderData,
	validateMerchantAndCustomer,
	buildAcquirerCandidates,
	processAcquirers,
	createSeamlessOrderRecord,
	handleCardAndRecurringSave,
	buildProcessOrderResponse,
} = require('./utils.js');
const config = require('../../config.js');
const { currencyConfig, appUrl } = require('../../config.js');
const OrderDBO = require('../../database/dbo/orderDBO.js');
const Acquirer = require('../../database/models/acquirer.js');
const banks = require('../../database/models/banks.js');
const binlist = require('../../database/models/binlist.js');
// const binStorage = require('../../database/models/binStorage.js');
const CardTokenAudit = require('../../database/models/card_token_audit.js');
const CardAliasCache = require('../../database/models/cardAliasCache.js');
const config_settings = require('../../database/models/config_settings.js');
const Customer = require('../../database/models/customer.js');
const customerCard = require('../../database/models/customerCard.js');
const Merchant = require('../../database/models/merchant.js');
// const merchantBinMapping = require('../../database/models/merchantBinMapping.js'); // legacy BIN path only
const MrtCardTokenDetails = require('../../database/models/mrt_card_token_details.js');
const MstCardTokenDetails = require('../../database/models/mst_card_token_details.js');
const Order = require('../../database/models/order.js');
const OrderJourney = require('../../database/models/orderJourney.js');
const ReconTxn = require('../../database/models/reconMrtTransactions.js');
const ReconTxnLog = require('../../database/models/reconTxnLogs.js');
const RefundModel = require('../../database/models/refundModel');
const seamless_orders = require('../../database/models/seamlessOrder.js');
const status_codes = require('../../database/models/statusCode.js');
const StatusCode = require('../../database/models/statusCode.js');
const utrModel = require('../../database/models/utrModel.js');
const wallets = require('../../database/models/wallets.js');
const xlsCardDetails = require('../../database/models/xlsCardDetails.js');
const XlsPoints = require('../../database/models/xlsPoints.js');
const { reconItemSchema } = require('../../schema/reconTxn.js');
const axios = require('../../shared/axios/axiosLogger.js');
const { logType } = require('../../shared/loggers/types.js');
const { evaluateBin } = require('../../shared/utils/binEvaluator.js');
const { lookupBinRange } = require('../../shared/utils/binLookup.js');
const { validateCardScheme } = require('../../shared/utils/cardSchemeValidator.js');
const { AUD, decryptCheckoutPayload, encryptCheckoutPayload } = require('../../shared/utils/checkoutCrypto.js');
const { formatTimestamp } = require('../../shared/utils/common.js');
const { decryptLegacy } = require('../../shared/utils/encrypt.js');
const mail_check = require('../../shared/utils/imap/index.js');
const { isValidMongoId, decrypt, maskCardNumber, isValidStatusUpdate } = require('../../shared/utils/index.js');
const { extraLogger, compactAcquirerResult } = require('../../shared/utils/logger.js');
const { logRefundJourney, saveRefundJourney } = require('../../shared/utils/refundJourney.js');
const { formatZodErrors } = require('../../shared/utils/schema.js');
const extraLoggerTypes = require('../../types/enums/extraLogger.js');
const { HttpStatus, HttpStatusMessages } = require('../../types/enums/httpStatusCode.js');
const { StepStatus } = require('../../types/stepStatus.js');
const { Steps } = require('../payment/acquirers/acqNames.js');
const { AcquirerFactory } = require('../payment/acquirers/AcquirerFactory.js');
const { captureOrder } = require('../payment/service.js');
const { viewTypes } = require('../payment/types.js');
const {
	onPageVelocityCheck,
	analyzeRiskScore,
	trapBlockedRequest,
	validateMerchantCaptureRequest,
	// validateBinRangeRestriction, // legacy BIN path only
	// validateCardRestriction, // legacy BIN path only
	rule_engine,
	validate_token,
} = require('../payment/util.js');

const emails = [
	'krystian.kiernan@ifyourock.com',
	'osama.anselm@ifyourock.com',
	'legion.bart@ifyourock.com',
	'tamari.dinero@ifyourock.com',
	'firdavs.lavell@ifyourock.com',
	'jamelle.cypher@ifyourock.com',
	'codi.rachit@ifyourock.com',
	'daniyal.jayveon@ifyourock.com',
	'dallis.dash@ifyourock.com',
	'ravon.dagan@ifyourock.com',
	'tresean.zackari@ifyourock.com',
];
const fname = ['Sagar', 'Pawan', 'Praveen', 'Rohit', 'Renu', 'Sapana', 'Hiren', 'Darsh', 'Louis', 'Mark', 'Sam'];

const lname = ['G', 'S', 'A', 'R', 'U', 'P', 'H', 'D', 'L', 'M', 'Q'];
function getRandomIndex(array) {
	const randomBytes = crypto.randomBytes(1)[0]; // returns 0–255
	return randomBytes % array.length;
}
async function createPaymentIntent(payload) {
	let { data: body, ip, host, reqId, queryParameters, devicetype, useragent, xClientIpAddress } = payload;
	let order;
	try {
		const existingOrder = await Order.findOne({
			'merchant.id': body.merchant.id,
			merchant_order_token: body.merchant_order_token,
		}).lean();

		if (existingOrder) {
			return {
				response: {
					status: false,
					message: 'Duplicate request',
				},
				statusCode: HttpStatus.NOT_ACCEPTABLE,
				message: HttpStatusMessages[HttpStatus.NOT_ACCEPTABLE],
				data: { error: 'Duplicate Request' },
				order: {
					_id: existingOrder._id,
					merchant_order_token: existingOrder.merchant_order_token,
					merchant: {
						id: body.merchant.id,
						name: body.merchant.name,
						mid: body.merchant.mid,
					},
					status: existingOrder.status,
					message: existingOrder.message,
					amount: existingOrder.amount,
					currency: existingOrder.currency,
				},
				stepStatus: StepStatus.CREATE_DUPLICATE_ORDER,
			};
		}

		// Paying with a saved token: validate it now, before an order exists.
		// captureOrder() runs the same check, but by then the intent has already
		// returned a ref_link and the customer only finds out on the checkout
		// page. Gated on card_tokenization exactly as captureOrder() is, so this
		// rejects the intents that page would have rejected and no others.
		const tokenDetails = body.additional_info?.card_token_details;
		if (tokenDetails?.card_token && tokenDetails?.payflow_id) {
			const merchantTokenConfig = await Merchant.findById(body.merchant.id, { card_tokenization: 1 }).lean();
			if (merchantTokenConfig?.card_tokenization) {
				// All of cust_id + payflow_id + card_token + merchant must match one saved card.
				const tokenCheck = await validate_token(tokenDetails, body.merchant.mid, body.additional_info?.cust_id);
				if (!tokenCheck.status) {
					return {
						response: {
							status: false,
							message: tokenCheck.message,
						},
						statusCode: HttpStatus.BAD_REQUEST,
						message: HttpStatusMessages[HttpStatus.BAD_REQUEST],
						data: { error: tokenCheck.message },
						order: {
							merchant_order_token: body.merchant_order_token,
							merchant: {
								id: body.merchant.id,
								name: body.merchant.name,
								mid: body.merchant.mid,
							},
							amount: body.amount,
							curr_code: body.curr_code,
						},
						stepStatus: StepStatus.INVALID_REQUEST,
					};
				}
			}
		}

		body.whitelabel_name = await attachWhitelabelName(body.merchant.whitelabel_id);

		const requestCurrency = body.curr_code.toUpperCase();
		const baseCurrency = body.merchant.basecurrency?.toUpperCase();
		const platformCurrency = currencyConfig.code.toUpperCase();

		// Merchant base currency conversion
		body.base_currency =
			baseCurrency && baseCurrency !== requestCurrency
				? await convertCurrency({ from: baseCurrency, to: requestCurrency, amount: body.amount })
				: body.amount;

		// Platform currency conversion
		body.platform_currency =
			platformCurrency && platformCurrency !== requestCurrency
				? await convertCurrency({ from: platformCurrency, to: requestCurrency, amount: body.amount })
				: body.amount;

		// Delete `basecurrency` and `whitelabel_id` from the `merchant` object
		delete body.merchant.basecurrency;
		delete body.merchant.whitelabel_id;

		const encryptedData = await encryptData(body);
		// x_client_ip_address comes from the request header (validated in the controller), never from the body.
		order = await new Order({ ...encryptedData, x_client_ip_address: xClientIpAddress }).save();

		// VAC (Visa Alias Card) – resolve real card details via Juspay when fetch_card flag is set
		if (order.additional_info?.card_token?.flag === true) {
			// Flow error case 2: flag is true but card_alias token is missing → drop transaction
			if (!order.additional_info?.card_token?.card_alias) {
				await Order.findByIdAndUpdate(order._id, {
					status: 'FAIL',
					message: 'Card token details are required when fetch_card is true',
					supplier_message: 'VAC card lookup failed: card_details missing',
				});
				return {
					success: false,
					statusCode: HttpStatus.BAD_REQUEST,
					message: 'Card token details are required when fetch_card is true',
					response: { status: false, message: 'Card token details are required when fetch_card is true' },
					order,
					stepStatus: StepStatus.FAILED,
				};
			}

			// Flow error case 3: flag is true but cardholder name fields missing → drop transaction
			if (!order.additional_info.card_token.card_fname || !order.additional_info.card_token.card_lname) {
				await Order.findByIdAndUpdate(order._id, {
					status: 'FAIL',
					message: 'Cardholder name (card_fname and card_lname) is required when fetch_card is true',
					supplier_message: 'VAC order failed: card_fname or card_lname missing in card_token',
				});
				return {
					success: false,
					statusCode: HttpStatus.BAD_REQUEST,
					message: 'Cardholder name (card_fname and card_lname) is required when fetch_card is true',
					response: { status: false, message: 'Cardholder name is required when fetch_card is true' },
					order,
					stepStatus: StepStatus.FAILED,
				};
			}

			// Flow 1: fetch_card=true, card_details present → fetch real card via VAC, then restrict to card-only
			// Accept both boolean `true` and string `'true'` for backward compatibility
			if (
				order.additional_info.card_token.intentValidate === true ||
				order.additional_info.card_token.intentValidate === 'true'
			) {
				const vacResult = await getVacCardDetailsService({
					card_details: order.additional_info.card_token,
					requestId: reqId,
					mid: order.merchant.mid,
					merchantOrderToken: order.merchant_order_token,
					trans_id: order.trans_id,
				});

				// Flow error case 1: VAC API error / invalid token / unable to fetch card → drop transaction
				// if (!vacResult.success) {
				// 	await Order.findByIdAndUpdate(order._id, {
				// 		status: 'FAIL',
				// 		message: vacResult.message || 'Failed to retrieve card details from VAC',
				// 		supplier_message: vacResult.message || 'VAC card lookup failed',
				// 	});
				// 	return {
				// 		success: false,
				// 		statusCode: HttpStatus.BAD_REQUEST,
				// 		message: vacResult.message || 'Failed to retrieve card details from VAC',
				// 		response: { status: false, message: vacResult.message || 'Failed to retrieve card details from VAC' },
				// 		order,
				// 		stepStatus: StepStatus.FAILED,
				// 	};
				// }

				if (!vacResult.success) {
					await extraLogger(
						reqId,
						order,
						{
							message: vacResult.message || 'VAC card lookup failed',
							vac_data: vacResult.data || null,
						},
						'VAC card lookup failed in intent, falling back to manual card entry',
						logType.warn
					);
				}

				// Card details are NOT stored — only used transiently. The checkout page
				// must fetch live card details client-side via the VAC endpoint using
				// additional_info.card_details.card_alias (stored alias token, not card data).
			}
		}
		// Flow 2: fetch_card=false (or not set) → no VAC call, all payment options enabled as per acquirer

		/*
		 * Can be off-load to kafka later
		 * It is currently increasing the response time by 1 to 1.5 seconds
		 */
		const cust = {
			email: body.customer_email,
			phone: body.customer_mobile,
			first_name: body.customer_first_name || ' ',
			last_name: body.customer_last_name || ' ',
			merchant: body.merchant.id,
		};

		// Only create/update customer if EmailValidator is not V1
		if (body.additional_info?.EmailValidator !== 'V1') {
			try {
				await Customer.updateOne(cust, { $setOnInsert: cust }, { upsert: true });
			} catch (customerError) {
				console.error('Error creating/updating customer:', customerError);
				await extraLogger(
					reqId,
					order,
					{ error: JSON.stringify(customerError) },
					extraLoggerTypes.ERROR_UPDATING_CUSTOMER,
					logType.error
				);
			}
		}

		if (order.additional_info?.merchant_view_url || order.additional_info?.offerSummary) {
			const captureOrderResult = await captureOrder({ orderId: order._id, reqId, queryParameters, devicetype });
			if (!captureOrderResult.success) {
				await new OrderJourney({
					orderid: order._id,
					title: 'Intent Creation Failed',
					useragent: useragent || 'ua',
					ipaddress: ip,
					failure_reason: {
						source: 'OUR_END',
						code: null,
						message: 'Intent creation failed',
						action: null,
						step: 'INTENT_CREATION',
						raw: null,
					},
				}).save();
				return {
					success: false,
					statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
					message: HttpStatusMessages[HttpStatus.INTERNAL_SERVER_ERROR],
					response: { error: 'Something went wrong with create order!' },
					order: order,
					stepStatus: StepStatus.FAILED,
				};
			}
			return {
				response: await buildResponse(reqId, order, host, captureOrderResult),
				order: order,
				stepStatus: StepStatus.INTENT_CREATED,
			};
		}
		if (order.additional_info?.acq_ordid_flag) {
			const captureOrderResult = await captureOrder({ orderId: order._id, reqId });
			if (!captureOrderResult.success) {
				await new OrderJourney({
					orderid: order._id,
					title: 'Intent Creation Failed',
					useragent: useragent || 'ua',
					ipaddress: ip,
					failure_reason: {
						source: 'OUR_END',
						code: null,
						message: 'Intent creation failed',
						action: null,
						step: 'INTENT_CREATION',
						raw: null,
					},
				}).save();
				return {
					success: false,
					statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
					message: HttpStatusMessages[HttpStatus.INTERNAL_SERVER_ERROR],
					response: { error: 'Something went wrong with create order!' },
					order: order,
					stepStatus: StepStatus.FAILED,
				};
			}
			return { response: await buildResponse(reqId, order, host, captureOrderResult), order: order };
		}
		await new OrderJourney({
			orderid: order._id,
			title: 'Intent Creation Success',
			useragent: useragent || 'ua',
			ipaddress: ip,
		}).save();

		// Scenario 2 (merchant.scenario_2): charge the saved card here and return the payment result
		// instead of a redirect link. Returns null when Scenario 2 doesn't apply, in which case the
		// normal intent response (with ref_link) is returned unchanged.
		const plainOrder = typeof order?.toObject === 'function' ? order.toObject() : order;
		const scenario2 = await chargeScenario2Inline(plainOrder, reqId);
		if (scenario2) {
			const scenario2Update = { status: scenario2.status, message: scenario2.message };
			if (!scenario2.ok) {
				scenario2Update.failure_reason = {
					source: 'ACQUIRER',
					code: scenario2.failure_code || null,
					message: scenario2.message,
					step: 'SCENARIO2_INLINE_CHARGE',
					raw: null,
				};
			}
			await Order.updateOne({ _id: order._id }, scenario2Update);
			// Report the order's status exactly as stored, rather than echoing what we meant to set.
			const settledOrder = await Order.findById(order._id, { status: 1 }).lean();
			return {
				success: scenario2.ok,
				statusCode: scenario2.ok ? HttpStatus.OK : HttpStatus.BAD_GATEWAY,
				message: scenario2.message,
				response: {
					status: scenario2.ok,
					data: String(order._id),
					transaction_id: order.trans_id,
					message: scenario2.message,
					status_code: scenario2.ok ? 200 : 502,
					transaction_status: settledOrder?.status || scenario2.status,
					payment_status: scenario2.state || null,
					// Same payment-response endpoint the acquirer uses for its 3DS return/redirect.
					action_url: `${appUrl}/core/payment/response/${order._id}`,
					...(scenario2.ok ? {} : { error_code: scenario2.failure_code || null }),
				},
				order: order,
				stepStatus: scenario2.ok ? StepStatus.SEAMLESS_CREATED : StepStatus.SEAMLESS_FAILED,
			};
		}

		return { response: await buildResponse(reqId, order, host), order: order, stepStatus: StepStatus.INTENT_CREATED };
	} catch (error) {
		console.error('Error in createPaymentIntent:', error);
		if (order?._id) {
			await new OrderJourney({
				orderid: order._id,
				title: 'Intent Creation Failed',
				useragent: useragent || 'ua',
				ipaddress: ip,
				failure_reason: {
					source: 'OUR_END',
					code: error?.code || null,
					message: error?.message || 'Intent creation failed',
					action: null,
					step: 'INTENT_CREATION',
					raw: null,
				},
			}).save();
		}

		await extraLogger(
			reqId,
			{ merchant_order_token: body.merchantOrderToken, merchant: { mid: body.merchant.id } },
			{ error: JSON.stringify(error) },
			extraLoggerTypes.CREATE_INTENT_ERROR,
			logType.error
		);

		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: HttpStatusMessages[HttpStatus.INTERNAL_SERVER_ERROR],
			response: { error: 'Internal Server Error' },
			order: null,
			stepStatus: StepStatus.INTENT_AUTH_FAILED,
		};
	}
}

/**
 * Scenario 2 (merchant.scenario_2) — "direct debit / no-redirect" intent.
 *
 * The customer is never redirected to a payment page. The saved card is charged inside the same
 * /api/payment/intents call using the acquirer's stored token, and the payment result is returned
 * directly. Only a captured payment counts as success — anything else (notably AWAIT_3DS, which
 * cannot be completed without a browser) is reported as an error, because there is no redirect in
 * which the customer could finish the challenge.
 *
 * Only applies when the merchant has scenario_2 enabled, the order carries
 * additional_info.card_token_details, and the selected acquirer is seamless.
 *
 * @param {object} order - The created order (plain object)
 * @param {string} reqId - Request ID for tracking
 * @returns {Promise<object|null>} - Charge outcome, or null when Scenario 2 does not apply
 */
async function chargeScenario2Inline(order, reqId) {
	const tokenDetails = order.additional_info?.card_token_details;
	if (!tokenDetails?.card_token || !tokenDetails?.payflow_id) return null;
	// The caller must explicitly ask for a direct debit; without option "direct" the intent stays on
	// the normal redirect flow even for a scenario_2 merchant.
	if (tokenDetails.option !== 'direct') return null;

	const merchantInfo = await Merchant.findById(order.merchant.id).lean();
	// Gated on card_tokenization like the intent pre-check and the hosted page: with tokenization
	// off, saved tokens are never charged and the intent stays on the normal redirect flow.
	if (!merchantInfo?.card_tokenization || !merchantInfo?.scenario_2) return null;

	// is_step_direct: don't charge here — return the normal intent response (ref_link → /core/capture/:id)
	// so the saved card is charged through the Scenario 1 redirect flow (auto-submitted page).
	if (merchantInfo.is_step_direct) {
		console.log(
			`Scenario 2: is_step_direct enabled for order ${order._id} — returning capture link instead of inline charge`
		);
		await extraLogger(
			reqId,
			order,
			{ option: tokenDetails.option, is_step_direct: true, path: 'CAPTURE_LINK_REDIRECT' },
			'SCENARIO2_IS_STEP_DIRECT_REDIRECT'
		);
		return null;
	}

	// Resolve the card behind the PayFlow token (PAN/expiry/holder). CVV is never vaulted and is not
	// collected in this flow — acquirers that require one will decline, which surfaces as an error.
	const resolved = await processCardTokenPayment({
		card_token: tokenDetails.card_token,
		payflow_id: tokenDetails.payflow_id,
		cust_id: order.additional_info?.cust_id,
		merchant: { _id: order.merchant.id, mid: order.merchant.mid },
	});
	if (!resolved?.cardNumber) {
		return { ok: false, status: 'FAIL', message: 'Invalid or expired card token' };
	}

	const chargeOrder = {
		...order,
		payment_method_details: {
			type: 'CARD',
			card_details: {
				card_number: resolved.cardNumber,
				exp_date: resolved.cardExpiry,
				card_holder_name: resolved.cardHolderName,
			},
		},
	};

	// Select the acquirer exactly as the standard intent/capture flow does.
	const acquirerEntry = await rule_engine({ order: { ...chargeOrder }, merchantInfo });
	if (!acquirerEntry?.name) {
		return { ok: false, status: 'FAIL', message: 'No active acquirer available for this merchant' };
	}
	const acquirerDetails = await Acquirer.findById(acquirerEntry.name, {
		type: 1,
		code: 1,
		name: 1,
		status_mapping: 1,
	});
	const [acq, mode] = (acquirerDetails?.type ?? '').split('.');
	if (!acq || mode?.toUpperCase() !== 'SEAMLESS') {
		return { ok: false, status: 'FAIL', message: 'Scenario 2 requires a seamless acquirer' };
	}

	await Order.updateOne(
		{ _id: order._id },
		{
			acquirer_info: acquirerEntry.credential,
			acquirer_type: acquirerDetails.type,
			acquirer_id: acquirerEntry.name,
			acquirer_name: acquirerDetails?.code || acquirerDetails?.name || acquirerEntry.name,
		}
	);

	// N-Genius Max Token Amount: a direct debit has no page to fall back to for the CVV, so an amount
	// above the merchant's token limit is rejected before anything is charged. 0 = no limit.
	const maxTokenLimit = Number(merchantInfo.max_token_limit) || 0;
	if (acquirerDetails.type === 'ngeniusstandard.seamless' && maxTokenLimit && Number(order.amount) > maxTokenLimit) {
		return {
			ok: false,
			status: 'FAIL',
			failure_code: 'SCENARIO2_AMOUNT_EXCEEDS_TOKEN_LIMIT',
			message: `Amount exceeds the maximum allowed for token payments (limit ${maxTokenLimit})`,
		};
	}

	const client = AcquirerFactory.getClient(acq.toUpperCase(), 'SEAMLESS');
	const acquirerResponse = await client.createOrder(reqId, chargeOrder, merchantInfo, acquirerEntry.credential);
	if (!acquirerResponse?.success) {
		return {
			ok: false,
			status: 'FAIL',
			message:
				acquirerResponse?.message || acquirerResponse?.render_data?.errormsg || 'Failed to create order with acquirer',
		};
	}

	// createOrder only tells us the charge was accepted; ask the acquirer for the authoritative
	// state (this also persists the acquirer card token when one is returned).
	const freshOrder = await Order.findById(order._id).lean();
	const statusResult = await client.statusCheck(reqId, freshOrder, acquirerEntry.credential, {});
	const state = statusResult?.data?.status_code || null;

	// Map the acquirer's raw state to our order status the same way the rest of the flow does
	// (acquirer.status_mapping → status_codes.abbreviation), e.g. N-Genius PURCHASED → CAPTURED.
	let mappedStatus = null;
	const statusMapping = acquirerDetails?.status_mapping;
	if (state && Array.isArray(statusMapping)) {
		const mapped = statusMapping.find((entry) => entry.aqcode === state);
		if (mapped) {
			const dbStatus = await status_codes.findOne({ code: mapped.code });
			mappedStatus = dbStatus?.abbreviation || null;
		}
	}

	// Only a captured payment is a success. A one-stage PURCHASE settles as PURCHASED; two-stage
	// settles as CAPTURED after capture.
	const CAPTURED_STATES = ['PURCHASED', 'CAPTURED'];
	if (statusResult?.success && CAPTURED_STATES.includes(state)) {
		return {
			ok: true,
			status: mappedStatus || 'CAPTURED',
			state,
			message: 'Payment captured',
			acquirer_response: statusResult.data,
		};
	}

	// Not captured. AWAIT_3DS specifically means the payment is still pending at the acquirer and
	// would need a browser to finish — give it a distinct code so reconciliation can tell it apart
	// from a genuine decline.
	const is3ds = state === 'AWAIT_3DS';
	return {
		ok: false,
		status: 'FAIL',
		state,
		failure_code: is3ds ? 'SCENARIO2_3DS_REQUIRED' : 'SCENARIO2_NOT_CAPTURED',
		message: is3ds
			? 'Payment requires 3DS authentication, which cannot be completed without redirection'
			: statusResult?.data?.message || statusResult?.message || `Payment not captured (${state || 'unknown state'})`,
		acquirer_response: statusResult?.data || null,
	};
}

/**
 * Direct (server-to-server) seamless intent.
 *
 * The merchant sends the raw card details inside the intent request itself —
 * there is no hosted card-entry page and no card tokenization. We create the
 * order via the standard intent path, select the acquirer by the merchant's
 * rules + priority (same `rule_engine` selection as the normal intent/capture
 * flow), then charge that seamless acquirer S2S during the same call and return
 * the resulting redirect / 3DS render URL (`action_url`).
 *
 * Raw card data is held only in memory for the acquirer call and is never
 * persisted on the order (only the acquirer/credential/status fields are saved).
 *
 * @param {object} payload - { data, card_details, ip, host, reqId, queryParameters, devicetype }
 */
async function createDirectSeamlessIntent(payload) {
	const { data: body, card_details, ip, host, reqId, queryParameters, devicetype, xClientIpAddress } = payload;

	// 1) Create the order using the standard intent machinery (currency,
	//    encryption, customer save, fraud, duplicate check). card_details is
	//    intentionally NOT part of `body`, so it is never encrypted/persisted.
	const intentResult = await createPaymentIntent({
		data: body,
		ip,
		host,
		reqId,
		queryParameters,
		devicetype,
		xClientIpAddress,
	});
	if (!intentResult?.response?.status || !intentResult.order?._id) {
		return intentResult;
	}

	// createPaymentIntent returns the Mongoose document; convert to a plain
	// object so spreading (`{ ...order }`) actually copies the schema fields
	// (curr_code, amount, customer_*, …) for the acquirer call.
	const order = typeof intentResult.order?.toObject === 'function' ? intentResult.order.toObject() : intentResult.order;
	const initial_status = order.status;

	// 2) Resolve the card to charge. If a saved card token was supplied via
	//    additional_info.card_token_details (payflow_id + card_token), resolve the
	//    real PAN/expiry/holder from the vault — same mechanism as the standard
	//    intent flow (processCardTokenPayment). The CVV is never vaulted, so it
	//    is taken from the request's card_details.
	let effectiveCardDetails = card_details;
	const tokenDetails = order.additional_info?.card_token_details;
	if (tokenDetails?.card_token && tokenDetails?.payflow_id) {
		const resolved = await processCardTokenPayment({
			card_token: tokenDetails.card_token,
			payflow_id: tokenDetails.payflow_id,
			cust_id: order.additional_info?.cust_id,
			merchant: { _id: order.merchant.id, mid: order.merchant.mid },
		});
		// A blocked token is a deliberate merchant/risk action, not a lookup
		// failure — report it distinctly so the merchant can tell the two apart
		// and does not retry a card that will never work.
		if (resolved?.error === TOKEN_BLOCKED) {
			// AC 29: a blocked-token attempt must be logged. Carries the txn,
			// customer and merchant identifiers with no card data (AC 30).
			await extraLogger(
				reqId,
				order,
				{
					trans_id: order.trans_id,
					customer_id: order.additional_info?.cust_id,
					mid: order.merchant.mid,
					payflow_id: tokenDetails.payflow_id,
					reason: TOKEN_BLOCKED,
				},
				'BLOCKED_CARD_TOKEN_ATTEMPT',
				logType.error
			);

			await Order.findByIdAndUpdate(order._id, { status: 'FAIL', message: BLOCKED_TOKEN_API_ERROR });
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: BLOCKED_TOKEN_API_ERROR,
				response: {
					status: false,
					message: BLOCKED_TOKEN_API_ERROR,
					// Safe to surface to the cardholder — no token or card detail.
					display_message: BLOCKED_TOKEN_CUSTOMER_ERROR,
					order_status: 'FAIL',
				},
				order: { ...order, initial_status },
				stepStatus: StepStatus.FAILED,
			};
		}

		if (!resolved?.cardNumber) {
			await Order.findByIdAndUpdate(order._id, { status: 'FAIL', message: 'Invalid or expired card token' });
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Invalid or expired card token',
				response: { status: false, message: 'Invalid or expired card token', order_status: 'FAIL' },
				order: { ...order, initial_status },
				stepStatus: StepStatus.FAILED,
			};
		}
		effectiveCardDetails = {
			card_number: resolved.cardNumber,
			exp_date: resolved.cardExpiry,
			card_cvv: card_details?.card_cvv,
			card_holder_name: resolved.cardHolderName || card_details?.card_holder_name,
		};

		// Record which token this transaction charged.
		await linkTokenToOrder(order._id, resolved.mrtCardTokenId);
	}

	// Build the in-memory order carrying the card. Card data lives only here for
	// the acquirer call and is never persisted on the order.
	const chargeOrder = {
		...order,
		payment_method_details: { type: 'CARD', card_details: effectiveCardDetails },
	};

	// 3) Select the acquirer by the merchant's rules + priority — the same
	//    selection the standard intent/capture flow uses (rule_engine).
	const merchantInfo = await Merchant.findById(order.merchant.id).lean();
	const acquirerEntry = await rule_engine({ order: { ...chargeOrder }, merchantInfo });

	if (!acquirerEntry || !acquirerEntry.name) {
		await Order.findByIdAndUpdate(order._id, {
			status: 'FAIL',
			message: 'No active acquirer available for this merchant',
		});
		return {
			success: false,
			statusCode: HttpStatus.BAD_REQUEST,
			message: 'No active acquirer available for this merchant',
			response: { status: false, message: 'No active acquirer available for this merchant', order_status: 'FAIL' },
			order: { ...order, initial_status },
			stepStatus: StepStatus.ACQ_NOT_FOUND,
		};
	}

	const acquirerDetails = await Acquirer.findById(acquirerEntry.name, {
		type: 1,
		code: 1,
		name: 1,
		status_mapping: 1,
	});

	const [acq, mode] = (acquirerDetails?.type ?? '').split('.');
	if (!acq || !mode) {
		await Order.findByIdAndUpdate(order._id, { status: 'FAIL', message: 'Invalid acquirer type format' });
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: 'Invalid acquirer type format',
			response: { status: false, message: 'Invalid acquirer type format', order_status: 'FAIL' },
			order: { ...order, initial_status },
			stepStatus: StepStatus.ACQ_TYPE_INVALID,
		};
	}

	// The direct (card-in-request) flow is server-to-server seamless only.
	if (mode.toUpperCase() !== 'SEAMLESS') {
		const msg = `Selected acquirer (${acquirerDetails.type}) is not seamless; direct card flow requires a seamless acquirer`;
		await Order.findByIdAndUpdate(order._id, { status: 'FAIL', message: msg });
		return {
			success: false,
			statusCode: HttpStatus.BAD_REQUEST,
			message: msg,
			response: { status: false, message: msg, order_status: 'FAIL' },
			order: { ...order, initial_status },
			stepStatus: StepStatus.ACQ_MODE_INVALID,
		};
	}

	// 4) Charge the selected acquirer seamless S2S.
	const client = AcquirerFactory.getClient(acq.toUpperCase(), 'SEAMLESS');
	const acquirerResponse = await client.createOrder(reqId, chargeOrder, merchantInfo, acquirerEntry.credential);

	if (!acquirerResponse?.success) {
		const failMsg =
			acquirerResponse?.message ||
			acquirerResponse?.render_data?.message ||
			acquirerResponse?.render_data?.errormsg ||
			'Failed to create order with acquirer';
		await Order.updateOne({ _id: order._id }, { status: 'FAIL', message: failMsg });
		return {
			success: true,
			statusCode: HttpStatus.BAD_GATEWAY,
			message: HttpStatusMessages[HttpStatus.BAD_GATEWAY],
			response: {
				status: true,
				data: String(order._id),
				transaction_id: order.trans_id,
				message: failMsg,
				status_code: 200,
				order_status: 'FAIL',
				action_url: order.fail_url,
				acquirer_response: acquirerResponse,
			},
			data: { action_url: order.fail_url, message: failMsg, acquirer_response: acquirerResponse },
			order: { ...order, initial_status },
			stepStatus: StepStatus.SEAMLESS_FAILED,
		};
	}

	// 5) Resolve the acquirer's actual state → internal order status + message.
	//    The state lives in different places depending on the response shape:
	//    top-level for redirect-style acquirers; nested in render_data for
	//    render-style acquirers (e.g. N-Genius 3DS / frictionless).
	const isRender = acquirerResponse.render_type === 'render';
	const acquirerState =
		acquirerResponse.status ??
		acquirerResponse.render_data?.form_fields?.result?.data?.state ??
		acquirerResponse.state ??
		null;

	let mappedStatus = null;
	let mappedMessage = null;
	const statusMapping = acquirerDetails?.status_mapping;
	if (acquirerState && Array.isArray(statusMapping) && statusMapping.length > 0) {
		const mapped = statusMapping.find((entry) => entry.aqcode === acquirerState);
		if (mapped) {
			const dbStatus = await status_codes.findOne({ code: mapped.code });
			if (dbStatus) {
				mappedStatus = dbStatus.abbreviation;
				mappedMessage = dbStatus.message;
			}
		}
	}

	const SUCCESS_STATUSES = ['CAPTURED', 'AUTHORIZED', 'SUCCESS'];
	const FAIL_STATUSES = ['FAIL', 'DECLINED', 'CANCEL', 'REJECT', 'TIMEOUT', 'CANCELLED_BY_USER'];

	// When the state can't be mapped, the payment is still in flight: in-progress
	// (3DS pending) for render-style, PENDING for redirect-style.
	const orderStatus = mappedStatus || (isRender ? 'INPROGRESS' : 'PENDING');
	const orderMessage = mappedMessage || 'Order created';

	// NB: do NOT set acquirer_transaction_id for render-style clients (e.g.
	// N-Genius) — they write it (orderReference) inside createOrder and
	// overwriting it would break the post-3DS status check. Redirect-style
	// acquirers return it in the response, so set it there.
	const acquirerContext = {
		acquirer_info: acquirerEntry.credential,
		acquirer_type: acquirerDetails.type,
		acquirer_id: acquirerEntry.name,
		acquirer_name: acquirerDetails?.code || acquirerDetails?.name || acquirerEntry.name,
	};
	const orderUpdate = { status: orderStatus, message: orderMessage, ...acquirerContext };
	if (!isRender) {
		orderUpdate.acquirer_transaction_id = acquirerResponse?.acquirer_transaction_id || '';
	}

	// Persist the seamless order payload (mirrors the host-page flow's reshape
	// for render-style 3DS acquirers).
	let sapayflowload = acquirerResponse;
	if (
		isRender &&
		(acquirerResponse.render_data?.form_fields?.acquirer_type === 'myo.nonseamless' ||
			acquirerResponse.acquirer_type === 'THEMAP_NSL' ||
			acquirerResponse.acquirer_type === 'MYO_NSL' ||
			acquirerResponse.acquirer_type === 'NGENIUS_SL' ||
			acquirerResponse.acquirer_type === 'NGENIUSSTANDARD_SL' ||
			acquirerResponse.acquirer_type === 'HYPERPAY_SL' ||
			acquirerResponse.acquirer_type === 'CCAVENUE_SL' ||
			acquirerResponse.acquirer_type === 'AIRWALLEX_SL' ||
			acquirerResponse.acquirer_type === 'ccavenue.seamless')
	) {
		sapayflowload = {
			success: true,
			render_type: viewTypes.RENDER,
			type: acquirerResponse.render_data.view_name,
			action_url: acquirerResponse.render_data.action_url,
			form: acquirerResponse.render_data.form_fields,
			method: acquirerResponse.render_data.method || 'post',
		};
	}

	// 6) Route the customer based on the resolved order status:
	//    - terminal success → merchant success_url
	//    - terminal failure → merchant fail_url
	//    - further action pending → the acquirer's 3DS render page (render-style)
	//      or redirect URL (redirect-style)
	const isTerminal = SUCCESS_STATUSES.includes(orderStatus) || FAIL_STATUSES.includes(orderStatus);
	let action_url;
	if (SUCCESS_STATUSES.includes(orderStatus)) {
		action_url = order.success_url;
	} else if (FAIL_STATUSES.includes(orderStatus)) {
		action_url = order.fail_url;
	} else if (isRender) {
		action_url = `${appUrl}/api/payment/seamless-render/${order._id}`;
	} else {
		action_url = acquirerResponse.action_url || `${appUrl}/core/payment/response/${order._id}`;
	}

	// Persist the order update and (only when the customer still has to be sent to
	// a render/redirect page) the seamless_orders payload — in parallel. For a
	// terminal result there is no render page to read it, so skip that write.
	const writes = [Order.findByIdAndUpdate(order._id, orderUpdate, { new: true, lean: true })];
	if (!isTerminal) {
		sapayflowload.order_id = order._id;
		writes.push(new seamless_orders(sapayflowload).save());
	}
	const [updatedOrder] = await Promise.all(writes);

	return {
		success: true,
		statusCode: HttpStatus.OK,
		message: HttpStatusMessages[HttpStatus.OK],
		response: {
			status: true,
			data: String(order._id),
			transaction_id: order.trans_id,
			message: orderMessage,
			status_code: 200,
			order_status: orderStatus,
			action_url,
			acquirer_response: acquirerResponse,
		},
		data: { action_url, acquirer_response: acquirerResponse },
		order: { ...updatedOrder, initial_status },
		stepStatus: StepStatus.SEAMLESS_CREATED,
	};
}

async function checkPaymentStatus(payload) {
	//NOSONAR
	const { identifier, verifySupplier, reqId, mid, merchantId, skipRateLimit, onLimitSkipped } = payload;
	try {
		let statusResponse = {};
		let originalOrderId;

		// Step 1: Validate Input
		if (!identifier) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: HttpStatusMessages[HttpStatus.BAD_REQUEST],
				data: { error: "'identifier' parameter is required" },
				order: null,
				stepStatus: StepStatus.IDENTIFIER_REQ,
			};
		}
		const isMongoId = isValidMongoId(identifier);

		let order = null;

		//  step:1,

		const step1 = await Order.findOne(
			{
				$and: [
					{
						$or: [isMongoId ? { _id: identifier } : { trans_id: identifier }, { merchant_order_token: identifier }],
					},
				],
			},
			{
				merchant: 1,
			}
		).lean();

		if (!step1) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: HttpStatusMessages[HttpStatus.NOT_FOUND],
				data: {
					error: 'Order not found',
				},
				order: {
					_id: identifier,
					merchant_order_token: identifier,
					trans_id: identifier,
				},
				stepStatus: StepStatus.ORDER_NOT_FOUND,
			};
		}

		if (step1.merchant?.mid) {
			order = await Order.findOne({
				$and: [
					{
						$or: [isMongoId ? { _id: identifier } : { trans_id: identifier }, { merchant_order_token: identifier }],
					},
					{
						'merchant.mid': mid,
					},
				],
			}).lean();
		} else {
			order = await Order.findOne({
				$and: [
					{
						$or: [isMongoId ? { _id: identifier } : { trans_id: identifier }, { merchant_order_token: identifier }],
					},
					{
						'merchant.id': merchantId instanceof mongoose.Types.ObjectId ? merchantId.toString() : String(merchantId),
					},
				],
			}).lean();
		}

		if (!order) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: HttpStatusMessages[HttpStatus.NOT_FOUND],
				data: {
					status: 'NOT_FOUND',
					message: 'Transaction Not Found',
				},
				order: {
					_id: identifier,
					merchant_order_token: identifier,
					trans_id: identifier,
				},
				stepStatus: StepStatus.ORDER_NOT_FOUND,
			};
		}

		const initial_status = order.status;

		originalOrderId = order.merchant_order_token;

		// Step 2.5: Enforce per-transaction status check rate limit (a merchant with skipRateLimit set is not blocked,
		// but the count below still runs and the skipped call is reported through onLimitSkipped)
		const statusCheckLimit = config.statusCheckLimit;

		// Increment status check count unconditionally so we can track how far past the limit we are.
		// This lets call limit+1 still produce a Kibana log (first exceeded), while limit+2 onwards are silenced.
		const updatedOrder = await Order.findByIdAndUpdate(order._id, { $inc: { status_check_count: 1 } }, { new: true });
		const currentCount = updatedOrder?.status_check_count ?? order.status_check_count + 1;

		const { blocked, skipped } = evaluateStatusCheckLimit({
			count: currentCount,
			limit: statusCheckLimit,
			skipRateLimit,
		});
		if (blocked) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: HttpStatusMessages[HttpStatus.BAD_REQUEST],
				data: { error: 'Status check limit has been reached for this transaction' },
				order: { ...order, initial_status, status_check_count: currentCount },
				stepStatus: StepStatus.STATUS_CHECK_LIMIT_EXCEEDED,
			};
		}
		if (skipped) {
			try {
				onLimitSkipped?.(currentCount);
			} catch {
				// Logging only: a fault in the callback must not stop the status check.
			}
		}

		// Step 3: For certain acquirers, force verifySupplier = true
		const triggerAcquirerTypes = [
			'POST_FORM_RAZORPAY',
			'RAZORPAY_NONSEAMLESS',
			'juspay.seamless',
			'WORLDLINE_NONSEAMLESS',
			'TEZJET_NONSEAMLESS',
			'URBANLEDGER_NSL',
			'TELR_NONSEAMLESS',
			'NETAUTHORIZE_NONSEAMLESS',
			// CCAvenue's redirect payload is a browser-POSTed AES blob with no MAC, so
			// the merchant status API must re-read state from orderStatusTracker rather
			// than trust it — same reasoning as RAZORPAY_NONSEAMLESS above.
			//
			// BOTH spellings are listed on purpose. `order.acquirer_type` is copied from
			// `Acquirer.type`, a free-form admin-configured string, and this list already
			// mixes conventions ('juspay.seamless' dotted vs 'RAZORPAY_NONSEAMLESS'
			// upper). CCAvenue is provisioned as 'ccavenue.nonseamless' — matching only
			// the upper form silently disabled the force-verify entirely.
			'ccavenue.nonseamless',
			'CCAVENUE_NONSEAMLESS',
		];
		const shouldVerifySupplier = verifySupplier || triggerAcquirerTypes.includes(order.acquirer_type);

		// Step 4: Handle parent order if exists
		const parentOrder = await Order.findOne({ parent_token: order._id }).sort({ _id: -1 }).limit(1);
		if (parentOrder) order = parentOrder;

		//  NEW: Add integration_response logic like old flow
		let acquirers_info = null;
		let acquirerResponse = {};

		// calling xls points model:
		let xlsPointsData = await XlsPoints.findOne({ orderId: order._id }).lean();

		// add if condition for shouldVerifySupplier
		if (shouldVerifySupplier) {
			acquirers_info = await Acquirer.findById(order.acquirer_id, {
				type: 1,
				services: 1,
				name: 1,
				code: 1,
				credential: 1,
				status_mapping: 1,
			});

			if (!acquirers_info) {
				const payload = await buildStatusResponse(order, order.status, 'order is initiated into the portal');
				return {
					success: false,
					statusCode: HttpStatus.NOT_FOUND,
					message: HttpStatusMessages[HttpStatus.NOT_FOUND],
					data: payload,
					order: { ...order, initial_status },
					stepStatus: StepStatus.ORDER_ID_INVALID,
				};
			}

			if (!acquirers_info.type || !acquirers_info.code) {
				return {
					success: false,
					statusCode: HttpStatus.NOT_FOUND,
					message: HttpStatusMessages[HttpStatus.NOT_FOUND],
					data: { message: `Acquirer details for ${order.acquirer_id} not found or invalid type/code.` },
					order: { ...order, initial_status },
					stepStatus: StepStatus.ACQ_DETAILS_MISSING,
				};
			}

			if (!acquirers_info.credential) {
				return {
					success: false,
					statusCode: HttpStatus.NOT_FOUND,
					message: HttpStatusMessages[HttpStatus.NOT_FOUND],
					data: { message: `Credentials not found for acquirer ${acquirers_info.name} (${order.acquirer_id}).` },
					order: { ...order, initial_status },
					stepStatus: StepStatus.ACQ_CRED_MISSING,
				};
			}

			const [acq, mode] = (acquirers_info?.type ?? '').split('.');
			if (!acq || !mode) {
				return {
					success: false,
					statusCode: HttpStatus.BAD_REQUEST,
					message: HttpStatusMessages[HttpStatus.BAD_REQUEST],
					data: { message: `Invalid acquirer type format for ${acquirers_info.name}: ${acquirers_info.type}.` },
					order: { ...order, initial_status },
					stepStatus: StepStatus.ACQ_TYPE_INVALID,
				};
			}

			const formattedMode = mode.toUpperCase();
			if (!['SEAMLESS', 'NONSEAMLESS'].includes(formattedMode)) {
				return {
					success: false,
					statusCode: HttpStatus.BAD_REQUEST,
					message: HttpStatusMessages[HttpStatus.BAD_REQUEST],
					data: { message: `Invalid mode for acquirer ${acquirers_info.name}: ${formattedMode}.` },
					order: { ...order, initial_status },
					stepStatus: StepStatus.ACQ_MODE_INVALID,
				};
			}
			// Step 5: Call Acquirer Factory if supplier verification is needed

			const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);
			// Check if refund exists for this transaction
			const existingRefund = await RefundModel.findOne({ trans_id: order.trans_id });
			const refundCheck = !!existingRefund;

			// Pass the original order object, merchantInfo, and acquirer's credentials.
			//
			// `order.acquirer_info` is a SNAPSHOT of the acquirer credential taken when the
			// order was created, so a credential field added to the acquirer afterwards
			// (e.g. CCAvenue's STATUS_URL, which selects the merchant-API host) never
			// reaches an existing order and the status call silently addresses the wrong
			// endpoint — or none at all.
			//
			// The snapshot still takes precedence, so behaviour is unchanged for every
			// field it already carries: the live record only fills in what the snapshot
			// is missing. That keeps orders pinned to the credentials they were charged
			// with while letting newly-added configuration take effect.
			const effectiveCredential = { ...(acquirers_info.credential || {}), ...(order.acquirer_info || {}) };
			acquirerResponse = await client.statusCheck(
				reqId,
				{ ...order, refundCheck, xlsPointsData, _callerSource: 'STATUS_OR_WEBHOOK' },
				effectiveCredential,
				undefined,
				['INPROGRESS', 'PENDING'].includes(order.status)
			);
			await extraLogger(
				reqId,
				order,
				compactAcquirerResult(acquirerResponse),
				`ACQUIRER_${(acq.toUpperCase(), formattedMode)}RESPONSE_STATUS_CHECK`
			);

			// calling xls points model:
			xlsPointsData = await XlsPoints.findOne({ orderId: order._id }).lean();

			if (acquirerResponse) {
				const statusMapping = acquirers_info?.status_mapping;
				const statusCode = acquirerResponse?.data?.status_code;

				if (Array.isArray(statusMapping) && statusMapping.length > 0 && statusCode !== undefined) {
					const mappedStatus = acquirers_info.status_mapping.find(
						(entry) => entry.aqcode === acquirerResponse.data.status_code
					);
					if (mappedStatus) {
						let dbStatus = await status_codes.findOne({ code: mappedStatus.code });
						// Acquirers whose status_mapping has no partial-refund code (Juspay) flag a
						// refund that left an amount on the order; don't report it as fully refunded.
						// An order already REFUNDED is final and never goes back to partial.
						if (
							dbStatus?.abbreviation === 'REFUNDED' &&
							acquirerResponse.data.is_partial_refund === true &&
							order.status !== 'REFUNDED'
						) {
							dbStatus = (await status_codes.findOne({ abbreviation: 'PARTIAL_REFUNDED' })) || {
								...dbStatus.toObject(),
								abbreviation: 'PARTIAL_REFUNDED',
							};
						}
						if (dbStatus) {
							const newStatus = dbStatus.abbreviation;

							if (isValidStatusUpdate(order.status, newStatus)) {
								order.status = newStatus;
								order.message = dbStatus.message;
								order.supplier_message = acquirerResponse.data.message;
								order.gateway = acquirerResponse?.payment_gateway_response?.gateway || '';

								const statusUpdatePayload = {
									status: order.status,
									message: order.message,
									supplier_message: order.supplier_message,
									gateway: order.gateway,
								};

								// If the acquirer returned a payment-level GID (e.g. PayGlocal returns
								// the real gl_a... GID in the status response, distinct from the gl_o-
								// order ID stored at createOrder time), persist it so that refunds can
								// use the correct transaction identifier.
								const paymentGid = acquirerResponse.data?.acquirer_transaction_id;
								if (paymentGid && paymentGid !== order.acquirer_transaction_id && !paymentGid.startsWith('gl_o-')) {
									statusUpdatePayload.acquirer_transaction_id = paymentGid;
									order.acquirer_transaction_id = paymentGid; // keep in-memory copy in sync
								}

								// Persist failure_reason only when the acquirer actually returned failure
								// details. This avoids false writes for AUTHORIZED, REFUNDED, CANCELLED etc.
								// Preserve any existing specific failure_reason (e.g. from redemption).
								const hasAcquirerFailureDetails = !!(
									acquirerResponse.data?.failure_source ||
									acquirerResponse.data?.failure_code ||
									acquirerResponse.data?.failure_message
								);
								if (hasAcquirerFailureDetails) {
									const existingFailureReason = order.failure_reason;
									const hasSpecificFailureReason =
										existingFailureReason?.step && existingFailureReason.step !== 'PAYMENT_RESPONSE';
									if (!hasSpecificFailureReason) {
										statusUpdatePayload.failure_reason = {
											source: acquirerResponse.data.failure_source || 'ACQUIRER',
											code: acquirerResponse.data.failure_code || acquirerResponse.data?.status_code || null,
											message: acquirerResponse.data.failure_message || acquirerResponse.data?.message || null,
											action: acquirerResponse.data?.failure_action || null,
											step: acquirerResponse.data?.failure_step || 'STATUS_CHECK',
											raw: null,
										};
									}
								}

								// If the payment has now reached a terminal success state, clear any stale
								// failure_reason that may have been persisted during a transient intermediate
								// state (e.g. AWAIT_3DS for NGenius, or any acquirer pending state).
								const TERMINAL_SUCCESS_ABBREVIATIONS = new Set(['CAPTURED', 'PURCHASED', 'AUTHORIZED', 'AUTHORISED']);
								const orderUpdateOperation = { $set: statusUpdatePayload };
								if (
									!hasAcquirerFailureDetails &&
									TERMINAL_SUCCESS_ABBREVIATIONS.has(newStatus) &&
									order.failure_reason
								) {
									orderUpdateOperation.$unset = { failure_reason: '' };
								}

								await Order.updateOne({ _id: order._id }, orderUpdateOperation);
							} else {
								console.warn(
									`Invalid status update attempt for order ${order._id}: ${order.status} -> ${newStatus}. Status update blocked.`
								);
							}
						}
					}
				}

				// The acquirer's own response is surfaced whether or not its status code
				// matched a status_mapping row. It used to be set inside `if (mappedStatus)`,
				// so a code with no mapping row returned NO integration_response at all —
				// withholding the raw acquirer payload in exactly the case where it is the
				// only way to see what the acquirer actually said. Mapping the status and
				// reporting the response are separate concerns.
				if (acquirerResponse.data) {
					if (!statusResponse.payment_details?.type) {
						statusResponse.payment_details = {
							type:
								acquirerResponse.data.payment_method ||
								acquirerResponse.data.payment_gateway_response?.payment_details?.type ||
								acquirerResponse.data.payment_type ||
								'UNKNOWN',
						};
					}

					const { redemption_details, ...rest } = acquirerResponse.data;
					statusResponse.redemption_details = redemption_details;
					statusResponse.integration_response = rest;
					statusResponse.payment_gateway_response = acquirerResponse.data.payment_gateway_response;
					if (mode.toLocaleLowerCase() === 'nonseamless') {
						if (acquirerResponse?.data?.payment_type) {
							statusResponse.payment_details = {
								type:
									acquirerResponse.data.payment_gateway_response?.payment_details?.type ||
									acquirerResponse.data.payment_type,
							};
						}
					}
				}
			}
		}
		const dbStatus = await status_codes.findOne({ abbreviation: order.status });
		const built = await buildStatusResponse(order, dbStatus);
		statusResponse = { ...built, ...statusResponse };
		if (built.payment_details && statusResponse.payment_details?.type === 'UNKNOWN') {
			statusResponse.payment_details = built.payment_details;
		}

		// payment_reference_id and authorizationCode must be returned whether or not the
		// supplier was verified. On the verify path the acquirer block above replaces
		// payment_details with `{ type }`, and the spread merge lets that win over
		// `built.payment_details`, which silently dropped both. Re-attach them here. The
		// order's stored values are the source of truth (same as the non-verify path);
		// the live acquirer response is only a fallback when nothing is stored yet.
		// payment_reference_id is always present ('' when unknown); authorizationCode is
		// only added when a value exists, matching buildStatusResponse.
		const liveAcquirerRef = acquirerResponse?.data?.acquirer_transaction_id;
		const liveAuthCode = acquirerResponse?.data?.authorizationCode;
		const authorizationCode = built.payment_details?.authorizationCode || (liveAuthCode ? String(liveAuthCode) : '');
		statusResponse.payment_details = {
			...statusResponse.payment_details,
			payment_reference_id:
				built.payment_details?.payment_reference_id || (liveAcquirerRef ? String(liveAcquirerRef) : ''),
			...(authorizationCode && { authorizationCode }),
		};
		// Stored card brand (order.card_details.card_type) wins over the acquirer-reported type.
		if (order.card_details?.card_bin) {
			if (order.card_details.card_type) statusResponse.payment_details.type = order.card_details.card_type;
			statusResponse.payment_details.card_bin = order.card_details.card_bin;
		}

		if (
			order.payment_type ||
			(acquirerResponse.data?.payment_method_type && statusResponse.payment_method_type === 'automatic')
		) {
			statusResponse.payment_method_type = order.payment_type || acquirerResponse.data.payment_method_type;
		}

		if (order.additional_info) {
			statusResponse.additional_info = order.additional_info;
		}

		if (xlsPointsData) {
			console.log('XLS Points Data found for order:', xlsPointsData);
			// Vouchers from a live acquirer check win; otherwise what the payment callback stored
			const liveVouchers = acquirerResponse?.data?.reward_details?.voucher_info;
			statusResponse.redemption_details = {
				points: xlsPointsData.points ?? 0,
				used: xlsPointsData.used ?? 0,
				ratio: xlsPointsData.ratio ?? 0,
				IsRedeem: xlsPointsData.IsRedeem ?? false,
				IsRedeemProcessing: xlsPointsData.IsRedeemProcessing ?? false,
				IsCancel: xlsPointsData.IsCancel ?? false,
				refId: xlsPointsData.refId ?? '',
				entityid: xlsPointsData.entityid ?? '',
				numberofpointsredeemed: xlsPointsData.numberofpointsredeemed ?? 0,
				pointValue: xlsPointsData.pointValue ?? 0,
				conversionType: xlsPointsData.conversionType ?? '',
				destination: xlsPointsData.destination ?? '',
				isPointConversion: xlsPointsData.isPointConversion ?? false,
				cancel_points: xlsPointsData.cancel_points ?? 0,
				remaining_cancel_points: xlsPointsData.remaining_cancel_points ?? null,
				voucher_info:
					Array.isArray(liveVouchers) && liveVouchers.length > 0 ? liveVouchers : (xlsPointsData.voucher_info ?? []),
			};

			if (xlsPointsData?.IsRedeem) {
				// Round to 2 decimal places to avoid floating-point precision issues
				const prevAmount = Math.round((order.prev_amount / 100) * 100) / 100;
				const pointValue = Math.round(statusResponse.redemption_details.pointValue * 100) / 100;
				const afterRedeemAmount = Math.round((prevAmount - pointValue) * 100) / 100;
				statusResponse.afterRedeemAmount = afterRedeemAmount <= 0 ? 0 : afterRedeemAmount;
			}
		}

		statusResponse.orderId = originalOrderId;
		return {
			success: true,
			statusCode: HttpStatus.OK,
			message: HttpStatusMessages[HttpStatus.OK],
			data: statusResponse,
			order,
			stepStatus: StepStatus.CHECK_DONE,
		};
	} catch (error) {
		await extraLogger(
			reqId,
			{ _id: identifier, trans_id: identifier, merchant_order_token: identifier },
			{ error: JSON.stringify(error) },
			extraLoggerTypes.STATUS_CHECK_FAILED,
			logType.error
		);
		console.error('Error in checkPaymentStatus service:', error);
		return {
			success: false,
			statusCode: 502,
			data: { status: 'NOT_FOUND', message: 'Transaction Not Found' },
			stepStatus: StepStatus.SEAMLESS_FAILED,
		};
	}
}

/**
 * Audit row for a vault write — VP-3320 AC 26 (creation auditable) and AC 27
 * (retrieval/reuse logged).
 *
 * Card details are masked and the token value is never recorded, per AC 24 and
 * AC 30. A failure to audit must not fail the vaulting.
 */
async function writeVaultAudit({ order, mrtCard, maskCardDetails, action }) {
	try {
		await CardTokenAudit.create({
			payflow_id: mrtCard.payflow_id || String(mrtCard._id),
			MID: order.merchant.mid,
			customer_id: mrtCard.customer_id,
			reference_id: order.trans_id,
			enc_req: '',
			enc_resp: '',
			req: { source: 'CHECKOUT', action, order_id: String(order._id), trans_id: order.trans_id },
			resp: { status: true, action, card_details: maskCardDetails },
		});
	} catch (auditError) {
		console.error('Error writing card vault audit:', auditError.message);
	}
}

/**
 * Record which vault token was used on this order (VP-3320 traceability:
 * "maintain complete traceability between Customer, Card, Merchant and Token").
 *
 * Stores mrt_card_token_details._id so an order resolves to its token directly,
 * without going through xls_card_details. Called on every path where a token is
 * touched — freshly created, reused for the same customer, shared with a new
 * customer, or simply used to pay — so the field always answers "which token did
 * this transaction use?".
 *
 * The value is always mrt_card_token_details._id, never payflow_id. On the paths
 * that pay with a saved token the id comes from the resolved document rather
 * than the caller-supplied payflow_id in additional_info, so it cannot be shaped
 * by request input.
 *
 * Never throws: a failed link must not fail an otherwise successful payment.
 */
async function linkTokenToOrder(orderId, mrtCardTokenId) {
	try {
		if (!orderId || !mrtCardTokenId) {
			return;
		}
		await Order.updateOne({ _id: orderId }, { $set: { mrt_card_token_id: String(mrtCardTokenId) } });
	} catch (linkError) {
		console.error('Error linking card token to order:', linkError.message);
	}
}

/**
 * The customer id a token is created under in the intent flow:
 * additional_info.cust_id only. There is no customer_email fallback — a token
 * is always tied to the cust_id that must be sent again to use it.
 *
 * Returns undefined when no cust_id was sent (the card is then not vaulted).
 */
function getVaultCustomerId(order) {
	return order?.additional_info?.cust_id || undefined;
}

const TOKEN_CREATION_DISABLED = 'Card tokenization is disabled for this merchant';

/**
 * Whether PayFlow may create card tokens for this merchant: only when
 * merchant.use_token_config is true.
 */
function isTokenCreationEnabled(merchantInfo) {
	return merchantInfo?.use_token_config === true;
}

/**
 * Vault the card used on an in-flight transaction — VP-3320 scenarios 1 to 6.
 *
 * The row is created pending (`is_deleted: true` by schema default) and only
 * becomes usable once processPaymentResponse() commits it on CAPTURED, so a
 * failed payment never yields a usable token (AC 36-39).
 *
 * Token scope follows the ticket's relationship table: the `card_token` VALUE is
 * shared per (card, merchant), while a row is kept per (customer, card, merchant)
 * so Customer -> Card -> Merchant -> Token traceability is preserved.
 *
 *   CUST001 | Merchant A | Card X | TOKEN-A
 *   CUST002 | Merchant A | Card X | TOKEN-A   <- same value reused (AC 12, AC 13)
 *   CUST001 | Merchant B | Card X | TOKEN-B   <- merchant-scoped (AC 8)
 *
 * Never logs card data or token values (AC 24, AC 30). Never throws: a
 * tokenization failure must not fail an otherwise successful payment (AC 34).
 *
 * @returns {Promise<{ mrtCard: object, action: string } | null>}
 */
async function vaultCardForOrder({ order, merchantInfo, cardHolder, cardNumber, cardExpiry, points, reqId }) {
	try {
		if (!isTokenCreationEnabled(merchantInfo)) {
			await extraLogger(
				reqId,
				order,
				{ trans_id: order?.trans_id, mid: order?.merchant?.mid, reason: 'merchant.use_token_config is not true' },
				'CARD_VAULT_SKIPPED',
				logType.info
			);
			return null;
		}

		const customerId = getVaultCustomerId(order);

		// Preconditions. Report which one failed rather than returning silently —
		// a card that should have been vaulted and wasn't is otherwise invisible,
		// and aes_salt in particular is missing on merchants that have not been
		// onboarded for tokenization.
		const missing = [];
		if (!cardNumber) missing.push('card_number');
		if (!customerId) missing.push('additional_info.cust_id');
		if (!merchantInfo?.aes_salt) missing.push('merchant.aes_salt');
		if (missing.length) {
			await extraLogger(
				reqId,
				order,
				{ trans_id: order?.trans_id, mid: order?.merchant?.mid, missing },
				'CARD_VAULT_SKIPPED',
				logType.info
			);
			return null;
		}

		const mid = order.merchant.mid;

		// Card identification: a secure fingerprint, never the raw PAN, is what
		// recognises the same card across customers and merchants.
		const configKeys = await config_settings.find();
		const configCipher = crypto.createCipheriv(
			'aes-256-gcm',
			config.payflow_aes_key,
			configKeys[0].Card_token_AES256_algo_salt
		);
		let cardHash = configCipher.update(cardNumber, 'utf8', 'hex');
		cardHash += configCipher.final('hex');

		const cardDetails = `${cardHolder} | ${cardNumber} | ${cardExpiry}`;
		const maskCardDetails = await getMaskCardDetails(cardDetails);

		const cipher = crypto.createCipheriv(
			'aes-256-gcm',
			Buffer.from(config.merchant_aes_key, 'hex'),
			Buffer.from(merchantInfo.aes_salt, 'hex')
		);
		let encryptedCardDetails = cipher.update(cardDetails, 'utf8', 'hex');
		encryptedCardDetails += cipher.final('hex');

		// The card itself — one row per physical card, shared platform-wide.
		let mstCard = await MstCardTokenDetails.findOne({ card_hash: cardHash });
		if (!mstCard) {
			mstCard = await MstCardTokenDetails.create({
				mask_card_details: maskCardDetails,
				enc_card_details: encryptedCardDetails,
				card_hash: cardHash,
			});
		}

		// Scenario 2 — same customer, same card, same merchant. Reuse the row;
		// do not create a duplicate (AC 6, AC 7).
		const existingForCustomer = await MrtCardTokenDetails.findOne({
			card_id: mstCard._id,
			MID: mid,
			customer_id: customerId,
		});

		if (existingForCustomer) {
			// reference_id is deliberately left untouched: it records the reference
			// this token was created against, and overwriting it on every reuse
			// would destroy that link. The per-transaction association is carried
			// by the xlsCardDetails row written below instead.
			const update = { updated_at: new Date() };
			if (points !== undefined) {
				update.points = points;
			}
			await MrtCardTokenDetails.updateOne({ _id: existingForCustomer._id }, { $set: update });
			await xlsCardDetails({
				orderId: order._id,
				trans_id: order.trans_id,
				payflow_id: existingForCustomer.payflow_id,
			}).save();
			await linkTokenToOrder(order._id, existingForCustomer._id);
			await writeVaultAudit({ order, mrtCard: existingForCustomer, maskCardDetails, action: 'TOKEN_REUSED' });
			return { mrtCard: existingForCustomer, action: 'TOKEN_REUSED' };
		}

		// Scenarios 1, 3, 4, 5 and 6 — no row yet for this (customer, card,
		// merchant). Mint a fresh token.
		//
		// Tokens are customer-specific: a different customer on the same card and
		// merchant gets its own token value, never a copy of another customer's.
		// This is the customer-scoped option AC 14 allows, and it keeps both
		// halves of the charging credential (payflow_id + card_token) unique per
		// customer rather than only one. The card relationship is still shared —
		// every row points at the same mstCard._id — so the fingerprint continues
		// to identify the card across customers and merchants (AC 10).
		const cardToken = generateAlphanumericKey();

		const mrtCard = await MrtCardTokenDetails.create({
			customer_id: customerId,
			reference_id: order.trans_id,
			MID: mid,
			card_token: cardToken,
			card_id: mstCard._id,
			is_blocked: mstCard.is_blocked,
			...(points !== undefined ? { points } : {}),
		});

		await xlsCardDetails({
			orderId: order._id,
			trans_id: order.trans_id,
			payflow_id: mrtCard.payflow_id,
		}).save();

		const action = 'TOKEN_CREATED';
		await linkTokenToOrder(order._id, mrtCard._id);
		await writeVaultAudit({ order, mrtCard, maskCardDetails, action });
		return { mrtCard, action };
	} catch (error) {
		// AC 34 / FR 5: tokenization failure must not fail an otherwise
		// successful payment. Log and move on.
		console.error('Error vaulting card for order:', error.message);
		await extraLogger(reqId, order, { error: error.message }, 'CARD_VAULT_FAILED', logType.error);
		return null;
	}
}

async function createSeamlessPayment(body, orderId, reqId, req) {
	//NOSONAR
	const decryptedData = decryptCheckoutPayload(body.payload, {
		aud: AUD.PAYMENT_SEAMLESS,
		tid: orderId,
		requestId: reqId,
	});

	// assign payment_method_type from tabTitle
	const tabSelection = decryptedData.tabTitle || '';
	let payment_method_type = '';
	switch (decryptedData.tabTitle) {
		case 'Plus Points':
			payment_method_type = 'Points';
			break;
		case 'Card':
			payment_method_type = 'CARD';
			break;
		case 'Plus Points + Card': {
			// If user selected Points + Card tab but didn't redeem any points, treat as CARD only
			const pointsUsed = decryptedData.pointRedeemption?.usedPoints;
			if (pointsUsed && pointsUsed > 0) {
				payment_method_type = 'Points + CARD';
			} else {
				payment_method_type = 'CARD';
			}
			break;
		}
		case 'EPP':
			payment_method_type = 'EMI';
			break;
		default:
			payment_method_type = '';
	}

	// You can now use payment_method_type as needed below

	await utrModel.create({
		...decryptedData,
		orderId,
		savedAt: new Date(),
		requestId: reqId,
	});

	// Step 1: Validate Input
	if (!orderId) {
		return {
			success: false,
			statusCode: HttpStatus.BAD_REQUEST,
			message: HttpStatusMessages[HttpStatus.BAD_REQUEST],
			data: { error: "'orderId' parameter is required" },
			order: null,
			stepStatus: StepStatus.ORDER_MISSING_INFO,
		};
	}

	// Step 2: Fetch order using identifier
	const isMongoId = isValidMongoId(orderId);

	if (!isMongoId) {
		return {
			success: false,
			statusCode: HttpStatus.BAD_REQUEST,
			message: HttpStatusMessages[HttpStatus.BAD_REQUEST],
			data: { error: "'orderId' is not a valid MongoDB ObjectId" },
			order: null,
			stepStatus: StepStatus.ORDER_ID_INVALID,
		};
	}

	let order = await Order.findOne({
		_id: orderId,
	}).lean();

	if (!order) {
		return {
			success: false,
			statusCode: HttpStatus.NOT_FOUND,
			message: HttpStatusMessages[HttpStatus.NOT_FOUND],
			data: { message: 'Transaction Not Found' },
			order: {
				_id: orderId,
			},
			stepStatus: StepStatus.ORDER_NOT_FOUND,
		};
	}

	const merchantInfo = await Merchant.findById(order.merchant.id).lean();

	if (!merchantInfo) {
		return {
			success: false,
			statusCode: HttpStatus.NOT_FOUND,
			message: HttpStatusMessages[HttpStatus.NOT_FOUND],
			data: { message: 'Merchant Not Found' },
			order: { ...order, initial_status },
			stepStatus: StepStatus.MERCHANT_NOT_FOUND,
		};
	}

	// Log user's payment intent at the moment they click Pay — captures tab selection,
	// points/cash breakdown, balance, ratio, and conversion type for Kibana traceability.
	const pr = decryptedData.pointRedeemption;
	// For point-to-point specific fields: prefer values from the decrypted payload (sent by JS),
	// fall back to order.additional_info.point_conversion_details when null/undefined.
	const pcd = order?.additional_info?.point_conversion_details;

	// convertedDestinationPoints is only sent by the JS for point-to-point flows.
	// For point-to-cash, calculate it here: floor(usedPoints * conversion_ratio).
	// Falls back to pr value if already present (point-to-point case).
	const _conversionRatio =
		pr?.aed_conversion_ratio ?? pcd?.destination?.point_aed_ratio ?? pcd?.destination?.conversion_ratio ?? null;
	// convertedDestinationPoints is only meaningful for point-to-point flows
	// (source points → destination partner points). For POINT_TO_CASH the equivalent
	// is already captured as pointValue. Calculate only when isPointToPoint is true.
	const _isPointToPoint = pr?.isPointToPoint ?? false;
	const _convertedDestinationPoints =
		pr?.convertedDestinationPoints != null
			? pr.convertedDestinationPoints
			: _isPointToPoint && pr?.usedPoints != null && _conversionRatio != null
				? Math.floor(pr.usedPoints * _conversionRatio)
				: null;
	await extraLogger(
		reqId,
		{
			_id: order._id,
			trans_id: order.trans_id,
			merchant_order_token: order.merchant_order_token,
			merchant: { mid: order.merchant?.mid, name: order.merchant?.name },
			amount: order.amount,
		},
		{
			selectedTab: decryptedData.tabTitle || 'N/A',
			paymentMethodType: payment_method_type || 'N/A',
			conversionType: decryptedData.conversionType || 'N/A',
			// Points details — present only when user selected Points or Points+Card tab
			pointsBalance: pr?.points ?? null,
			pointsUsed: pr?.usedPoints ?? null,
			pointsRatio: pr?.multiplier ?? null,
			pointValue: decryptedData.pointValue ?? null,
			// Cash amount charged to card (in minor units as sent to acquirer)
			cashAmountMinor: pr?.amount ?? null,
			// Original order amount before points deduction
			actualOrderAmount: pr?.actualAmount ?? order.amount,
			// Point-to-point specific — prefer payload, fall back to order.additional_info
			isPointToPoint: _isPointToPoint,
			convertedDestinationPoints: _convertedDestinationPoints,
			sourceCurrency: pr?.sourceCurrency ?? pcd?.source?.currency ?? null,
			destinationCurrency: pr?.destinationCurrency ?? pcd?.destination?.currency ?? null,
			aedConversionRatio: pr?.aed_conversion_ratio ?? pcd?.destination?.point_aed_ratio ?? null,
			partnerLandingCostRatio: pr?.partner_landing_cost_ratio ?? pcd?.destination?.partner_landing_cost_ratio ?? null,
			// Extra context always available from order
			sourcePointsName: pcd?.source?.name ?? null,
			destinationName: pcd?.destination?.name ?? null,
			destinationType: pcd?.destination?.type ?? null,
			conversionRatio: pcd?.destination?.conversion_ratio ?? null,
		},
		'NGENIUS_SL_PAY_CLICKED — user initiated payment'
	);

	if (decryptedData.pointRedeemption) {
		const xlsPointsData = {
			orderId: order._id,
			points: decryptedData.pointRedeemption.points,
			used: decryptedData.pointRedeemption.usedPoints,
			ratio: decryptedData.pointRedeemption.multiplier,
			IsRedeem: decryptedData.pointRedeemption.IsRedeem ?? false,
			IsCancel: decryptedData.pointRedeemption.IsCancel ?? false,
			entityid: decryptedData.pointRedeemption.entityid || '',
			pointValue: decryptedData.pointValue || 0,
			conversionType: decryptedData.conversionType || '',
			isPointConversion: decryptedData.order?.additional_info?.is_point_conversion ?? false,
			destination: {
				...decryptedData.order?.additional_info?.point_conversion_details?.destination,
				partner_landing_cost_ratio: decryptedData.pointRedeemption.partner_landing_cost_ratio || null,
				point_aed_ratio: decryptedData.pointRedeemption.aed_conversion_ratio || null,
			},
		};

		const isPointToCash = decryptedData.order?.additional_info?.point_conversion_details?.destination?.type === 'cash';

		if (isPointToCash) {
			await Promise.all([
				XlsPoints.create(xlsPointsData),
				Order.findByIdAndUpdate(order._id, {
					prev_amount: order.amount,
					amount: decryptedData.pointRedeemption.amount,
					payment_type: payment_method_type !== '' ? payment_method_type : decryptedData.conversionType,
					tabSelection: tabSelection,
				}),
			]);
		} else {
			await Promise.all([
				XlsPoints.create(xlsPointsData),
				Order.findByIdAndUpdate(order._id, {
					amount: decryptedData.pointRedeemption.amount,
					payment_type: payment_method_type !== '' ? payment_method_type : decryptedData.conversionType,
					tabSelection: tabSelection,
				}),
			]);
		}
		if (getVaultCustomerId(order) && decryptedData?.payment_method !== 'easy-payment') {
			// VP-3320: vault the card used on this transaction. The row is written
			// pending (is_deleted: true) and only becomes usable once the payment
			// reaches CAPTURED - see processPaymentResponse().
			await vaultCardForOrder({
				order,
				merchantInfo,
				cardHolder: decryptedData.cardHolder,
				cardNumber: decryptedData.cardNumber,
				cardExpiry: decryptedData.cardExpiry,
				points: decryptedData.pointRedeemption.points - decryptedData.pointRedeemption.usedPoints,
				reqId,
			});
		}
	} else if (getVaultCustomerId(order)) {
		// Same vaulting for the standard (non-points) N-Genius seamless flow.
		await vaultCardForOrder({
			order,
			merchantInfo,
			cardHolder: decryptedData.cardHolder,
			cardNumber: decryptedData.cardNumber,
			cardExpiry: decryptedData.cardExpiry,
			reqId,
		});
	}

	//save payment__method_type in order
	if (payment_method_type) {
		await Order.findByIdAndUpdate(order._id, {
			payment_type: payment_method_type,
			tabSelection: tabSelection,
		});
	}

	if (decryptedData.cardTokenEnabled) {
		let cardToken = {
			card_token: order.additional_info?.card_token_details?.card_token,
			merchant: decryptedData.merchant,
			payflow_id: order.additional_info?.card_token_details?.payflow_id,
			cust_id: order.additional_info?.cust_id,
		};
		let cardDetails = await processCardTokenPayment(cardToken);
		decryptedData.cardNumber = cardDetails.cardNumber;
		decryptedData.cardExpiry = cardDetails.cardExpiry;
		decryptedData.cardHolder = cardDetails.cardHolderName;

		// Paying WITH a saved token still counts as using it, so the order records
		// which token was charged.
		if (cardDetails.cardNumber) {
			await linkTokenToOrder(order._id, cardDetails.mrtCardTokenId);
		}
	}

	const initial_status = order.status;

	const temp_order = {
		status: 'PENDING',
		payment_method_details: {
			type: decryptedData.payType ?? (decryptedData.payment_method === 'easy-payment' ? 'EMI' : ''),
			card_details: {
				card_type: decryptedData.cardType,
				mask_card_number: maskCardNumber(decryptedData.cardNumber),
				card_holder_name: decryptedData.cardHolder,
				enc_card: decryptedData.enc_card,
			},
			provider: decryptedData?.payment_method_details?.wallet_method || '',
			mobile_no: decryptedData.mobile_no ? decryptedData.mobile_no : '',
		},
		billing_details: {
			address: {
				city: '',
				country: '',
				line1: '',
				line2: '',
				postal_code: '',
				state: '',
			},
			email: order.customer_email || '',
			name: order.customer_first_name + ' ' + order.customer_last_name,
			phone: order.customer_mobile || '',
		},
		coupon_code: '',
		telr_token: undefined,
	};

	order = await Order.findByIdAndUpdate(order._id, temp_order, { new: true, lean: true });
	temp_order.payment_method_details.card_details = {
		...temp_order.payment_method_details.card_details,
		card_number: decryptedData.cardNumber,
		exp_date: decryptedData.cardExpiry,
		card_cvv: decryptedData.cardCvv,
		enc_card: decryptedData.enc_card,
	};

	const acquirer = merchantInfo.acquirers.find(
		(acquirer) => acquirer.name === (decryptedData.acquirer._id || decryptedData.acquirer.name)
	);

	const acquirerData = await Acquirer.findById(decryptedData.acquirer._id || decryptedData.acquirer.name, {
		code: 1,
		name: 1,
	}).lean();

	await Order.updateOne(
		{ _id: order._id },
		{
			acquirer_info: acquirer.credential,
			acquirer_type: acquirer.type,
			acquirer_id: acquirer.name,
			acquirer_name: acquirerData.name || acquirerData.code || acquirer.type || acquirer.name,
		}
	);

	if (!acquirer) {
		return {
			success: false,
			statusCode: HttpStatus.NOT_FOUND,
			message: HttpStatusMessages[HttpStatus.NOT_FOUND],
			data: {
				message: 'The order has been created in PayFlow but has not yet been processed by the core/capture system.',
			},
			order: { ...order, initial_status },
			stepStatus: StepStatus.ACQ_NOT_FOUND,
		};
	}

	if (!decryptedData.acquirer.type) {
		return {
			success: false,
			statusCode: HttpStatus.NOT_FOUND,
			message: HttpStatusMessages[HttpStatus.NOT_FOUND],
			data: { message: `Acquirer details for ${decryptedData.acquirer._id} not found or invalid type/code.` },
			order: { ...order, initial_status },
			stepStatus: StepStatus.ACQ_DETAILS_MISSING,
		};
	}

	if (!acquirer.credential) {
		return {
			success: false,
			statusCode: HttpStatus.NOT_FOUND,
			message: HttpStatusMessages[HttpStatus.NOT_FOUND],
			data: {
				message: `Credentials not found for acquirer ${decryptedData.acquirer.name} (${decryptedData.acquirer._id}).`,
			},
			order: { ...order, initial_status },
			stepStatus: StepStatus.ACQ_CRED_MISSING,
		};
	}
	const [acq, mode] = decryptedData.acquirer.type.split('.');
	if (!acq || !mode) {
		return {
			success: false,
			statusCode: HttpStatus.BAD_REQUEST,
			message: HttpStatusMessages[HttpStatus.BAD_REQUEST],
			data: {
				message: `Invalid acquirer type format for ${decryptedData.acquirer.name}: ${decryptedData.acquirer.type}.`,
			},
			order: { ...order, initial_status },
			stepStatus: StepStatus.ACQ_TYPE_INVALID,
		};
	}

	const formattedMode = mode.toUpperCase();
	if (!['SEAMLESS', 'NONSEAMLESS'].includes(formattedMode)) {
		return {
			success: false,
			statusCode: HttpStatus.BAD_REQUEST,
			message: HttpStatusMessages[HttpStatus.BAD_REQUEST],
			data: { message: `Invalid mode for acquirer ${decryptedData.acquirer.name}: ${formattedMode}.` },
			order: { ...order, initial_status },
			stepStatus: StepStatus.ACQ_MODE_INVALID,
		};
	}

	//step 6:Risk Analysis
	const orderRiskScore = await analyzeRiskScore(order, req);

	if (orderRiskScore) {
		// Update velocity score in the order
		await Order.findByIdAndUpdate(order._id, { velocity_score: orderRiskScore }, { new: true });
	}

	// validate permanent block request
	let parmanentBlockRequest = await trapBlockedRequest(order, req);

	if (!parmanentBlockRequest.status) {
		await Order.findByIdAndUpdate(order._id, {
			status: 'FAIL',
			message: parmanentBlockRequest.message,
			supplier_message: parmanentBlockRequest.message,
		});
		return {
			success: false,
			statusCode: HttpStatus.BAD_REQUEST,
			render_type: 'render',
			render_data: {
				errormsg: 'User Request is Blocked',
				view_name: 'error',
			},
			message: 'User Request is Blocked',
			order: order,
			stepStatus: StepStatus.BLOCK_REQUEST,
		};
	}

	// validate merchant velocity
	let validate_merchant_velocity = await validateMerchantCaptureRequest(order, req, decryptedData, merchantInfo);
	if (!validate_merchant_velocity.status) {
		await Order.findByIdAndUpdate(order._id, {
			status: 'FAIL',
			message: validate_merchant_velocity.message,
			supplier_message: validate_merchant_velocity.message,
		});
		return {
			success: true,
			statusCode: HttpStatus.BAD_REQUEST,
			data: {
				action_url: '',
				message: validate_merchant_velocity?.message || 'Failed to create order with acquirer',
				details: validate_merchant_velocity?.message || '',
			},
			message: validate_merchant_velocity?.message || 'User Request is Blocked',
			order: order,
			stepStatus: StepStatus.BLOCK_REQUEST,
		};
	}

	// BIN Lookup — informational, fire-and-forget, must not block acquirer
	if (decryptedData.cardNumber) {
		const binResult = lookupBinRange(decryptedData.cardNumber, merchantInfo?.monitoring?.restrictbinrange);
		if (binResult.matched) {
			Order.findByIdAndUpdate(order._id, { mrt_card_bin: binResult.entry }).catch((err) => {
				extraLogger(
					reqId,
					order,
					{ error: String(err), orderId: String(order._id) },
					extraLoggerTypes.MRT_CARD_BIN_PERSIST_ERROR,
					logType.error
				);
			});
		}
	}

	// Step 5: Call Acquirer Factory if supplier verification is needed

	const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);

	// Pass the original order object, merchantInfo, and acquirer's credentials
	//pass req.header for ip and user-agent append to reqId and pass to createOrder
	const userAgent = req.headers['user-agent'] || '';
	const ipAddress = req.headers['x-forwarded-for'] || req.connection.remoteAddress;

	//append in order
	order.userAgent = userAgent;
	order.ipAddress = ipAddress;
	if (decryptedData?.payment_method === 'easy-payment' && decryptedData.acquirer.type === 'urbanledger.nonseamless') {
		order.amount = Number(order.amount / 100); //For UL EMI
	}

	// Route to createSamsungPayOrder when payload signals a Samsung Pay payment.
	// Apple Pay is now handled entirely by HyperPay's Copy & Pay widget (no S2S token here).
	let acquirerResponse;
	if (decryptedData?.payment_method === 'SAMSUNGPAY' && decryptedData?.samsung_pay?.token) {
		// Merge Samsung Pay-specific details into the order
		const samsungPayOrderData = {
			...order,
			...temp_order,
			lang: decryptedData.lang,
			payment_method_details: {
				...temp_order.payment_method_details,
				...(decryptedData.payment_method_details || {}),
			},
		};
		acquirerResponse = await client.createSamsungPayOrder(
			reqId,
			samsungPayOrderData,
			merchantInfo,
			acquirer.credential,
			decryptedData.samsung_pay
		);
	} else {
		acquirerResponse = await client.createOrder(
			reqId,
			{ ...order, ...temp_order, lang: decryptedData.lang },
			merchantInfo,
			acquirer.credential
		);
	}

	if (!acquirerResponse?.success) {
		const failMsg = acquirerResponse?.message || 'Failed to create order with acquirer';
		const failUpdate = { status: 'FAIL', message: failMsg };
		// Only (re)write failure_reason when the acquirer returned flat classification
		// fields on its response. Acquirers that persist a richer failure_reason
		// directly (via Order.updateOne inside createOrder, including code/action/raw)
		// return no flat fields — don't clobber that specific write with generic defaults.
		const hasFlatFailure = !!(
			acquirerResponse?.failure_source ||
			acquirerResponse?.failure_code ||
			acquirerResponse?.failure_message
		);
		if (hasFlatFailure) {
			failUpdate.failure_reason = {
				source: acquirerResponse.failure_source || 'ACQUIRER',
				code: acquirerResponse.failure_code || null,
				message: acquirerResponse.failure_message || failMsg,
				action: acquirerResponse.failure_action || null,
				step: acquirerResponse.failure_step || 'CREATE_ORDER',
				raw: null,
			};
		}
		await Order.updateOne({ _id: order._id }, failUpdate);
		return {
			success: true,
			statusCode: HttpStatus.BAD_GATEWAY,
			message: HttpStatusMessages[HttpStatus.BAD_GATEWAY],
			data: {
				action_url: order.fail_url,
				message: failMsg,
				details: acquirerResponse?.message || '',
			},
			order: { ...order, initial_status },
			stepStatus: StepStatus.SEAMLESS_FAILED,
		};
	}
	let acquirerDetails = {};
	if (acquirerResponse?.status || acquirerResponse?.success) {
		order.acquirer_id = decryptedData.acquirer._id || decryptedData.acquirer.name;
		acquirerDetails = await Acquirer.findById(order.acquirer_id, {
			status_mapping: 1,
			code: 1,
			name: 1,
		});
		const statusMapping = acquirerDetails.status_mapping;
		if (Array.isArray(statusMapping) && statusMapping.length > 0) {
			const mappedStatus = statusMapping.find((entry) => entry.aqcode === acquirerResponse.status);
			if (mappedStatus) {
				const dbStatus = await status_codes.findOne({ code: mappedStatus.code });
				if (dbStatus) {
					status = dbStatus.abbreviation;
				}
			}
		}
	}
	if (acquirerResponse.render_type === 'render') {
		if (
			acquirerResponse.render_data?.form_fields?.acquirer_type === 'myo.nonseamless' ||
			acquirerResponse.acquirer_type === 'THEMAP_NSL' ||
			acquirerResponse.acquirer_type === 'MYO_NSL' ||
			acquirerResponse.acquirer_type === 'NGENIUS_SL' ||
			acquirerResponse.acquirer_type === 'NGENIUSSTANDARD_SL' ||
			acquirerResponse.acquirer_type === 'HYPERPAY_SL' ||
			acquirerResponse.acquirer_type === 'CCAVENUE_SL' ||
			acquirerResponse.acquirer_type === 'AIRWALLEX_SL'
		) {
			acquirerResponse = {
				success: true,
				render_type: viewTypes.RENDER,
				type: acquirerResponse.render_data.view_name,
				action_url: acquirerResponse.render_data.action_url,
				form: acquirerResponse.render_data.form_fields,
				method: acquirerResponse.render_data.method || 'post',
			};
		}
		order = await Order.findByIdAndUpdate(
			order._id,
			{
				status: 'INPROGRESS', // Update status to INPROGRESS after creating the order
				acquirer_info: acquirer.credential,
				acquirer_type: decryptedData.acquirer.type,
				acquirer_id: decryptedData.acquirer._id || decryptedData.acquirer.name,
				acquirer_name: acquirerDetails.name || acquirerDetails.code || decryptedData.acquirer.name,
			},
			{ new: true, lean: true }
		);

		acquirerResponse.order_id = order._id;

		await new seamless_orders(acquirerResponse).save();

		return {
			success: true,
			statusCode: HttpStatus.OK,
			message: HttpStatusMessages[HttpStatus.OK],
			data: {
				action_url: `${appUrl}/api/payment/seamless-render/${order._id}`,
			},
			order: { ...order, initial_status },
			stepStatus: StepStatus.SEAMLESS_CREATED,
		};
	}

	let status = 'PENDING';

	order = await Order.findByIdAndUpdate(
		order._id,
		{
			status: status, // Update status to PENDING after creating the order
			acquirer_info: acquirer.credential,
			acquirer_type: decryptedData.acquirer.type,
			acquirer_id: decryptedData.acquirer._id || decryptedData.acquirer.name,
			acquirer_transaction_id: acquirerResponse?.acquirer_transaction_id || '',
			acquirer_name: acquirerDetails.code || decryptedData.acquirer.name,
		},
		{ new: true, lean: true }
	);

	if (decryptedData?.payment_method === 'easy-payment' && acquirerResponse?.acquirer_type === 'URBANLEDGER_NSL') {
		return {
			success: true,
			statusCode: HttpStatus.OK,
			message: HttpStatusMessages[HttpStatus.OK],
			data: {
				action_url: acquirerResponse.actionUrl || `${process.env.APP_URL}/core/payment/response/${order._id}`,
			},
			order: { ...order, initial_status },
			stepStatus: StepStatus.SEAMLESS_CREATED,
		};
	}

	return {
		success: true,
		statusCode: HttpStatus.OK,
		message: HttpStatusMessages[HttpStatus.OK],
		data: {
			action_url: acquirerResponse.action_url || `${process.env.APP_URL}/core/payment/response/${order._id}`,
			// Pass through 3DS metadata so the frontend can open an iframe
			// instead of navigating away. Set by acquirer when redirect is a 3DS challenge.
			...(acquirerResponse.is3DS && {
				is3DS: true,
				callbackUrl: acquirerResponse.callbackUrl,
			}),
		},
		order: { ...order, initial_status },
		stepStatus: StepStatus.SEAMLESS_CREATED,
	};
}

async function getOffersFromService(orderId, mid, body, reqId) {
	try {
		const { order, acquirerInfo, credential, offerApiTrigger } = await getOrderAndAcquirerInfo(orderId, mid, body);

		if (order?.error || acquirerInfo?.error || credential?.error) {
			return order?.error || acquirerInfo?.error || credential?.error;
		}

		const validationResult = validateAcquirerConfiguration(acquirerInfo, order);
		if (validationResult.error) {
			return validationResult.error;
		}

		const { acq, formattedMode } = validationResult;
		const client = AcquirerFactory.getClient(acq, formattedMode);

		if (typeof client.offers !== 'function') {
			return {
				success: false,
				statusCode: HttpStatus.NOT_IMPLEMENTED,
				message: 'Method Not Implemented',
				data: { message: `Offers not supported for acquirer: ${acquirerInfo.name}` },
				order: order,
			};
		}

		const offerResponse = await client.offers(reqId, body, credential, offerApiTrigger);
		return handleOfferResponse(offerResponse, order);
	} catch (error) {
		console.error('Error in getOffersFromService:', error);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: HttpStatusMessages[HttpStatus.INTERNAL_SERVER_ERROR],
			data: { error: 'Internal server error while fetching offers' },
			order: null,
		};
	}
}

async function handleOrderBasedOffers(orderId) {
	const order = await Order.findOne({ trans_id: orderId }).lean();

	if (!order) {
		return {
			error: {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: HttpStatusMessages[HttpStatus.NOT_FOUND],
				data: { message: 'Order not found' },
				order: null,
			},
		};
	}

	const acquirerInfo = await Acquirer.findById(order.acquirer_id, {
		type: 1,
		services: 1,
		name: 1,
		code: 1,
		credential: 1,
		status_mapping: 1,
	});

	if (!acquirerInfo) {
		return {
			error: {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: HttpStatusMessages[HttpStatus.NOT_FOUND],
				data: {
					message: 'The order has been created in PayFlow but has not yet been processed by the core/capture system.',
				},
				order: order,
			},
		};
	}

	return {
		order,
		acquirerInfo,
		credential: order.acquirer_info,
		offerApiTrigger: false,
	};
}

async function handleMerchantBasedOffers(mid, body) {
	const merchantInfo = await Merchant.findOne({ mid }, { acquirers: 1, offer_api_trigger: 1 }).lean();

	if (!merchantInfo) {
		return {
			error: {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: HttpStatusMessages[HttpStatus.NOT_FOUND],
				data: { message: 'Merchant not found' },
				order: null,
			},
		};
	}

	const activeAcquirer = merchantInfo.acquirers.find((acq) => acq.status === true);
	if (!activeAcquirer) {
		return {
			error: {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: HttpStatusMessages[HttpStatus.NOT_FOUND],
				data: { message: 'No active acquirer found for merchant' },
				order: null,
			},
		};
	}

	const acquirerInfo = await Acquirer.findById(activeAcquirer.name, {
		type: 1,
		services: 1,
		name: 1,
		code: 1,
		credential: 1,
		status_mapping: 1,
	});

	if (!acquirerInfo) {
		return {
			error: {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: HttpStatusMessages[HttpStatus.NOT_FOUND],
				data: { message: 'Acquirer details not found' },
				order: null,
			},
		};
	}

	if (!activeAcquirer.credential) {
		return {
			error: {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: HttpStatusMessages[HttpStatus.NOT_FOUND],
				data: { message: `Credentials not found for acquirer ${acquirerInfo.name} (${activeAcquirer.name}).` },
				order: null,
			},
		};
	}

	body.mid = mid;
	body.agg_id = activeAcquirer.name;

	return {
		order: null,
		acquirerInfo,
		credential: activeAcquirer.credential,
		offerApiTrigger: merchantInfo.offer_api_trigger || false,
	};
}

function handleOfferResponse(offerResponse, order) {
	if (offerResponse.status || offerResponse.success) {
		return {
			success: true,
			statusCode: HttpStatus.OK,
			message: HttpStatusMessages[HttpStatus.OK],
			data: {
				status: true,
				offer_detail: offerResponse.data || [],
			},
			order: order,
		};
	} else {
		return {
			success: false,
			statusCode: HttpStatus.NOT_FOUND,
			message: HttpStatusMessages[HttpStatus.NOT_FOUND],
			data: {
				status: false,
				message: offerResponse.message || 'Offers not found',
			},
			order: order,
		};
	}
}

async function validateOffer(orderId, mid, body, reqId) {
	try {
		const { order, acquirerInfo, credential, offerApiTrigger, error } = await getOrderAndAcquirerInfo(
			orderId,
			mid,
			body
		);

		if (error) {
			return error;
		}

		const validationResult = validateAcquirerConfiguration(acquirerInfo, order);
		if (validationResult.error) {
			return validationResult.error;
		}

		const { acq, formattedMode } = validationResult;
		const client = AcquirerFactory.getClient(acq, formattedMode);

		if (typeof client.validateOffers !== 'function') {
			return {
				success: false,
				statusCode: HttpStatus.NOT_IMPLEMENTED,
				message: 'Method Not Implemented',
				data: { message: `Offer validation not supported for acquirer: ${acquirerInfo.name}` },
				order: order,
			};
		}

		const validationResponse = await client.validateOffers(reqId, body, credential, offerApiTrigger);
		return await handleValidationResponse(validationResponse, order, acquirerInfo);
	} catch (error) {
		console.error('Error in validateOffer:', error);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: HttpStatusMessages[HttpStatus.INTERNAL_SERVER_ERROR],
			data: { error: 'Internal server error while validating offers' },
			order: null,
		};
	}
}

async function handleValidationResponse(validationResponse, order, acquirerInfo) {
	if (validationResponse.success || validationResponse.status) {
		return {
			success: true,
			statusCode: HttpStatus.OK,
			message: HttpStatusMessages[HttpStatus.OK],
			data: {
				status: true,
				valid: true,
				offer_detail: validationResponse.data || [],
			},
			order: order,
		};
	}

	if (!order && acquirerInfo.status_mapping && validationResponse.status_code) {
		return await handleStatusMapping(validationResponse, acquirerInfo, order);
	}

	return {
		success: false,
		statusCode: HttpStatus.BAD_REQUEST,
		message: HttpStatusMessages[HttpStatus.BAD_REQUEST],
		data: {
			status: false,
			valid: false,
			offer_detail: validationResponse.status_code || validationResponse.statusCode,
		},
		order: order,
	};
}

async function handleStatusMapping(validationResponse, acquirerInfo, order) {
	const mappedStatus = acquirerInfo.status_mapping.find((entry) => entry.aqcode === validationResponse.status_code);

	if (!mappedStatus) {
		return {
			success: false,
			statusCode: HttpStatus.BAD_REQUEST,
			message: HttpStatusMessages[HttpStatus.BAD_REQUEST],
			data: {
				status: false,
				valid: false,
				offer_detail: validationResponse.status_code,
			},
			order: order,
		};
	}

	const dbStatus = await status_codes.findOne({ code: mappedStatus.code });

	if (dbStatus) {
		return {
			success: false,
			statusCode: HttpStatus.BAD_REQUEST,
			message: HttpStatusMessages[HttpStatus.BAD_REQUEST],
			data: {
				valid: false,
				code: dbStatus.code,
				message: dbStatus.desc,
			},
			order: order,
		};
	}

	return {
		success: false,
		statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
		message: HttpStatusMessages[HttpStatus.INTERNAL_SERVER_ERROR],
		data: { valid: false, message: 'Status Mapping Failed' },
		order: order,
	};
}

async function transactionStatusService(identifier) {
	const order = await Order.findById(identifier, { status: 1, trans_id: 1 });
	if (!order) {
		return {
			success: false,
			statusCode: HttpStatus.NOT_FOUND,
			message: 'Order not found',
			data: null,
		};
	}

	// Use config.appUrl instead of config.location
	const baseUrl = config.appUrl;

	if (order.status === 'CAPTURED' || order.status === 'FAIL') {
		return {
			success: true,
			statusCode: HttpStatus.OK,
			data: {
				status: true,
				flag: true,
				url: baseUrl + '/core/payment/response/' + order._id,
			},
		};
	}

	try {
		const response = await axios.post(baseUrl + '/api/imap/check-status/' + order.trans_id);

		const resp = response.data;
		if (resp.status === 'CAPTURED' || resp.status === 'FAIL') {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				data: {
					status: true,
					flag: true,
					url: baseUrl + '/core/payment/response/' + order._id,
				},
			};
		} else {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				data: {
					status: true,
					flag: false,
					url: baseUrl + '/core/payment/response/' + order._id,
				},
			};
		}
	} catch (error) {
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: 'Error checking status',
			data: { status: false },
		};
	}
}

async function walletsListService() {
	try {
		const w = await wallets.find({ status: true }, { code: 1, name: 1, _id: -1 });
		return {
			success: true,
			statusCode: HttpStatus.OK,
			data: w,
		};
	} catch (error) {
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: HttpStatusMessages[HttpStatus.INTERNAL_SERVER_ERROR],
			data: [],
		};
	}
}

async function nbListService() {
	try {
		const n = await banks.find({ status: true }, { code: 1, name: 1, _id: -1 });
		return {
			success: true,
			statusCode: HttpStatus.OK,
			data: n,
		};
	} catch (error) {
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: HttpStatusMessages[HttpStatus.INTERNAL_SERVER_ERROR],
			data: [],
		};
	}
}

async function processOrderQRService(req) {
	const checkid = await OrderDBO.check_seamless_order(req.body.payment_token);
	if (checkid) {
		return {
			success: false,
			statusCode: HttpStatus.CONFLICT,
			message: 'Duplicate request',
		};
	}
	try {
		const order_detalis = await Order.findById(req.body.payment_token, {
			curr_code: 1,
			amount: 1,
			merchant_order_token: 1,
			customer_email: 1,
			customer_mobile: 1,
			customer_first_name: 1,
			customer_last_name: 1,
			ord_title: 1,
			merchant: 1,
			trans_id: 1,
			status: 1,
			payment_type: 1,
			ipaddress: 1,
		});

		if (!order_detalis) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Invalid Request',
			};
		}

		// Decrypt PII if needed
		if (order_detalis.customer_email && config.is_pii === 'Y') {
			order_detalis.customer_email = await decrypt(order_detalis.customer_email);
		}
		if (order_detalis.customer_mobile && config.is_pii === 'Y') {
			order_detalis.customer_mobile = await decrypt(order_detalis.customer_mobile);
		}

		order_detalis.payment_method_details = req.body.payment_method_details;
		order_detalis.billing_details = req.body.billing_details;
		order_detalis.coupon_code = req.body.coupon_code;

		const od = {
			status: 'PENDING',
			payment_method_details: req.body.payment_method_details,
			billing_details: req.body.billing_details,
			coupon_code: req.body.coupon_code,
			acquirer_type: 'UPI_POST_FORM',
		};
		await Order.updateOne({ _id: req.body.payment_token }, od);

		const merchant_info = await Merchant.findOne(
			{ _id: order_detalis.merchant.id },
			{
				merchant_logo: 1,
				services: 1,
				name: 1,
				payment_logic: 1,
				acquirers: 1,
				rules: 1,
				is_qr_code: 1,
				qr_mapping_name: 1,
				qr_mapping_code: 1,
				prefix: 1,
			}
		);

		let integration_response, upi_intent;
		order_detalis.amount = order_detalis.amount / 100;

		if (merchant_info.is_qr_code) {
			upi_intent = `upi://pay?pa=${merchant_info.qr_mapping_name}&pn=${merchant_info.qr_mapping_code}&tn=${order_detalis.trans_id}&tr=${order_detalis.trans_id}&am=${order_detalis.amount}&cu=INR`;
		} else {
			// integration_response = await integration_pipe.createSeamless_orderQR(order_detalis, merchant_info);
			// For now, we will mock the integration response
			integration_response = {
				order_id: order_detalis._id,
				form: {
					data: 'testing',
				},
			};
			integration_response.order_id = order_detalis._id;
		}

		const seamless_order = await OrderDBO.save_seamless_order(
			merchant_info.is_qr_code ? { upi_intent } : integration_response
		);

		const resp = {
			status: true,
			data: seamless_order._id,
			message: 'Proccesing Payment',
			status_code: 200,
			qr_intent: merchant_info.is_qr_code ? upi_intent : integration_response.form.data,
			payment_link: config.location + '/core/process/payment_qr/' + seamless_order._id,
		};
		OrderDBO.saveJourny(req.body.payment_token, 'Procced to payment', req);

		return {
			success: true,
			statusCode: HttpStatus.OK,
			data: resp,
		};
	} catch (e) {
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: e.message,
		};
	}
}

async function paymentMailConfirmationService(id, body) {
	try {
		const data = await mail_check(id, body);
		return data;
	} catch (error) {
		return null;
	}
}

async function createTestPaymentIntent() {
	try {
		let result = [];
		let characters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
		for (let i = 0; i < 5; i++) {
			result.push(characters.charAt(Math.floor((crypto.randomBytes(1)[0] / 256) * characters.length)));
		}
		const token = result.join('');
		const em = emails[getRandomIndex(emails)];
		const firstName = fname[getRandomIndex(fname)];
		const lastName = lname[getRandomIndex(lname)];
		const amount = crypto.randomInt(1, 10001); // 1 to 10000
		const mobile = '9' + crypto.randomInt(100000000, 1000000000); // 9XXXXXXXXX

		const payload = {
			curr_code: 'inr',
			amount,
			desc: '',
			merchant_order_token: token,
			customer_email: em,
			customer_mobile: mobile,
			customer_first_name: firstName,
			customer_last_name: lastName,
			ord_title: 'deposit',
			ord_image: '',
			success_url: appUrl,
			fail_url: appUrl,
			pg_cancel_url: appUrl,
			api_key: process.env.TEST_API_KEY || '69a627e093c511eca2e27918f3e766f3',
		};

		const response = await axios.post(appUrl + '/api/payment/intents', payload, {
			headers: {
				'Content-Type': 'application/json',
			},
			metadata: {
				undefined,
				name: undefined,
				type: '',
				steps: Steps.createTestPaymentIntent,
			},
		});
		return response.data;
	} catch (error) {
		// Axios error handling
		if (error.response) {
			return { error: true, statusCode: error.response.status, data: error.response.data };
		}
		return { error: true, statusCode: 500, data: { message: error.message } };
	}
}

//Common Function
async function getOrderAndAcquirerInfo(orderId, mid, body) {
	if (orderId) {
		return await handleOrderBasedOffers(orderId);
	} else if (mid) {
		return await handleMerchantBasedOffers(mid, body);
	} else {
		return {
			error: {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: HttpStatusMessages[HttpStatus.BAD_REQUEST],
				data: { error: 'Either order_id or mid is required' },
				order: null,
			},
		};
	}
}

function validateAcquirerConfiguration(acquirerInfo, order) {
	if (!acquirerInfo.type || !acquirerInfo.code) {
		return {
			error: {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: HttpStatusMessages[HttpStatus.NOT_FOUND],
				data: { message: `Acquirer details for ${acquirerInfo._id} not found or invalid type/code.` },
				order: order,
			},
		};
	}

	const [acq, mode] = (acquirerInfo?.type ?? '').split('.');
	if (!acq || !mode) {
		return {
			error: {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: HttpStatusMessages[HttpStatus.BAD_REQUEST],
				data: { message: `Invalid acquirer type format for ${acquirerInfo.name}: ${acquirerInfo.type}.` },
				order: order,
			},
		};
	}

	const formattedMode = mode.toUpperCase();
	if (!['SEAMLESS', 'NONSEAMLESS'].includes(formattedMode)) {
		return {
			error: {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: HttpStatusMessages[HttpStatus.BAD_REQUEST],
				data: { message: `Invalid mode for acquirer ${acquirerInfo.name}: ${formattedMode}.` },
				order: order,
			},
		};
	}

	return {
		acq: acq.toUpperCase(),
		formattedMode,
	};
}

async function saveToken(req) {
	try {
		const merchantData = await Merchant.findOne(
			{ mid: req.headers.mid },
			{
				client_private_rsa: 1,
				client_public_rsa: 1,
				payflow_public_rsa: 1,
				payflow_private_rsa: 1,
				aes_salt: 1,
				use_token_config: 1,
			}
		).lean();
		if (!merchantData) {
			return {
				error: {
					success: false,
					statusCode: HttpStatus.NOT_FOUND,
					message: HttpStatusMessages[HttpStatus.NOT_FOUND],
					data: { message: 'Merchant not found' },
					order: null,
				},
			};
		}

		if (
			!merchantData.client_private_rsa ||
			!merchantData.client_public_rsa ||
			!merchantData.payflow_public_rsa ||
			!merchantData.payflow_private_rsa ||
			!merchantData.aes_salt
		) {
			return {
				error: {
					success: false,
					statusCode: HttpStatus.NOT_FOUND,
					message: HttpStatusMessages[HttpStatus.NOT_FOUND],
					data: { message: 'RSA keys are not configured for this merchant' },
					order: null,
				},
			};
		}

		let formatRsaResp = await formatRsaKeys(merchantData.payflow_private_rsa, 'private');
		if (!formatRsaResp.status) {
			return {
				error: {
					success: false,
					statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
					message: HttpStatusMessages[HttpStatus.INTERNAL_SERVER_ERROR],
					data: { message: 'Error in formatting payflow private RSA' },
					order: null,
				},
			};
		}

		let payflowPrivateRsa = formatRsaResp.key;

		let decReq = rsaDecryptWithPrivateKey(payflowPrivateRsa, req.body.encReq);

		let decReqObj = JSON.parse(decReq);

		let saveCardReq = {
			dec_request: decReqObj,
			headers: req.headers,
			merchant_info: merchantData,
			enc_req: req.body.encReq,
		};

		return await saveCardToken(saveCardReq);
	} catch (err) {
		console.error('Error in saveToken:', err);
		return {
			error: {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: HttpStatusMessages[HttpStatus.INTERNAL_SERVER_ERROR],
				data: { message: 'Internal server error while saving token' },
				order: null,
			},
		};
	}
}

async function formatRsaKeys(key, type) {
	try {
		if (type == 'public') {
			const publicKey = key
				.replace(/-----BEGIN PUBLIC KEY-----/, '')
				.replace(/-----END PUBLIC KEY-----/, '')
				.replace(/\s+/g, '');

			// Split into 64-character lines
			const formattedBody = publicKey.match(/.{1,64}/g).join('\n');

			// Reconstruct the full key
			let formattedPublicKey = `-----BEGIN PUBLIC KEY-----\n${formattedBody}\n-----END PUBLIC KEY-----`;
			return {
				status: true,
				key: formattedPublicKey,
			};
		}

		if (type == 'private') {
			const privateKey = key
				.replace(/-----BEGIN RSA PRIVATE KEY-----/, '')
				.replace(/-----END RSA PRIVATE KEY-----/, '')
				.replace(/\s+/g, '');

			// Split into 64-character lines
			const formattedBody = privateKey.match(/.{1,64}/g).join('\n');

			// Reconstruct the full key
			let formattedPrivateKey = `-----BEGIN RSA PRIVATE KEY-----\n${formattedBody}\n-----END RSA PRIVATE KEY-----`;
			return {
				status: true,
				key: formattedPrivateKey,
			};
		}
	} catch (err) {
		console.error('Error in fomattedRsaKeys', err);
		return {
			status: false,
			message: 'Error in fomattedRsaKeys: ' + err.message,
		};
	}
}

async function saveCardToken(req, res) {
	//NOSONAR
	let request = req.dec_request;
	try {
		if (!isTokenCreationEnabled(req.merchant_info)) {
			return {
				status: false,
				message: TOKEN_CREATION_DISABLED,
			};
		}

		let checkCard = await checkCardReq(request);

		if (!checkCard.status) {
			if (request.card_details) {
				request.card_details = await getMaskCardDetails(request.card_details);
			}
			let response = {
				status: false,
				message: checkCard.message,
			};
			await CardTokenAudit.create({
				payflow_id: request.payflow_id,
				MID: req.headers.mid,
				customer_id: request.cust_id,
				reference_id: request.ref_id,
				enc_req: request.enc_req,
				enc_resp: '',
				req: request,
				resp: response,
			});
			return response;
		}

		let maskCardDetails = await getMaskCardDetails(request.card_details);

		let configKeys = await config_settings.find();
		let cardNumber = request.card_details.split(' | ')[1];

		let configCipher = crypto.createCipheriv(
			'aes-256-gcm',
			config.payflow_aes_key,
			configKeys[0].Card_token_AES256_algo_salt
		);

		let cardHash = configCipher.update(cardNumber, 'utf8', 'hex');
		cardHash += configCipher.final('hex');

		let checkDuplicate = await checkDuplicateReq(request, req.headers.mid, cardHash);
		if (!checkDuplicate.status) {
			if (request.card_details) {
				request.card_details = maskCardDetails;
			}
			let response = {
				status: false,
				message: checkDuplicate.message,
			};

			await CardTokenAudit.create({
				payflow_id: request.payflow_id,
				MID: req.headers.mid,
				customer_id: request.cust_id,
				reference_id: request.ref_id,
				enc_req: request.enc_req,
				enc_resp: '',
				req: request,
				resp: response,
			});

			return response;
		}

		if (request.saveCardHtml) {
			let createPaymentRequest = {
				orderId: request.order_id,
				cardDetails: request.card_details,
				cvv: request.cvv,
				headers: req.headers,
				enc_req: req.enc_req,
			};

			let createPayment = await createPaymentForCardToken(createPaymentRequest);
			if (!createPayment.status) {
				return {
					status: false,
					message: createPayment.message,
				};
			}
			return {
				status: true,
				createPayment: createPayment,
			};
		}

		// Scenario 2 — this customer already has a token for this card at this
		// merchant. Mirror the intent flow: return the existing token rather than
		// creating a duplicate (AC 6, AC 7). reference_id and card_token_exp are
		// left exactly as they were when the token was created.
		if (checkDuplicate.existing_mrt_card_token_details) {
			const existing = checkDuplicate.existing_mrt_card_token_details;
			const existingCard = checkDuplicate.mst_card_token_details;

			// Re-supplying the full card over the direct API is the same act as a
			// fresh direct save, which is active on creation — so a row left pending
			// by an intent payment that never captured becomes usable.
			await MrtCardTokenDetails.updateOne(
				{ _id: existing._id },
				{ $set: { is_deleted: false, updated_at: new Date() } }
			);

			let existingResp = {
				payflow_id: String(existing._id),
				ref_id: existing.reference_id,
				cust_id: existing.customer_id,
				card_token: existing.card_token,
				card_details: existingCard.mask_card_details,
				token_exp: existing.card_token_exp || '',
				existing: true,
				is_blocked: !!(existing.is_blocked || existingCard.is_blocked),
			};

			let existingPublicKey = await formatRsaKeys(req.merchant_info.client_public_rsa, 'public');
			let existingEncResp = rsaEncryptWithPublicKey(existingPublicKey.key, JSON.stringify(existingResp));

			request.card_details = maskCardDetails;
			await CardTokenAudit.create({
				payflow_id: String(existing._id),
				MID: req.headers.mid,
				customer_id: request.cust_id,
				reference_id: existing.reference_id,
				enc_req: req.enc_req,
				enc_resp: existingEncResp,
				req: request,
				resp: existingResp,
			});

			return {
				status: true,
				enc_resp: existingEncResp,
			};
		}

		const alphanumericKey = generateAlphanumericKey();

		const key = Buffer.from(config.merchant_aes_key, 'hex');

		// Valid 16-byte (128-bit) IV (hex)
		const salt = Buffer.from(req.merchant_info.aes_salt, 'hex');

		// Create cipher
		const cipher = crypto.createCipheriv('aes-256-gcm', key, salt);
		let encryptedCardDetails = cipher.update(request.card_details, 'utf8', 'hex');
		encryptedCardDetails += cipher.final('hex');

		let mstCardDetails;
		if (checkDuplicate.mst_card_token_details) {
			mstCardDetails = checkDuplicate.mst_card_token_details;
		} else {
			mstCardDetails = await MstCardTokenDetails.create({
				mask_card_details: maskCardDetails,
				enc_card_details: encryptedCardDetails,
				card_hash: cardHash,
			});
		}

		let mrt_card_token_details = await MrtCardTokenDetails.create({
			customer_id: request.cust_id,
			reference_id: request.ref_id,
			MID: req.headers.mid,
			card_token: alphanumericKey,
			card_token_exp: request.token_exp,
			card_id: mstCardDetails._id,
			is_blocked: mstCardDetails.is_blocked,
			// AC 36 scopes the pending default to cards stored through an INTENT
			// request, which commit when their payment captures. This is the direct
			// S2S vault API — there is no associated payment to commit it, so it is
			// active on creation. Without this the token could never be used.
			is_deleted: false,
		});

		let resp = {
			payflow_id: mrt_card_token_details.payflow_id,
			ref_id: request.ref_id,
			cust_id: request.cust_id,
			card_token: alphanumericKey,
			card_details: maskCardDetails,
			token_exp: request.token_exp ? request.token_exp : '',
		};

		let clientPublicKey = await formatRsaKeys(req.merchant_info.client_public_rsa, 'public');
		let encResp = rsaEncryptWithPublicKey(clientPublicKey.key, JSON.stringify(resp));
		let response = {
			status: true,
			enc_resp: encResp,
		};

		if (request.card_details) {
			request.card_details = await getMaskCardDetails(request.card_details);
		}

		await CardTokenAudit.create({
			payflow_id: mrt_card_token_details.payflow_id,
			MID: req.headers.mid,
			customer_id: request.cust_id,
			reference_id: request.ref_id,
			enc_req: req.enc_req,
			enc_resp: encResp,
			req: request,
			resp: resp,
		});

		return response;
	} catch (error) {
		console.error('Error in save card token details', error);
		if (request.card_details) {
			request.card_details = await getMaskCardDetails(request.card_details);
		}
		let response = {
			status: false,
			message: 'Error in save card token details: ' + error.message,
		};
		await CardTokenAudit.create({
			payflow_id: request.payflow_id,
			MID: req.headers.mid,
			customer_id: request.cust_id,
			reference_id: request.ref_id,
			enc_req: req.enc_req,
			enc_resp: '',
			req: request,
			resp: response,
		});
		return response;
	}
}

async function checkCardReq(req) {
	try {
		if (!req.card_details || req.card_details == '' || req.card_details == null) {
			return {
				status: false,
				message: 'Card details not found',
			};
		}
		if (req.card_details.split(' | ').length != 3) {
			return {
				status: false,
				message: 'Invalid card details format. Expected format: Name|CardNumber|Expiry',
			};
		}
		if (
			req.card_details.split(' | ')[0] == '' ||
			req.card_details.split(' | ')[1] == '' ||
			req.card_details.split(' | ')[2] == ''
		) {
			return {
				status: false,
				message: 'Card details should contain Name, Card Number and Expiry in expected format (Name|CardNumber|Expiry)',
			};
		}
		if (req.card_details.split(' | ')[0].length < 3 || req.card_details.split(' | ')[0].length > 26) {
			return {
				status: false,
				message: 'Card holder name should be between 3 to 26 characters',
			};
		}
		if (req.card_details.split(' | ')[1].length < 16 || req.card_details.split(' | ')[1].length > 19) {
			return {
				status: false,
				message: 'Card number should be between 16 to 19 characters',
			};
		}
		if (req.card_details.split(' | ')[1].includes(' ')) {
			return {
				status: false,
				message: 'Card number should not contain spaces',
			};
		}
		if (!isValidLuhn(req.card_details.split(' | ')[1])) {
			return {
				status: false,
				message: 'Card number is invalid',
			};
		}
		if (req.card_details.split(' | ')[2].length != 5) {
			return {
				status: false,
				message: 'Card expiry should be in MM/YY format',
			};
		}
		// Check if expiry matches MM/YY format and is a valid date
		if (!/^(0[1-9]|1[0-2])\/\d{2}$/.test(req.card_details.split(' | ')[2])) {
			return {
				status: false,
				message: 'Card expiry should be in MM/YY format',
			};
		}

		if (!req.cust_id || req.cust_id == '' || req.cust_id == null) {
			return {
				status: false,
				message: 'Customer Id not found',
			};
		}
		if (!req.ref_id || req.ref_id == '' || req.ref_id == null) {
			return {
				status: false,
				message: 'Reference Id not found',
			};
		}
		return {
			status: true,
			message: 'Ok',
		};
	} catch (err) {
		console.error('Error in check card request', err);
		return {
			status: false,
			message: 'Error in check card request: ' + err.message,
		};
	}
}

async function getMaskCardDetails(card_details) {
	try {
		let cardDetails = card_details.split(' | ');

		let name = cardDetails[0];
		let cardNumber = cardDetails[1];

		let maskName;
		if (name.length <= 6) {
			// For short names, mask all but the first and last character
			maskName = name[0] + '*'.repeat(name.length - 2) + name[name.length - 1];
		} else {
			// For longer names, mask the middle portion
			maskName = name.slice(0, 3) + '*'.repeat(name.length - 6) + name.slice(-3);
		}
		const maskCardNumber = cardNumber.slice(0, 4) + '*'.repeat(10) + cardNumber.slice(-4);
		const maskedExpiry = '**/**';
		let maskedCvv;
		if (cardDetails.length > 3) {
			maskedCvv = '*'.repeat(cardDetails[3].length);
		}

		let maskCardDetails = maskName + '|' + maskCardNumber + '|' + maskedExpiry;
		if (maskedCvv) {
			maskCardDetails += '|' + maskedCvv;
		}
		return maskCardDetails;
	} catch (err) {
		console.log('Error in get mask card details', err);
		return {
			status: false,
			message: 'Error in get mask card details: ' + err.message,
		};
	}
}

async function checkDuplicateReq(req, mid, cardHash) {
	// Identify the card by its fingerprint first, so a repeat of an existing
	// customer/card/merchant relationship is recognised before the ref_id check
	// can reject it.
	let checkCardHash = await MstCardTokenDetails.findOne({
		card_hash: cardHash,
	});

	if (checkCardHash) {
		// Scenario 2 — same customer, same card, same merchant. Mirrors the intent
		// flow (vaultCardForOrder): hand back the existing row so the caller reuses
		// its token instead of creating a duplicate (AC 6, AC 7). Pending rows
		// count, exactly as they do in the intent flow.
		let existingForCustomer = await MrtCardTokenDetails.findOne({
			card_id: checkCardHash._id,
			MID: mid,
			customer_id: req.cust_id,
		});
		if (existingForCustomer) {
			return {
				status: true,
				existing_mrt_card_token_details: existingForCustomer,
				mst_card_token_details: checkCardHash,
				message: 'Card already tokenised for this customer and merchant - reusing token',
			};
		}
	}

	// ref_id must be unique per merchant for a NEW token. Checked after the
	// Scenario 2 lookup so a repeat save of the same card is reused, not
	// rejected. The card's mst row is returned too, so a caller never re-creates
	// the fingerprint row for a card that is already in the vault (AC 10).
	let checkDuplicateRef = await MrtCardTokenDetails.findOne({
		reference_id: req.ref_id,
		MID: mid,
	});
	if (checkDuplicateRef) {
		return {
			status: false,
			payflow_id: checkDuplicateRef._id,
			ref_id: checkDuplicateRef.reference_id,
			mst_card_token_details: checkCardHash || undefined,
			message: 'Duplicate reference id found',
		};
	}

	if (checkCardHash) {
		// Scenarios 3, 4 and 5 — the card is known but has no row for this
		// customer at this merchant. The caller mints a fresh customer-specific
		// token (AC 14); the shared mst row keeps the card relationship (AC 10).
		return {
			status: true,
			mst_card_token_details: checkCardHash,
			message: 'Card hash already exists, but not associated with this customer and merchant',
		};
	}

	return {
		status: true,
	};
}

function generateAlphanumericKey(length = 35) {
	const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
	let key = '';
	for (let i = 0; i < length; i++) {
		key += chars.charAt(crypto.randomBytes(1)[0] % chars.length);
	}
	return key;
}

async function getCardToken(req) {
	try {
		let merchantData = await Merchant.findOne(
			{ mid: req.headers.mid },
			{ client_private_rsa: 1, client_public_rsa: 1, payflow_public_rsa: 1, payflow_private_rsa: 1, aes_salt: 1 }
		);

		if (
			!merchantData ||
			!merchantData.client_private_rsa ||
			!merchantData.client_public_rsa ||
			!merchantData.payflow_public_rsa ||
			!merchantData.payflow_private_rsa ||
			!merchantData.aes_salt
		) {
			let response = {
				status: false,
				message: 'RSA or keys are not configured for this merchant',
			};
			return response;
		}

		let formatRsaResp = await formatRsaKeys(merchantData.payflow_private_rsa, 'private');

		if (!formatRsaResp.status) {
			let response = {
				status: false,
				message: 'Error in formatting client private RSA',
			};
			return response;
		}
		let payflowPrivateRsa = formatRsaResp.key;

		let decReq = rsaDecryptWithPrivateKey(payflowPrivateRsa, req.body.encReq);

		let decReqObj = JSON.parse(decReq);

		let getCardTokenReq = {
			dec_request: decReqObj,
			merchant_info: merchantData,
			headers: req.headers,
			enc_req: req.body.encReq,
		};

		let resp = await getToken(getCardTokenReq);

		return resp;
	} catch (error) {
		console.log('Error in get card token', error);
		let response = {
			status: false,
			message: 'Error in get card token',
		};
		return response;
	}
}

async function getToken(req) {
	let request = req.dec_request;
	try {
		let getCardDetails;

		if (request.cust_id) {
			getCardDetails = await MrtCardTokenDetails.find({
				customer_id: request.cust_id,
				MID: req.headers.mid,
				is_deleted: false,
			});
		} else if (request.payflow_id) {
			getCardDetails = await MrtCardTokenDetails.find({
				_id: request.payflow_id,
				MID: req.headers.mid,
				is_deleted: false,
			});
		} else if (request.ref_id) {
			getCardDetails = await MrtCardTokenDetails.find({
				reference_id: request.ref_id,
				MID: req.headers.mid,
				is_deleted: false,
			});
		}

		if (!getCardDetails || getCardDetails.length == 0) {
			let response = {
				status: false,
				message: 'No card token details found',
			};
			await CardTokenAudit.create({
				payflow_id: request.payflow_id,
				MID: req.headers.mid,
				customer_id: request.cust_id,
				reference_id: request.ref_id,
				enc_req: request.enc_req,
				enc_resp: '',
				req: request,
				resp: response,
			});
			return response;
		}

		let cards = [];
		let cust_id;
		let formatRsaResp = await formatRsaKeys(req.merchant_info.client_public_rsa, 'public');
		if (!formatRsaResp.status) {
			let response = {
				status: false,
				message: 'Error in get card token details: ',
			};
			await CardTokenAudit.create({
				payflow_id: request.payflow_id,
				MID: req.headers.mid,
				customer_id: request.cust_id,
				reference_id: request.ref_id,
				enc_req: req.enc_req,
				enc_resp: '',
				req: request,
				resp: response,
			});
			return response;
		}
		let clientPublicKey = formatRsaResp.key;

		for (let cardDetails of getCardDetails) {
			let mstCardDetails = await MstCardTokenDetails.findOne({
				_id: cardDetails.card_id,
			});
			let enc_card_token = rsaEncryptWithPublicKey(clientPublicKey, cardDetails.card_token);
			if (mstCardDetails.is_blocked || cardDetails.is_blocked) {
				cardDetails.is_blocked = true;
			}

			let card = {
				payflow_id: cardDetails._id,
				ref_id: cardDetails.reference_id,
				card_token: enc_card_token,
				token_exp: cardDetails.card_token_exp,
				mask_card_details: mstCardDetails.mask_card_details,
				is_blocked: cardDetails.is_blocked,
			};

			cards.push(card);
			cust_id = cardDetails.customer_id;
		}

		const cardResp = {
			cust_id,
			cards,
		};

		let response = {
			status: true,
			card_resp: cardResp,
		};
		await CardTokenAudit.create({
			payflow_id: request.payflow_id ? request.payflow_id : cardResp.cards[0].payflow_id,
			MID: req.headers.mid,
			customer_id: request.cust_id,
			reference_id: request.ref_id,
			enc_req: req.enc_req,
			enc_resp: '',
			req: request,
			resp: response,
		});
		return response;
	} catch (err) {
		console.log('Error in get card token details', err);
		let response = {
			status: false,
			message: 'Error in get card token details: ' + err.message,
		};
		await CardTokenAudit.create({
			payflow_id: request.payflow_id,
			MID: req.headers.mid,
			customer_id: request.cust_id,
			reference_id: request.ref_id,
			enc_req: req.enc_req,
			enc_resp: '',
			req: request,
			resp: response,
		});
		return response;
	}
}

async function rsaEncryption(req) {
	try {
		let merchantData = await Merchant.findOne(
			{ mid: req.headers.mid },
			{ client_private_rsa: 1, client_public_rsa: 1, payflow_public_rsa: 1, payflow_private_rsa: 1, aes_salt: 1 }
		);
		if (
			!merchantData?.client_private_rsa ||
			!merchantData?.client_public_rsa ||
			!merchantData?.payflow_public_rsa ||
			!merchantData?.payflow_private_rsa ||
			!merchantData?.aes_salt
		) {
			return {
				status: false,
				message: 'RSA or keys are not configured for this merchant',
			};
		}

		let formatRsaResp = await formatRsaKeys(merchantData.payflow_public_rsa, 'public');
		if (!formatRsaResp.status) {
			return {
				status: false,
				message: 'Error in formatting client public RSA',
			};
		}
		let payflow_public_RSA = formatRsaResp.key;

		let encReq = rsaEncryptWithPublicKey(payflow_public_RSA, JSON.stringify(req.body.enc_req));
		return { status: true, encrypted_data: encReq.toString('base64') };
	} catch (error) {
		console.log('Error in get card token', error);
		return {
			status: false,
			message: 'Error in get card token',
		};
	}
}

async function rsaDecryption(req) {
	try {
		let merchantData = await Merchant.findOne(
			{ mid: req.headers.mid },
			{ client_private_rsa: 1, client_public_rsa: 1, payflow_public_rsa: 1, payflow_private_rsa: 1, aes_salt: 1 }
		);
		if (
			!merchantData ||
			!merchantData.client_private_rsa ||
			!merchantData.client_public_rsa ||
			!merchantData.payflow_public_rsa ||
			!merchantData.payflow_private_rsa ||
			!merchantData.aes_salt
		) {
			return {
				status: false,
				message: 'RSA or keys are not configured for this merchant',
			};
		}
		let formatRsaResp = await formatRsaKeys(merchantData.client_private_rsa, 'private');
		if (!formatRsaResp.status) {
			return {
				status: false,
				message: 'Error in formatting payflow private RSA',
			};
		}
		let client_private_RSA = formatRsaResp.key;
		let decReq = rsaDecryptWithPrivateKey(client_private_RSA, req.body.enc_data);
		let decResObj;
		try {
			decResObj = JSON.parse(decReq);
		} catch (e) {
			decResObj = decReq; // treat as plain text
		}

		return { status: true, decrypted_data: decResObj };
	} catch (error) {
		console.log('Error in get card token', error);
		return {
			status: false,
			message: 'Error in get card token',
		};
	}
}

async function intentSaveCard(req, res) {
	try {
		let merchantData = await Merchant.findOne(
			{ mid: req.headers.mid },
			{ client_private_rsa: 1, client_public_rsa: 1, payflow_public_rsa: 1, payflow_private_rsa: 1, aes_salt: 1 }
		);
		if (
			!merchantData?.client_private_rsa ||
			!merchantData?.client_public_rsa ||
			!merchantData?.payflow_public_rsa ||
			!merchantData?.payflow_private_rsa ||
			!merchantData?.aes_salt
		) {
			let response = {
				status: false,
				message: 'RSA or keys are not configured for this merchant',
			};
			return response;
		}

		let reqData = {
			mid: req.headers.mid,
			password: req.headers.password,
			ref_id: req.body.ref_id,
			cust_id: req.body.cust_id,
			token_exp: req.body.token_exp,
		};

		let configKeys = await config_settings.find();
		// Encrypt the data
		const cipher = crypto.createCipheriv(
			'aes-256-gcm',
			Buffer.from(config.payflow_aes_key, 'utf8'),
			Buffer.from(configKeys[0].Card_token_AES256_algo_salt, 'utf8')
		);
		let encrypted = cipher.update(JSON.stringify(reqData), 'utf8', 'hex');
		encrypted += cipher.final('hex');

		let url = `${config.location}/api/saveCard/html?data=${encodeURIComponent(encrypted)}`;

		let response = {
			status: true,
			redirection_url: url,
		};
		return response;
	} catch (error) {
		return {
			status: false,
			message: 'Error in intent save card ' + error.message,
		};
	}
}

async function saveCardWithHtml(req, res) {
	try {
		let configKeys = await config_settings.find();
		const decipher = crypto.createDecipheriv(
			'aes-256-gcm',
			Buffer.from(config.payflow_aes_key, 'utf8'),
			Buffer.from(configKeys[0].Card_token_AES256_algo_salt, 'utf8')
		);
		let decrypted = decipher.update(req.query.data, 'hex', 'utf8');
		let data = JSON.parse(decrypted);
		let merchantData = await Merchant.findOne(
			{ mid: data.mid },
			{
				client_private_rsa: 1,
				client_public_rsa: 1,
				payflow_public_rsa: 1,
				payflow_private_rsa: 1,
				aes_salt: 1,
				name: 1,
				save_card_html: 1,
			}
		);
		if (merchantData.save_card_html) {
			let html = merchantData.save_card_html;
			html = html
				.replace(/{{url}}/g, config.appUrl)
				.replace(/{{mid}}/g, data.mid)
				.replace(/{{password}}/g, data.password)
				.replace(/{{ref_id}}/g, data.ref_id)
				.replace(/{{cust_id}}/g, data.cust_id)
				.replace(/{{token_exp}}/g, data.token_exp)
				.replace(/{{payflow_public_key}}/g, merchantData.payflow_public_rsa)
				.replace(/{{order_id}}/g, data.order_id);

			// ...add more as needed
			res.render('card_token_dynamic', {
				merchant_info: merchantData,
				mid: data.mid,
				password: data.password,
				ref_id: data.ref_id,
				cust_id: data.cust_id,
				token_exp: data.token_exp,
				url: config.appUrl,
				save_card_html: html,
			});
			return;
		}
		res.render('card_token', {
			merchant_info: merchantData,
			mid: data.mid,
			password: data.password,
			ref_id: data.ref_id,
			cust_id: data.cust_id,
			token_exp: data.token_exp,
			url: config.appUrl,
			order_id: data.order_id,
		});
	} catch (error) {
		console.log('Error in save card html', error);
	}
}

async function blockCard(req) {
	try {
		let merchantData = await Merchant.findOne(
			{ mid: req.headers.mid },
			{ client_private_rsa: 1, client_public_rsa: 1, payflow_public_rsa: 1, payflow_private_rsa: 1, aes_salt: 1 }
		);
		if (
			!merchantData ||
			!merchantData.client_private_rsa ||
			!merchantData.client_public_rsa ||
			!merchantData.payflow_public_rsa ||
			!merchantData.payflow_private_rsa ||
			!merchantData.aes_salt
		) {
			let response = {
				status: false,
				message: 'RSA or keys are not configured for this merchant',
			};
			return response;
		}
		let formatRsaResp = await formatRsaKeys(merchantData.payflow_private_rsa, 'private');
		if (!formatRsaResp.status) {
			let response = {
				status: false,
				message: 'Error in formatting client private RSA',
			};
			return response;
		}

		let payflowPrivateRsa = formatRsaResp.key;
		let decReq = rsaDecryptWithPrivateKey(payflowPrivateRsa, req.body.encReq);
		let cardBlockReq = {
			dec_request: JSON.parse(decReq),
			headers: req.headers,
			enc_req: req.body.encReq,
		};
		let blockCard = await cardBlock(cardBlockReq);
		return blockCard;
	} catch (error) {
		let response = {
			status: false,
			message: 'Error in card block ' + error.message,
		};
		return response;
	}
}

async function cardBlock(req) {
	try {
		let request = req.dec_request;
		let cardBlock;
		if (request.payflow_id) {
			cardBlock = await MrtCardTokenDetails.updateOne(
				{ payflow_id: request.payflow_id, MID: req.headers.mid },
				{ $set: { is_blocked: request.is_blocked, is_deleted: request.is_deleted } }
			);
		}
		if (request.ref_id) {
			cardBlock = await MrtCardTokenDetails.updateOne(
				{ reference_id: request.ref_id, MID: req.headers.mid },
				{ $set: { is_blocked: request.is_blocked, is_deleted: request.is_deleted } }
			);
		}
		if (request.cust_id) {
			cardBlock = await MrtCardTokenDetails.updateMany(
				{ customer_id: request.cust_id, MID: req.headers.mid },
				{ $set: { is_blocked: request.is_blocked, is_deleted: request.is_deleted } }
			);
		}
		if (cardBlock.nModified === 0) {
			let response = {
				status: false,
				message: 'No card token found to block',
			};
			await CardTokenAudit.create({
				payflow_id: request.payflow_id,
				MID: req.headers.mid,
				customer_id: request.cust_id,
				reference_id: request.ref_id,
				enc_req: request.enc_req,
				enc_resp: '',
				req: request,
				resp: response,
			});
			return response;
		}
		let response = {
			status: true,
			message: 'Card token blocked successfully',
		};
		await CardTokenAudit.create({
			payflow_id: request.payflow_id,
			MID: req.headers.mid,
			customer_id: request.cust_id,
			reference_id: request.ref_id,
			enc_req: request.enc_req,
			enc_resp: '',
			req: request,
			resp: response,
		});
		return response;
	} catch (err) {
		console.log('Error in block card', err);
		return {
			status: false,
			message: 'Error in block card: ' + err.message,
		};
	}
}

function isValidLuhn(cardNumber) {
	let sum = 0;
	let shouldDouble = false;
	// Process digits right-to-left
	for (let i = cardNumber.length - 1; i >= 0; i--) {
		let digit = Number.parseInt(cardNumber[i]);
		if (shouldDouble) {
			digit *= 2;
			if (digit > 9) digit -= 9;
		}
		sum += digit;
		shouldDouble = !shouldDouble;
	}
	return sum % 10 === 0;
}

async function saveCardIntent(req) {
	try {
		let merchantData = await Merchant.findOne(
			{ mid: req.headers.mid },
			{
				client_private_rsa: 1,
				client_public_rsa: 1,
				payflow_public_rsa: 1,
				payflow_private_rsa: 1,
				aes_salt: 1,
				basecurrency: 1,
				use_token_config: 1,
			}
		).lean();
		if (
			!merchantData ||
			!merchantData.client_private_rsa ||
			!merchantData.client_public_rsa ||
			!merchantData.payflow_public_rsa ||
			!merchantData.payflow_private_rsa ||
			!merchantData.aes_salt
		) {
			let response = {
				status: false,
				message: 'RSA or keys are not configured for this merchant',
			};
			return response;
		}

		// Refuse before the verification order is created, so the customer is never
		// charged for a card that could not be saved.
		if (!isTokenCreationEnabled(merchantData)) {
			return {
				status: false,
				message: TOKEN_CREATION_DISABLED,
			};
		}

		let checkDuplicateRef = await MrtCardTokenDetails.findOne({
			reference_id: req.body.ref_id,
			MID: req.headers.mid,
		});

		if (checkDuplicateRef) {
			let response = {
				status: false,
				message: 'Duplicate reference id found',
			};
			return response;
		}

		// Generate random string with prefix SaveCard
		let result = [];
		let characters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
		for (let i = 0; i < 10; i++) {
			result.push(characters.charAt(Math.floor((crypto.randomBytes(1)[0] / 256) * characters.length)));
		}
		const randomToken = 'SaveCard' + result.join('');

		// 200 minor units in the merchant's base currency — matches `amount` below.
		const verificationResultParams = `amount=200&currency=${encodeURIComponent(merchantData.basecurrency || 'AED')}`;

		let intentReq = JSON.stringify({
			curr_code: merchantData.basecurrency || 'AED',
			amount: 200,
			desc: 'Save_Card_Intent',
			merchant_order_token: randomToken,
			customer_email: 'savecard@gmail.com',
			customer_mobile: '9999999999',
			customer_first_name: 'Save',
			customer_last_name: 'Card',
			ord_title: 'deposit',
			ord_image: '',
			// Where the customer lands after the card-verification payment. This page
			// is only ever reached by the save-card flow, so it talks about the card
			// being authenticated, not about a purchase. amount is the 200 minor
			// units charged above and currency is the merchant's base currency, so
			// the page can show the exact figure that will be refunded.
			success_url: `${config.appUrl}/api/payment/result?status=success&message=${encodeURIComponent(
				'Your card has been successfully verified and is ready for use in future payments.'
			)}&${verificationResultParams}`,
			fail_url: `${config.appUrl}/api/payment/result?status=failed&message=${encodeURIComponent(
				'We were unable to verify your card. Please try again or use a different payment method.'
			)}&${verificationResultParams}`,
			pg_cancel_url: `${config.appUrl}/api/payment/result?status=failed&message=${encodeURIComponent(
				'Card verification was cancelled. Please try again or use a different payment method.'
			)}&${verificationResultParams}`,
			api_key: 'rest_api_key',
		});

		let orderId;

		try {
			const response = await axios.post(appUrl + '/api/payment/intents', intentReq, {
				headers: {
					mid: req.headers.mid,
					password: req.headers.password,
					'Content-Type': 'application/json',
				},
			});

			const createOrder = response.data;
			if (createOrder.data) {
				orderId = createOrder.data;
			} else {
				orderId = null;
			}
		} catch (error) {
			console.error('Error in intent to create order', error);
			return {
				status: false,
				message: 'Error in intent to create order' + error.message,
			};
		}

		let reqData = {
			mid: req.headers.mid,
			password: req.headers.password,
			ref_id: req.body.ref_id,
			cust_id: req.body.cust_id,
			token_exp: req.body.token_exp,
			currency: merchantData.basecurrency,
			order_id: orderId,
		};

		let configKeys = await config_settings.find();
		// Encrypt the data
		const cipher = crypto.createCipheriv(
			'aes-256-gcm',
			Buffer.from(config.payflow_aes_key, 'utf8'),
			Buffer.from(configKeys[0].Card_token_AES256_algo_salt, 'utf8')
		);
		let encrypted = cipher.update(JSON.stringify(reqData), 'utf8', 'hex');
		encrypted += cipher.final('hex');

		let url = `${config.appUrl}/api/saveCard/html?data=${encodeURIComponent(encrypted)}`;

		let response = {
			status: true,
			redirection_url: url,
		};
		return response;
	} catch (error) {
		console.log('Error in intent save card', error);
		let response = {
			status: false,
			message: 'Error in intent save card ' + error.message,
		};
		return response;
	}
}

async function processOrderService({ body: initialBody, ip, host, reqId }) {
	let body = initialBody;
	const secretKey = config.encryptionKey;
	try {
		// Step 1 & 2: Validate order exists and load it
		const orderValidation = await validateOrderExists(body.payment_token);
		if (!orderValidation.isValid) {
			return orderValidation.error;
		}
		const order = orderValidation.order;

		// Step 3-7: Process card and order data
		const cardProcessResult = await processCardAndOrderData(body, order, secretKey);
		if (!cardProcessResult.success) {
			return {
				success: false,
				data: cardProcessResult.result,
				statusCode: HttpStatus.BAD_REQUEST,
				message: HttpStatusMessages[HttpStatus.BAD_REQUEST],
				order: order,
				stepStatus: StepStatus.INVALID_REQUEST,
			};
		}
		body = cardProcessResult.body;
		const { save_method, lang } = cardProcessResult;

		// Step 8: Validate merchant and customer
		const merchantValidation = await validateMerchantAndCustomer(order);
		if (!merchantValidation.isValid) {
			return merchantValidation.error;
		}
		const { merchantInfo, customerDetail } = merchantValidation;
		const velocityResult = await onPageVelocityCheck(
			merchantInfo,
			order,
			initialBody,
			order.customer_email,
			order.customer_mobile
		);
		if (!velocityResult.status) {
			return {
				success: false,
				data: {
					status: false,
					message: velocityResult.message,
					redirection_url: order.fail_url,
				},
				statusCode: HttpStatus.BAD_REQUEST,
				message: HttpStatusMessages[HttpStatus.BAD_REQUEST],
				order: order,
				stepStatus: StepStatus.INVALID_REQUEST,
			};
		}
		// BIN Lookup — informational, fire-and-forget, must not block acquirer
		if (body.payment_method_details?.type === 'CARD') {
			const cardNumber = body.payment_method_details?.card_details?.card_number;
			if (cardNumber) {
				const binResult = lookupBinRange(cardNumber, merchantInfo?.monitoring?.restrictbinrange);
				if (binResult.matched) {
					Order.findByIdAndUpdate(order._id, { mrt_card_bin: binResult.entry }).catch((err) => {
						extraLogger(
							reqId,
							order,
							{ error: String(err), orderId: String(order._id) },
							extraLoggerTypes.MRT_CARD_BIN_PERSIST_ERROR,
							logType.error
						);
					});
				}
			}
		}

		// Step 9: Build acquirer candidates and process them
		const candidatesResult = await buildAcquirerCandidates(merchantInfo, order);
		if (!candidatesResult.success) {
			return {
				success: false,
				data: candidatesResult.error,
				statusCode: HttpStatus.BAD_REQUEST,
				message: HttpStatusMessages[HttpStatus.BAD_REQUEST],
				order: order,
				stepStatus: StepStatus.INVALID_REQUEST,
			};
		}
		const { candidates, hasRuleEngine } = candidatesResult;

		const acquirerResult = await processAcquirers(
			candidates,
			hasRuleEngine,
			order,
			merchantInfo,
			body.payment_token,
			reqId
		);
		if (!acquirerResult.success) {
			return {
				success: false,
				data: {
					status: false,
					message: acquirerResult.error.render_data.errormsg ?? 'Invalid Request',
					redirection_url: acquirerResult.error.order.fail_url || order.fail_url,
				},
				statusCode: HttpStatus.BAD_REQUEST,
				message: HttpStatusMessages[HttpStatus.BAD_REQUEST],
				order: order,
				stepStatus: StepStatus.INVALID_REQUEST,
			};
		}
		const { result } = acquirerResult;

		// Step 10: Create seamless order record
		const seamlessOrder = await createSeamlessOrderRecord(order, result);

		// Step 11: Handle card and recurring save
		await handleCardAndRecurringSave(save_method, order, customerDetail, merchantInfo, result.acquirerResponse);

		// Step 12: Build and return final response
		return await buildProcessOrderResponse(seamlessOrder, result, host, lang, order, ip);
	} catch (error) {
		console.error('Error in processOrderService:', error);
		return {
			success: false,
			data: { status: false, message: 'Internal server error' },
			error: JSON.stringify(error) || 'Internal server error',
			statusCode: HttpStatus.BAD_REQUEST,
			message: HttpStatusMessages[HttpStatus.BAD_REQUEST],
			order: {
				merchant_order_token: body.merchant_order_token,
			},
			stepStatus: StepStatus.PROCESS_ORDER_FAILED,
		};
	}
}

async function qpayWebhookService(body) {
	try {
		if (body.response_code + '' !== '0') {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Invalid response_code from QPay',
			};
		}

		const order_detail = await Order.findOne({ trans_id: body.order_id });
		if (!order_detail) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'No record found',
			};
		}

		const update_order = await Order.updateOne(
			{ trans_id: body.transactionRefId },
			{
				$set: {
					status: 'CAPTURED',
					supplier_message: JSON.stringify(body),
				},
			}
		);

		if (update_order.modifiedCount === 0) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Order not updated',
			};
		}

		return {
			success: true,
			statusCode: HttpStatus.OK,
			message: 'Success',
		};
	} catch (error) {
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: error.message || 'Internal server error',
		};
	}
}

async function retryIntentService(orderId) {
	try {
		const order = await Order.findById(orderId);
		if (!order) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Order not found',
			};
		}

		// Decrypt customer details if masked and PII enabled
		if (order.mask_email) {
			order.customer_email =
				config.is_pii && config.is_pii === 'Y' ? await decrypt(order.customer_email) : order.customer_email;
		}
		if (order.mask_mobile) {
			order.customer_mobile =
				config.is_pii && config.is_pii === 'Y' ? await decrypt(order.customer_mobile) : order.customer_mobile;
		}

		if (order.status === 'CREATED' || config.env === 'dev') {
			const merchant_info = await Merchant.findOne({ _id: order.merchant.id }, { mid: 1, password: 1 });
			if (!merchant_info) {
				return {
					success: false,
					statusCode: HttpStatus.NOT_FOUND,
					message: 'Merchant not found',
				};
			}
			const intent_response = await createRetryIntent(order, merchant_info);
			return {
				success: true,
				statusCode: HttpStatus.OK,
				data: { retry_url: intent_response.url },
			};
		} else {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Order not eligible for retry',
			};
		}
	} catch (err) {
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: err.message || 'Internal server error',
		};
	}
}

async function createRetryIntent(order, merchant_info) {
	const token = Array.from({ length: 5 }, () =>
		'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'.charAt(
			Math.floor((crypto.randomBytes(1)[0] / 256) * 62)
		)
	).join('');

	const payload = {
		curr_code: order.curr_code,
		amount: order.amount,
		desc: '',
		merchant_order_token: token,
		customer_email: order.customer_email,
		customer_mobile: order.customer_mobile,
		customer_first_name: order.customer_first_name,
		customer_last_name: order.customer_last_name,
		ord_title: order.ord_title,
		ord_image: '',
		success_url: appUrl,
		fail_url: appUrl,
		pg_cancel_url: appUrl,
		api_key: '62ff7ba99a079c6a616be2b3',
		parent_token: order.parent_token ? order.parent_token : order._id,
	};

	try {
		const response = await axios.post(config.location + '/api/payment/intents', payload, {
			headers: {
				mid: merchant_info.mid,
				password: merchant_info.password,
				'Content-Type': 'application/json',
			},
		});

		const data = response.data;
		if (data.ref_link) {
			// update order
			await Order.updateOne({ _id: mongoose.Types.ObjectId(data.data) }, { trans_id: order.trans_id + '-' + token });
			return {
				url: data.ref_link,
				token,
			};
		} else {
			return data;
		}
	} catch (error) {
		return {
			error: true,
			message: error.message,
			details: error.response?.data,
		};
	}
}

async function getCustomerCardListService(body) {
	try {
		let final_data = [];
		const secrateKey = config.encryptionKey;

		const card_info = await customerCard.find({
			customer_id: body.authorization_id,
			merchant_id: body.merchant.id,
		});

		if (card_info && card_info.length > 0) {
			for (const res of card_info) {
				let cno = decryptLegacy(res.card_no, secrateKey);
				let exp_mnth = decryptLegacy(res.expiry_month, secrateKey);
				let exp_yr = decryptLegacy(res.expiry_year, secrateKey);
				let name_in_card = decryptLegacy(res.name_on_card, secrateKey);

				let parse_card = JSON.parse(cno);
				let x = {
					card_no: parse_card.substring(parse_card.length - 4),
					expiry_year: JSON.parse(exp_yr),
					expiry_month: JSON.parse(exp_mnth),
					name_in_card: JSON.parse(name_in_card),
					card_payment_token: res.checksum,
					card_type: res.card_type,
				};
				final_data.push(x);
			}
			return {
				success: true,
				statusCode: HttpStatus.OK,
				data: final_data,
			};
		} else {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Customer card not found',
			};
		}
	} catch (error) {
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: error.message || 'Internal server error',
		};
	}
}

async function getBinListService(encrypted_data, secrateKey) {
	try {
		const decrypted = await decrypt(encrypted_data, secrateKey);
		const carddigit = JSON.parse(decrypted);

		let resp = await binlist.findOne({ digits: carddigit });
		if (resp) {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				data: resp,
			};
		}

		const result = await getBinDetails(carddigit);
		const bankname = result.bank?.name || '';
		const respData = {
			digits: carddigit,
			type: result.type,
			brand: result.brand,
			bank: bankname,
			scheme: result.scheme,
		};
		const savedata = await new binlist(respData).save();
		if (savedata) {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				data: savedata,
				message: 'Record saved successfully',
			};
		} else {
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Record not saved',
			};
		}
	} catch (error) {
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: 'Data not found',
		};
	}
}

async function getBinDetails(binNumber) {
	return new Promise((resolve, reject) => {
		// eslint-disable-next-line no-undef
		https
			.get(config.bin_url + `${binNumber}`, (res) => {
				let data = '';

				res.on('data', (chunk) => {
					data += chunk;
				});

				res.on('end', () => {
					if (res.statusCode === 200) {
						try {
							const binData = JSON.parse(data);
							resolve(binData);
						} catch (e) {
							reject(new Error('Error parsing bin data response'));
						}
					} else {
						reject(new Error(`Bin lookup failed with status code ${res.statusCode}`));
					}
				});
			})
			.on('error', (e) => {
				reject(new Error(`Error making bin lookup request: ${e.message}`));
			});
	});
}

async function acquirerAuthAndCaptureService(req) {
	try {
		const order_seamless = await seamless_orders.findById(req.body.id, { order_id: 1 });
		if (order_seamless) {
			req.body.id = order_seamless.order_id;
		}

		const order = await Order.findById(req.body.id, {
			curr_code: 1,
			amount: 1,
			merchant_order_token: 1,
			customer_email: 1,
			customer_mobile: 1,
			customer_first_name: 1,
			customer_last_name: 1,
			ord_title: 1,
			merchant: 1,
			trans_id: 1,
			status: 1,
			desc: 1,
			payment_type: 1,
			payment_method_details: 1,
			payment_service: 1,
			recurring: 1,
			pg_cancel_url: 1,
			fail_url: 1,
			utr_number: 1,
			velocity_score: 1,
			acquirer_id: 1,
			acquirer_info: 1,
			method: 1,
			additional_info: 1,
		});

		if (!order) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Order not found',
				data: { url: null },
				order: { trans_id: req.body.id },
			};
		}

		if (order.status === 'INPROGRESS' || config.env === 'dev') {
			const merchant_info = await Merchant.findOne(
				{ _id: order.merchant.id },
				{
					services: 1,
					name: 1,
					payment_logic: 1,
					acquirers: 1,
					rules: 1,
					is_qr_code: 1,
					qr_mapping_name: 1,
					qr_mapping_code: 1,
					template: 1,
					qr_mapping: 1,
					qr_code_round_robin: 1,
					is_random_customer: 1,
					velocityMappings: 1,
					monitoring: 1,
					is_bank_transfer: 1,
					bank_transfer_details: 1,
					min_bank_transfer_amt: 1,
					bank_transfer_round_robin: 1,
					prefix: 1,
				}
			);

			if (!merchant_info) {
				await Order.updateOne(
					{ _id: mongoose.Types.ObjectId(order._id) },
					{ status: 'FAIL', message: 'merchant not found' }
				);
				return {
					success: false,
					statusCode: HttpStatus.NOT_FOUND,
					message: 'Merchant not found',
					data: { url: order.fail_url },
				};
			}

			order.amount = order.amount / 100;
			order.card_token = req.body.token ? req.body.token : '';

			// For now, we will mock the integration response
			const integration_response = {
				action_url: 'https://example.com/capture-authorize',
			};

			return {
				success: true,
				statusCode: HttpStatus.OK,
				message: 'Capture/Authorize successful',
				data: { url: integration_response.action_url },
			};
		} else {
			await Order.updateOne(
				{ _id: mongoose.Types.ObjectId(order._id) },
				{ status: 'FAIL', message: 'Order not in progress' }
			);
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Order not in progress',
				data: { url: order.fail_url },
			};
		}
	} catch (error) {
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: error.message || 'Internal server error',
			data: { url: null },
		};
	}
}

async function verifyVPAService(encrypted_data, secrateKey) {
	try {
		const decrypted = await decrypt(encrypted_data, secrateKey);
		const data = JSON.parse(decrypted);

		const auth = 'Basic ' + Buffer.from(data.api_key + ':').toString('base64');

		const params = new URLSearchParams();
		params.append('vpa', data.upi_id);
		params.append('merchant_id', 'goindigo');

		const response = await axios.post(data.ord_url + 'v2/upi/verify-vpa', params, {
			headers: {
				'Content-Type': 'application/x-www-form-urlencoded',
				Authorization: auth,
			},
		});

		return { status: true, data: response.data };
	} catch (error) {
		console.error('Error in verifyVPAService:', error);
		throw error;
	}
}

function rsaEncryptWithPublicKey(publicKey, data) {
	return crypto
		.publicEncrypt(
			{
				key: publicKey,
				padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
				oaepHash: 'sha256',
			},
			Buffer.from(data, 'utf8')
		)
		.toString('base64');
}

function rsaDecryptWithPrivateKey(privateKey, encryptedData) {
	return crypto
		.privateDecrypt(
			{
				key: privateKey,
				padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
				oaepHash: 'sha256',
			},
			Buffer.from(encryptedData, 'base64')
		)
		.toString('utf8');
}

async function seamlessPaymentRenderService(orderId) {
	try {
		const seamlessOrder = await seamless_orders.findOne({ order_id: orderId }).lean();

		if (!seamlessOrder) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Payment session not found or has expired',
				data: {
					view_name: 'error',
					errormsg: 'Payment session not found or has expired',
				},
			};
		}

		const originalOrder = await Order.findById(orderId).lean();

		if (!originalOrder) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Order not found',
				data: {
					view_name: 'error',
					errormsg: 'Order not found',
				},
			};
		}

		// Check if order is still in INPROGRESS state (valid for seamless rendering)
		if (originalOrder.status !== 'INPROGRESS' && originalOrder.acquirer_name === 'myo.nonseamless') {
			// Order has been processed, show appropriate message
			const statusMessages = {
				CAPTURED: 'Payment has already been completed successfully',
				FAIL: 'Payment has failed. Please try again',
				EXPIRED: 'Payment session has expired',
				CANCELLED: 'Payment has been cancelled',
			};

			const message = statusMessages[originalOrder.status] || 'Payment session is no longer valid';

			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: message,
				data: {
					view_name: 'error',
					errormsg: message,
				},
			};
		}

		await Order.findByIdAndUpdate({ _id: originalOrder._id }, { $set: { status: 'PENDING' } }, { new: true });

		// Check if seamless order has retry flag or is expired
		if (seamlessOrder.retry === true) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'This payment session has already been used. Please initiate a new payment',
				data: {
					view_name: 'error',
					errormsg: 'This payment session has already been used. Please initiate a new payment',
				},
			};
		}

		// Optionally check if seamless order is too old (e.g., older than 30 minutes)
		const thirtyMinutesAgo = new Date(Date.now() - 30 * 60 * 1000);
		if (seamlessOrder.createdAt < thirtyMinutesAgo) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Payment session has expired. Please initiate a new payment',
				data: {
					view_name: 'error',
					errormsg: 'Payment session has expired. Please initiate a new payment',
				},
			};
		}

		return {
			success: true,
			statusCode: HttpStatus.OK,
			message: 'Seamless payment render data retrieved successfully',
			data: {
				view_name: seamlessOrder.type,
				action_url: seamlessOrder.action_url,
				form_fields: seamlessOrder.form,
				method: seamlessOrder.method,
				isCheckoutFlow: seamlessOrder.isCheckoutFlow,
			},
		};
	} catch (error) {
		console.error('Error in seamlessPaymentRenderService:', error);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: 'An error occurred while loading the payment page. Please try again',
			data: {
				view_name: 'error',
				errormsg: 'An error occurred while loading the payment page. Please try again',
			},
		};
	}
}

async function refundOrderService(reqBody, reqId) {
	//NOSONAR
	try {
		let order = await Order.findOne({
			trans_id: reqBody.transaction_id,
			'merchant.id': reqBody.merchant.id,
		}).lean();
		if (!order) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Transaction does not belong to the merchant or does not exist',
				stepStatus: StepStatus.ORDER_NOT_FOUND,
				response: {
					status: false,
					message: 'Order not found',
				},
				order: { trans_id: reqBody.transaction_id },
			};
		}
		const xlsPointsData = await XlsPoints.findOne({ orderId: order._id }).lean();
		if (xlsPointsData) {
			order = { ...order, xlsPointsData };
		}

		// added this partial point refund blocking request as per Sagar sir on 4-5th feb
		// commenting this block as we are now allowing partial points refund but with the condition that requested cancel points should not be more than remaining cancel points after considering previous refunds
		// if (reqBody.cancel_points > 0 && reqBody.cancel_points < xlsPointsData?.used) {
		// 	return {
		// 		success: false,
		// 		statusCode: HttpStatus.BAD_REQUEST,
		// 		message: 'Partial points refund not allowed.',
		// 		order,
		// 		response: {
		// 			status: false,
		// 			message: 'Partial points refund not allowed.',
		// 		},
		// 		stepStatus: StepStatus.REFUND_AMOUNT_LESS_THAN_USED_POINTS,
		// 	};
		// }

		const existingRefunds = await RefundModel.find({
			trans_id: order.trans_id,
		}).lean();
		if (existingRefunds && reqBody.cancel_points) {
			if (reqBody.cancel_points > xlsPointsData?.remaining_cancel_points) {
				await saveRefundJourney(
					order._id,
					`Refund Rejected — cancel points ${reqBody.cancel_points} exceeds remaining ${xlsPointsData?.remaining_cancel_points}`,
					{
						source: 'OUR_END',
						code: 'CANCEL_POINTS_EXCEEDS',
						message: 'Requested Cancel Points exceed Used Points',
						step: 'REFUND_VALIDATION',
					}
				);
				return {
					success: false,
					statusCode: HttpStatus.BAD_REQUEST,
					message: 'Requested Cancel Points exceed Used Points',
					order: { trans_id: reqBody.transaction_id },
					response: {
						status: false,
						message: 'Requested Cancel Points exceed Used Points',
					},
					stepStatus: StepStatus.CANCEL_POINTS_EXCEEDS,
				};
			}
		}

		// Validate mrt_refund_id uniqueness per merchant if provided
		const mrt_refund_id = reqBody.mrt_refund_id || '';
		if (mrt_refund_id) {
			// Find all refunds with this mrt_refund_id
			const existingRefunds = await RefundModel.find({
				mrt_refund_id: mrt_refund_id,
			}).lean();

			if (existingRefunds.length > 0) {
				// Get all trans_ids from these refunds
				const transIds = existingRefunds.map((refund) => refund.trans_id);

				// Find orders with these trans_ids and check if any belong to the same merchant
				const ordersWithSameMerchant = await Order.findOne({
					trans_id: { $in: transIds },
					'merchant.id': reqBody.merchant.id,
				}).lean();
				if (ordersWithSameMerchant) {
					return {
						success: false,
						statusCode: HttpStatus.BAD_REQUEST,
						message: 'The mrt_refund_id already exists for this merchant',
						order: { trans_id: reqBody.transaction_id },
						response: {
							status: false,
							message: 'The mrt_refund_id already exists for this merchant. Please use a unique mrt_refund_id.',
						},
						stepStatus: StepStatus.REFUND_ID_DUPLICATE,
					};
				}
			}
		}

		let initial_status = order.status;
		const allowedRefundStatuses = ['CAPTURED', 'PARTIAL_REFUNDED', 'REFUNDED', 'REFUND_FAILED'];
		if (!allowedRefundStatuses.includes(initial_status)) {
			await saveRefundJourney(order._id, `Refund Rejected — order status ${initial_status} not refundable`, {
				source: 'OUR_END',
				code: 'ORDER_STATE_INVALID',
				message: `Order status ${initial_status} is not eligible for refund`,
				step: 'REFUND_VALIDATION',
			});
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message:
					"Only orders with status 'CAPTURED', 'PARTIAL_REFUNDED', 'REFUNDED', or 'REFUND_FAILED' can be refunded",
				order: { ...order, initial_status },
				response: {
					status: false,
					message:
						"Only orders with status 'CAPTURED', 'PARTIAL_REFUNDED', 'REFUNDED', or 'REFUND_FAILED' can be refunded",
				},
				stepStatus: StepStatus.ORDER_STATE_INVALID,
			};
		}

		const totalRefunded = order.refunded_amount || 0;
		const refundAmount = Number(reqBody.amount || 0);

		// Add decimal check here
		if (reqBody.amount && (reqBody.amount % 1 !== 0 || reqBody.amount.toString().includes('.'))) {
			return {
				success: false,
				statusCode: HttpStatus.OK,
				message: 'Refund amount must be a whole number, decimal values are not allowed',
				order: { ...order, initial_status },
				stepStatus: StepStatus.REFUND_AMOUNT_INVALID,
				response: {
					status: false,
					message: 'Refund amount must be a whole number, decimal values are not allowed',
				},
			};
		}

		// if (!refundAmount || refundAmount <= 0) {
		// 	return {
		// 		success: false,
		// 		statusCode: HttpStatus.BAD_REQUEST,
		// 		message: 'Refund amount is required and must be greater than 0',
		// 		order: { ...order, initial_status },
		// 		stepStatus: StepStatus.REFUND_AMOUNT_REQUIRED,
		// 		response: {
		// 			status: false,
		// 			message: 'Refund amount is required',
		// 		},
		// 	};
		// }

		// comapare with dynamic total
		let comparingAmount = refundAmount;
		let isForPointskipped = false;
		if (reqBody.cancel_points || order.xlsPointsData?.used >= 0) {
			//check if point_to_point
			const isFullRedemption = order.prev_amount / 100 - order.xlsPointsData?.pointValue <= 0;
			comparingAmount = isFullRedemption ? 100 : refundAmount;
			isForPointskipped = isFullRedemption ? true : false;
			order = { ...order, isForPointskipped };
		}

		if (comparingAmount + totalRefunded > order.amount && !isForPointskipped) {
			await saveRefundJourney(
				order._id,
				`Refund Rejected — amount ${refundAmount / 100} exceeds remaining ${(order.amount - totalRefunded) / 100}`,
				{
					source: 'OUR_END',
					code: 'REFUND_AMOUNT_EXCEEDS',
					message: 'Refund amount exceeds original order amount',
					step: 'REFUND_VALIDATION',
				}
			);
			return {
				success: false,
				statusCode: HttpStatus.UNPROCESSABLE_ENTITY,
				message: 'Refund amount exceeds original order amount',
				order: { ...order, initial_status },
				stepStatus: StepStatus.REFUND_AMOUNT_EXCEEDS,
				response: {
					status: false,
					message: 'Refund amount exceeds original order amount',
				},
			};
		}

		if (reqBody.cancel_points) {
			if (reqBody.cancel_points > xlsPointsData?.used) {
				await saveRefundJourney(
					order._id,
					`Refund Rejected — cancel points ${reqBody.cancel_points} exceeds total used ${xlsPointsData?.used}`,
					{
						source: 'OUR_END',
						code: 'CANCEL_POINTS_EXCEEDS_USED',
						message: 'Redeem Points must not be greater than points used',
						step: 'REFUND_VALIDATION',
					}
				);
				return {
					success: false,
					statusCode: HttpStatus.BAD_REQUEST,
					message: 'Redeem Points must not be greater than points used',
					order: { ...order, initial_status },
					stepStatus: StepStatus.cancel_points_EXCEEDS,
					response: {
						status: false,
						message: 'Redeem Points must not be greater than points used',
					},
				};
			}
			order = { ...order, cancel_points: reqBody.cancel_points };
		}

		let refundStatus = 'PARTIAL_REFUNDED';
		let refundMessage = 'Transaction has been partially refunded';
		if (refundAmount + totalRefunded === order.amount) {
			refundStatus = 'REFUNDED';
			refundMessage = 'Transaction has been refunded';
		}
		const acquirerData = await Acquirer.findById(order.acquirer_id, { type: 1, name: 1, code: 1 }).lean();
		const [acq, mode] = acquirerData?.type?.split('.') ?? [];
		if (!acq || !mode) {
			console.error(`Invalid acquirer type format for ${acquirerData?.name}: ${acquirerData?.type}. Skipping.`);
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: `Invalid acquirer type format for ${acquirerData?.name}: ${acquirerData?.type}.`,
				order: { ...order, initial_status },
				stepStatus: StepStatus.ACQ_TYPE_INVALID,
				response: {
					error: 'Invalid acquirer type format',
					details: `Invalid acquirer type format for ${acquirerData?.name}: ${acquirerData?.type}.`,
				},
			};
		}

		const formattedMode = mode.toUpperCase();
		if (!['SEAMLESS', 'NONSEAMLESS'].includes(formattedMode)) {
			console.error(`Invalid mode for acquirer ${acquirerData?.name}: ${formattedMode}. Skipping.`);
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: `Invalid mode for acquirer ${acquirerData?.name}: ${formattedMode}.`,
				order: { ...order, initial_status },
				stepStatus: StepStatus.ACQ_MODE_INVALID,
				response: {
					error: 'Invalid acquirer mode',
					details: `Invalid mode for acquirer ${acquirerData?.name}: ${formattedMode}.`,
				},
			};
		}
		const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);

		// OrderJourney: Refund Initiated
		try {
			const pointsSuffix = reqBody.cancel_points ? ' + ' + reqBody.cancel_points + ' points' : '';
			await new OrderJourney({
				orderid: order._id,
				title: 'Refund Initiated — ' + order.curr_code + ' ' + refundAmount / 100 + pointsSuffix,
			}).save();
		} catch (error_) {
			console.error('Failed to save refund journey (initiated):', error_?.message);
		}

		// OrderJourney: Refund Request Sent to Acquirer
		try {
			await new OrderJourney({
				orderid: order._id,
				title: `Refund Request Sent to ${acquirerData?.name || 'Acquirer'}`,
			}).save();
		} catch (error_) {
			console.error('Failed to save refund journey (request sent):', error_?.message);
		}

		const refundResponse = await client.refund(reqId, order, order.acquirer_info, refundAmount);
		await extraLogger(
			reqId,
			order,
			refundResponse,
			`ACQUIRER_(${acq.toUpperCase()}, ${formattedMode})_REFUND_RESPONSE`
		);

		if (!refundResponse?.success) {
			// 422, not 500: the request was well-formed and we reached the acquirer — the
			// acquirer refused it. Observed with CCAvenue declining a below-minimum refund
			// ("Refund not allowed."), which a 500 turns into a false server alarm and
			// invites the merchant to retry a request that will never succeed.
			//
			// `error_code` used to be passed as the HTTP status. Acquirers put their OWN
			// code there — CCAvenue sends 'REFUND_FAILED' — which matched no branch in the
			// controller and fell through to ApiError.internal. Worse, an acquirer code
			// that happens to look like an HTTP status ('404') would have become one. The
			// acquirer's code now travels in the body, where it belongs.

			// Log response-received + failed (init steps already logged above)
			await logRefundJourney({
				orderId: order._id,
				acquirerName: acquirerData?.name,
				refundAmount,
				currency: order.curr_code,
				cancelPoints: reqBody.cancel_points,
				acquirerResponse: refundResponse,
				finalStatus: 'REFUND_FAILED',
				skipInit: true,
			});

			return {
				success: false,
				statusCode: HttpStatus.UNPROCESSABLE_ENTITY,
				message: refundResponse?.message || 'Refund failed at acquirer',
				order: { ...order, initial_status },
				stepStatus: StepStatus.REFUND_FAILED,
				response: {
					status: false,
					message: refundResponse?.message || 'Refund failed at acquirer',
					...(refundResponse?.error_code ? { error_code: refundResponse.error_code } : {}),
				},
			};
		}

		let updatePayload;
		let refundRecordStatus = refundStatus; //NOSONAR // Default to calculated status
		let shouldIncrementAmount = true;

		// Handle different acquirer response status codes
		switch (refundResponse.status_code) {
			case 'REFUND_PENDING':
			case 'PARTIAL_REFUND_PENDING':
				// Pending refunds - don't increment refunded_amount yet
				updatePayload = { status: refundResponse.status_code };
				refundRecordStatus = refundResponse.status_code;
				shouldIncrementAmount = false;
				break;

			case 'REFUNDED':
			case 'PARTIAL_REFUNDED':
			case 'REFUND_SUCCESS':
			case 'CAPTURED': // Some acquirers return CAPTURED for successful refunds
				// Successful refunds - increment refunded_amount
				if (refundAmount === 0 && order.amount === 100) {
					refundStatus = 'REFUNDED';
				}
				if (xlsPointsData?.used > xlsPointsData?.cancel_points) {
					refundStatus = 'PARTIAL_REFUNDED';
				}
				if (
					(xlsPointsData?.remaining_cancel_points - reqBody.cancel_points <= 0 ||
						xlsPointsData?.remaining_cancel_points === 0) &&
					refundAmount + totalRefunded >= order.amount
				) {
					refundStatus = 'REFUNDED';
				}
				updatePayload = {
					status: refundStatus, // Use calculated status (REFUNDED/PARTIAL_REFUNDED)
					$inc: { refunded_amount: refundAmount },
				};

				refundRecordStatus = refundStatus;
				shouldIncrementAmount = true; //NOSONAR
				break;

			case 'REFUND_FAILED':
			case 'DECLINED':
			case 'FAILED':
			case 'ERROR':
				// Failed refunds - don't increment amount, update status to failed
				updatePayload = { status: 'REFUND_FAILED' };
				refundRecordStatus = 'REFUND_FAILED';
				shouldIncrementAmount = false;
				break;

			default:
				// Unknown status - log warning and treat as pending for safety
				console.warn(`Unknown refund status code from acquirer: ${refundResponse.status_code} for order ${order._id}`);
				updatePayload = { status: 'REFUND_PENDING' };
				refundRecordStatus = 'REFUND_PENDING';
				shouldIncrementAmount = false;
				break;
		}

		// Calculate remaining amount based on whether we incremented
		const currentRefundedAmount = shouldIncrementAmount ? totalRefunded + refundAmount : totalRefunded;

		const remainingAmount = order.amount - currentRefundedAmount;

		// Extract refund ID - this is the key fix
		const refundId = refundResponse.refundid || refundResponse.payment_ref || refundResponse.id || '';

		//order status = refunded  && transaction should be full redemption
		let savedRefund;

		// Update order
		order = await Order.findByIdAndUpdate(order._id, updatePayload, { new: true, lean: true });

		savedRefund = await new RefundModel({
			trans_id: order.trans_id,
			amount: refundAmount,
			acq_refund_id: refundId,
			mrt_refund_id: mrt_refund_id,
			reason: reqBody.reason,
			total_amount: order.amount,
			remaining_amnt: remainingAmount,
			status: refundRecordStatus,
			currency: order.curr_code,
			acquirer_status_code: refundResponse.status_code,
			cancel_points: refundResponse.cancel_points || 0,
			remaining_cancel_points:
				xlsPointsData && reqBody.cancel_points
					? parseFloat((xlsPointsData?.used - (xlsPointsData?.cancel_points + reqBody.cancel_points)).toFixed(2))
					: xlsPointsData
						? parseFloat((xlsPointsData?.used - xlsPointsData?.cancel_points).toFixed(2))
						: null,
			raw_response: refundResponse.raw_response || refundResponse || '',
			requestID: refundResponse.raw_response?.requestID || refundResponse.requestID || '',
			mid: order?.merchant?.mid || '',
		}).save();

		// Calculate new values in JavaScript with proper rounding to avoid MongoDB floating-point errors
		const currentCancelPoints = xlsPointsData?.cancel_points || 0;
		const currentRemainingCancelPoints = xlsPointsData?.remaining_cancel_points ?? xlsPointsData?.used ?? 0;

		const newCancelPoints = parseFloat((currentCancelPoints + (reqBody.cancel_points || 0)).toFixed(2));
		const newRemainingCancelPoints = parseFloat(
			(currentRemainingCancelPoints - (reqBody.cancel_points || 0)).toFixed(2)
		);

		// Use $set instead of $inc to avoid MongoDB floating-point arithmetic
		await XlsPoints.updateOne(
			{ orderId: order._id },
			{
				$set: {
					IsCancel: true,
					cancel_points: newCancelPoints,
					remaining_cancel_points: newRemainingCancelPoints,
				},
			}
		);

		// Determine response message and success status
		let responseMessage = refundMessage;
		let isSuccess = true;

		if (['REFUND_FAILED', 'DECLINED', 'FAILED', 'ERROR'].includes(refundResponse.status_code)) {
			responseMessage = 'Refund Failed"';
			isSuccess = false;
		} else if (['REFUND_PENDING', 'PARTIAL_REFUND_PENDING'].includes(refundResponse.status_code)) {
			responseMessage = 'Refund is being processed and will be updated shortly';
		}

		// OrderJourney: Final refund status (init steps already logged above)
		await logRefundJourney({
			orderId: order._id,
			acquirerName: acquirerData?.name,
			refundAmount,
			currency: order.curr_code,
			cancelPoints: reqBody.cancel_points,
			acquirerResponse: refundResponse,
			finalStatus: refundRecordStatus,
			skipInit: true,
		});

		const formattedDate = formatTimestamp(savedRefund.createdAt);

		return {
			success: isSuccess,
			statusCode: isSuccess ? HttpStatus.OK : HttpStatus.BAD_GATEWAY,
			message: responseMessage,
			response: {
				id: savedRefund._id,
				status: isSuccess,
				status_code: refundRecordStatus,
				acquirer_status_code: refundResponse.status_code, // Include original acquirer status
				txn_detail: {
					txn_id: order.trans_id,
					refund_id: refundId,
					mrt_refund_id: mrt_refund_id,
					cancel_points: refundResponse.cancel_points || order.cancel_points,
					remaining_cancel_points:
						xlsPointsData && reqBody.cancel_points
							? parseFloat((xlsPointsData?.used - (xlsPointsData?.cancel_points + reqBody.cancel_points)).toFixed(2))
							: xlsPointsData
								? parseFloat((xlsPointsData?.used - xlsPointsData?.cancel_points).toFixed(2))
								: null,
					txn_amount: order.amount,
					tax_amount: null,
					amount: refundAmount,
					surcharge_amount: null,
					status: refundRecordStatus,
					order_id: order._id,
					net_amount: order.amount,
					remaining_amnt: remainingAmount > 0 ? remainingAmount : '',
					gateway: acquirerData.name || order.acquirer_name || '',
					error_message: isSuccess ? '' : refundResponse.message || '',
					error_code: isSuccess ? '' : refundResponse.status_code || '',
					currency: order.curr_code,
					created: order.createdAt,
				},
				raw_response: refundResponse.raw_response || refundResponse,
				refund_createdAt: formattedDate,
				message: responseMessage,
			},
			order: { ...order, initial_status },
			stepStatus: isSuccess ? StepStatus.REFUND_CREATED : StepStatus.REFUND_FAILED,
		};
	} catch (err) {
		console.error('Error in refundOrderService:', err);
		await extraLogger(
			reqId,
			{ trans_id: reqBody.transaction_id, merchant: { mid: reqBody.merchant.id } },
			{ error: JSON.stringify(err) },
			extraLoggerTypes.REFUND_ERROR,
			logType.error
		);

		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: 'An error occurred while processing the refund. Please try again later.',
			stepStatus: StepStatus.REFUND_FAILED,
			response: {
				status: false,
				message: 'An error occurred while refunding',
				isCatchError: true,
				error: err.message,
				status_codes: HttpStatus.INTERNAL_SERVER_ERROR,
			},
			order: { trans_id: reqBody.transaction_id },
		};
	}
}

async function refundOrderv1Service(reqBody, reqId) {
	//NOSONAR
	try {
		let order = await Order.findOne({ trans_id: reqBody.transaction_id }).lean();
		if (!order) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Order not found',
				stepStatus: StepStatus.ORDER_NOT_FOUND,
				response: {
					status: false,
					message: 'Order not found',
				},
				order: { trans_id: reqBody.transaction_id },
			};
		}

		// Points context — needed to validate/settle cancel_points (same as refundOrderService)
		const xlsPointsData = await XlsPoints.findOne({ orderId: order._id }).lean();
		if (xlsPointsData) {
			order = { ...order, xlsPointsData };
		}

		// A refund is already in flight at the acquirer — block further refunds until it
		// settles, otherwise the pending amount would be refunded twice. Same rule as
		// refundOrderService, which keeps REFUND_PENDING out of its allowed statuses.
		if (['REFUND_PENDING', 'PARTIAL_REFUND_PENDING'].includes(order.status)) {
			await saveRefundJourney(order._id, `Refund Rejected — a refund is already pending (${order.status})`, {
				source: 'OUR_END',
				code: 'REFUND_ALREADY_PENDING',
				message: 'A refund is already in progress for this transaction',
				step: 'REFUND_VALIDATION',
			});
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'A refund is already in progress for this transaction',
				stepStatus: StepStatus.ORDER_STATE_INVALID,
				response: {
					status: false,
					message: 'A refund is already in progress for this transaction. Please wait until it is processed.',
				},
				order,
			};
		}

		if (!['CAPTURED', 'PARTIAL_REFUNDED', 'REFUNDED', 'REFUND_FAILED'].includes(order.status)) {
			// Payment never succeeded — there is nothing to refund. Statuses are matched
			// case-insensitively because legacy orders carry mixed-case values ('Failed').
			const failedPaymentStatuses = [
				'FAIL',
				'FAILED',
				'DECLINED',
				'ISSUER_DECLINE',
				'REJECT',
				'TIMEOUT',
				'CANCEL',
				'CANCELLED',
			];
			if (failedPaymentStatuses.includes(String(order.status || '').toUpperCase())) {
				await saveRefundJourney(order._id, `Refund Rejected — transaction is in failed state (${order.status})`, {
					source: 'OUR_END',
					code: 'TRANSACTION_FAILED',
					message: 'Refund cannot be initiated for a failed transaction.',
					step: 'REFUND_VALIDATION',
				});
				return {
					success: false,
					statusCode: HttpStatus.BAD_REQUEST,
					message:
						"Only orders with status 'CAPTURED', 'PARTIAL_REFUNDED', 'REFUNDED', or 'REFUND_FAILED' can be refunded",
					stepStatus: StepStatus.ORDER_STATE_INVALID,
					response: {
						status: false,
						message:
							"Only orders with status 'CAPTURED', 'PARTIAL_REFUNDED', 'REFUNDED', or 'REFUND_FAILED' can be refunded",
					},
					order,
				};
			}
			await saveRefundJourney(order._id, `Refund Rejected — order status ${order.status} not refundable`, {
				source: 'OUR_END',
				code: 'ORDER_STATE_INVALID',
				message: `Order status ${order.status} is not eligible for refund`,
				step: 'REFUND_VALIDATION',
			});
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message:
					"Only orders with status 'CAPTURED', 'PARTIAL_REFUNDED', 'REFUNDED', or 'REFUND_FAILED' can be refunded",
				stepStatus: StepStatus.ORDER_STATE_INVALID,
				response: {
					status: false,
					message:
						"Only orders with status 'CAPTURED', 'PARTIAL_REFUNDED', 'REFUNDED', or 'REFUND_FAILED' can be refunded",
				},
				order,
			};
		}

		const acquirer_statuses = await Acquirer.findById(order.acquirer_id).lean();
		if (!acquirer_statuses?.status_mapping) {
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Refund Status Mapping Failed',
				stepStatus: StepStatus.STATUS_MAPPING_FAILED,
				response: {
					status: false,
					message: 'Refund Status Mapping Failed',
				},
				order,
			};
		}

		let refundAmount;
		let refundflag;
		let remainingAmount;

		// cancel_points is optional and may legitimately be 0. When it is supplied,
		// `amount` is allowed to be 0 (points-only refund) — same rule the shared
		// createRefundSchema enforces and that refundOrderService already follows.
		const hasCancelPoints = reqBody.cancel_points !== null && reqBody.cancel_points !== undefined;

		if (Number(reqBody.amount) > order.amount) {
			return {
				success: false,
				statusCode: HttpStatus.UNPROCESSABLE_ENTITY,
				message: 'Refund amount cannot more than actual amount',
				stepStatus: StepStatus.REFUND_AMOUNT_EXCEEDS,
				response: {
					status: false,
					message: 'Refund amount cannot more than actual amount',
				},
			};
		}

		if (Number(reqBody.amount) <= 0 && !hasCancelPoints) {
			return {
				success: false,
				statusCode: HttpStatus.UNPROCESSABLE_ENTITY,
				message: 'Refund amount must be greater than 0',
				stepStatus: StepStatus.REFUND_AMOUNT_NEGATIVE,
				response: {
					status: false,
					message: 'Refund amount must be greater than 0',
				},
				order,
			};
		} else {
			// Failed refunds returned nothing to the customer, so they don't reduce what is left
			const refund_detail = await RefundModel.aggregate([
				{ $match: { trans_id: reqBody.transaction_id, status: { $ne: 'REFUND_FAILED' } } },
				{ $group: { _id: null, amount: { $sum: '$amount' } } },
			]);

			const totalRefunded = refund_detail.length > 0 ? Number(refund_detail[0].amount) : 0;

			// Only the amount not yet refunded can be refunded — same rule as refundOrderService.
			// This also closes a fully refunded order, so it can never go back to partial.
			if (totalRefunded + Number(reqBody.amount) > order.amount) {
				await saveRefundJourney(
					order._id,
					`Refund Rejected — amount ${reqBody.amount / 100} exceeds remaining ${(order.amount - totalRefunded) / 100}`,
					{
						source: 'OUR_END',
						code: 'REFUND_AMOUNT_EXCEEDS',
						message: 'Refund amount exceeds original order amount',
						step: 'REFUND_VALIDATION',
					}
				);
				return {
					success: false,
					statusCode: HttpStatus.UNPROCESSABLE_ENTITY,
					message: 'Refund amount exceeds original order amount',
					stepStatus: StepStatus.REFUND_AMOUNT_EXCEEDS,
					response: {
						status: false,
						message: 'Refund amount exceeds original order amount',
					},
					order,
				};
			}

			refundAmount = reqBody.amount;
			remainingAmount = order.amount - (totalRefunded + Number(reqBody.amount));
			refundflag = remainingAmount > 0 ? 'PARTIAL_REFUNDED' : 'REFUNDED'; //NOSONAR
		}

		// Expose the requested points to the acquirer client (ngenius reads order.cancel_points)
		if (hasCancelPoints) {
			order = { ...order, cancel_points: reqBody.cancel_points };
		}

		const [acq, mode] = (acquirer_statuses?.type ?? '').split('.');
		if (!acq || !mode) {
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Invalid acquirer type format',
				stepStatus: StepStatus.ACQ_TYPE_INVALID,
				response: {
					error: 'Invalid acquirer type format',
					details: `Invalid acquirer type format for ${acquirer_statuses?.name}: ${acquirer_statuses?.type}.`,
				},
				order,
			};
		}

		const formattedMode = mode.toUpperCase();
		const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);
		if (!client || typeof client.refund !== 'function') {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'refund not available',
				stepStatus: StepStatus.REFUND_NOT_AVAILABLE,
				response: {
					error: 'refund not available',
					details: `refund not available for ${acquirer_statuses?.name}: ${acquirer_statuses?.type}.`,
				},
				order,
			};
		}

		// OrderJourney: Refund Initiated
		try {
			const pointsSuffix = reqBody.cancel_points ? ` + ${reqBody.cancel_points} points` : '';
			await new OrderJourney({
				orderid: order._id,
				title: `Refund Initiated — ${order.curr_code} ${refundAmount / 100}${pointsSuffix}`,
			}).save();
		} catch (error_) {
			console.error('Failed to save refund journey (initiated):', error_?.message);
		}

		// OrderJourney: Refund Request Sent to Acquirer
		try {
			await new OrderJourney({
				orderid: order._id,
				title: `Refund Request Sent to ${acquirer_statuses?.name || 'Acquirer'}`,
			}).save();
		} catch (error_) {
			console.error('Failed to save refund journey (request sent):', error_?.message);
		}

		const acquirerResponse = await client.refund(reqId, order, order.acquirer_info, refundAmount);
		await extraLogger(reqId, order, acquirerResponse, `ACQUIRER_RESPONSE_FOR_${acq.toUpperCase()}`);

		if (!acquirerResponse.success) {
			// Log response-received + failed (init steps already logged above)
			await logRefundJourney({
				orderId: order._id,
				acquirerName: acquirer_statuses?.name,
				refundAmount,
				currency: order.curr_code,
				cancelPoints: reqBody.cancel_points,
				acquirerResponse,
				finalStatus: 'REFUND_FAILED',
				skipInit: true,
			});
			return {
				success: false,
				statusCode: HttpStatus.BAD_GATEWAY,
				message: acquirerResponse.message || 'Failed to Refund',
				stepStatus: StepStatus.REFUND_FAILED,
				response: {
					error: 'Failed to Refund at Acquirer',
					details: `${acquirerResponse.message || 'No additional details provided'}`,
				},
				order,
			};
		}

		const dbstatus = acquirer_statuses.status_mapping.filter((dt) => dt.aqcode === acquirerResponse.status_code);
		if (dbstatus.length === 0) {
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Refund Status Mapping Failed2',
				stepStatus: StepStatus.STATUS_MAPPING_FAILED,
				response: {
					error: 'Refund Status Mapping Failed',
					details: `No status mapping found for acquirer status code ${acquirerResponse.status_code} from ${acquirer_statuses?.name}.`,
				},
				order,
			};
		}

		const dbstatus_codes = await StatusCode.findOne({ code: dbstatus[0].code }).lean();
		if (!dbstatus_codes) {
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Refund Status Mapping Failed3',
				stepStatus: StepStatus.STATUS_MAPPING_FAILED,
				response: {
					status: false,
					message: 'Refund Status Mapping Failed1',
				},
				order,
			};
		}
		// status_mapping has no partial-refund code (Juspay maps SUCCESS → REFUNDED), so a
		// refund that leaves an amount on the order is downgraded here. The acquirer's own
		// running total wins; our remaining amount is the fallback when it doesn't send one.
		// A REFUNDED order is final and never goes back to partial.
		let refundStatus = dbstatus_codes;
		const isPartialRefund = acquirerResponse.is_partial_refund ?? remainingAmount > 0;
		if (dbstatus_codes.abbreviation === 'REFUNDED' && isPartialRefund && order.status !== 'REFUNDED') {
			refundStatus = (await StatusCode.findOne({ abbreviation: 'PARTIAL_REFUNDED' }).lean()) || {
				...dbstatus_codes,
				abbreviation: 'PARTIAL_REFUNDED',
			};
		}

		// Validate status update using isValidStatusUpdate
		const newStatus = refundStatus.abbreviation;

		if (isValidStatusUpdate(order.status, newStatus)) {
			// Update order only if status update is valid
			await Order.updateOne(
				{ _id: order._id },
				{
					status: refundStatus.abbreviation,
					message: refundStatus.message,
					supplier_message: acquirerResponse.message,
				}
			);
		} else {
			console.warn(
				`Invalid status update attempt for order ${order._id}: ${order.status} -> ${newStatus}. Status update blocked.`
			);
			// Don't update the order status if the transition is not valid
		}

		// Points remaining after this refund settles the requested cancel_points
		let remainingCancelPoints = null;
		if (xlsPointsData) {
			const settledPoints = (xlsPointsData.cancel_points || 0) + (reqBody.cancel_points || 0);
			remainingCancelPoints = parseFloat((xlsPointsData.used - settledPoints).toFixed(2));
		}

		const savedRefund = await new RefundModel({
			trans_id: order.trans_id,
			amount: refundAmount,
			unique_request_id: acquirerResponse.unique_request_id || acquirerResponse.refundid || '',
			reason: reqBody.reason,
			total_amount: order.amount,
			remaining_amnt: remainingAmount,
			status: refundStatus.abbreviation,
			currency: order.curr_code,
			cancel_points: acquirerResponse.cancel_points || reqBody.cancel_points || 0,
			remaining_cancel_points: remainingCancelPoints,
			mid: order?.merchant?.mid || '',
		}).save();

		// Settle points on the xlsPoints record. Computed in JS (not $inc) to avoid
		// MongoDB floating-point drift — same approach as refundOrderService.
		// Only runs when points are actually being cancelled (cancel_points: 0 is a no-op).
		if (xlsPointsData && reqBody.cancel_points > 0) {
			const currentRemainingCancelPoints = xlsPointsData.remaining_cancel_points ?? xlsPointsData.used ?? 0;
			await XlsPoints.updateOne(
				{ orderId: order._id },
				{
					$set: {
						IsCancel: true,
						cancel_points: parseFloat(((xlsPointsData.cancel_points || 0) + (reqBody.cancel_points || 0)).toFixed(2)),
						remaining_cancel_points: parseFloat(
							(currentRemainingCancelPoints - (reqBody.cancel_points || 0)).toFixed(2)
						),
					},
				}
			);
		}

		// OrderJourney: Final refund status (init steps already logged above)
		await logRefundJourney({
			orderId: order._id,
			acquirerName: acquirer_statuses?.name,
			refundAmount,
			currency: order.curr_code,
			cancelPoints: reqBody.cancel_points,
			acquirerResponse,
			finalStatus: refundStatus.abbreviation === 'CAPTURED' ? refundflag : refundStatus.abbreviation,
			skipInit: true,
		});

		if (
			['CAPTURED', 'REFUND_PENDING', 'REFUND_FAILED', 'REFUNDED', 'PARTIAL_REFUNDED'].includes(
				refundStatus.abbreviation
			)
		) {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				message: 'Payment refunded Successfully',
				response: {
					id: savedRefund._id,
					status: true,
					status_code: acquirerResponse.status_code,
					refund_status: refundStatus.abbreviation,
					payment_ref: acquirerResponse.payment_ref || '',
					payment_id: acquirerResponse.payment_id || '',
					unique_request_id: acquirerResponse.unique_request_id || '',
					txn_detail: {
						txn_id: order.trans_id,
						txn_amount: order.amount,
						tax_amount: null,
						surcharge_amount: null,
						cancel_points: acquirerResponse.cancel_points || order.cancel_points || 0,
						remaining_cancel_points: remainingCancelPoints,
						status: acquirerResponse.status_code,
						order_id: order._id,
						net_amount: order.amount,
						gateway: order.acquirer_name,
						error_message: '',
						error_code: '',
						currency: order.curr_code,
						created: order.createdAt,
					},
					refund_details: acquirerResponse.refund_details,
					payment_gateway_response: acquirerResponse.payment_gateway_response,
					raw_response: acquirerResponse.raw_response || acquirerResponse,
				},
				order,
				stepStatus: StepStatus.REFUND_CREATED,
			};
		} else {
			return {
				success: false,
				statusCode: HttpStatus.BAD_GATEWAY,
				message: 'Transaction Fail',
				stepStatus: StepStatus.REFUND_FAILED,
				response: {
					status: false,
					message: 'Refund Status Mapping Failed',
				},
				order,
			};
		}
	} catch (err) {
		console.error('Error in Refund :', err);
		await extraLogger(
			reqId,
			{ trans_id: reqBody.transaction_id },
			{ error: JSON.stringify(err) },
			extraLoggerTypes.REFUND_ERROR,
			logType.error
		);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: 'Error in refund',
			stepStatus: StepStatus.REFUND_FAILED,
			response: {
				status: false,
				message: 'Error in refund',
			},
			order: { trans_id: reqBody.transaction_id },
		};
	}
}

async function refundOrderv12Service(reqBody, reqId) {
	try {
		const order = await Order.findOne({ trans_id: reqBody.transaction_id }).lean();
		if (!order) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Order not found',
				stepStatus: StepStatus.ORDER_NOT_FOUND,
			};
		}
		if (!['CAPTURED', 'PARTIAL_REFUNDED', 'REFUND_PENDING', 'REFUNDED', 'REFUND_FAILED'].includes(order.status)) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Refund not allowed in current order status2',
				stepStatus: StepStatus.REFUND_FAILED,
			};
		}
		if (!reqBody.amount) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Refund amount is required',
				stepStatus: StepStatus.REFUND_AMOUNT_REQUIRED,
			};
		}
		const total_refund = order.refunded_amount || 0;
		let refundAmount = Number(reqBody.amount || 0);
		if (order.amount - total_refund <= 0 || total_refund + refundAmount > order.amount) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Refund amount cannot exceed actual amount',
				stepStatus: StepStatus.REFUND_AMOUNT_EXCEEDS,
			};
		}
		let remainingAmount = order.amount - (total_refund + refundAmount);
		let refundflag = 'PARTIAL_REFUNDED';
		let message = 'Transaction has been partially refunded';
		if (remainingAmount === 0) {
			refundflag = 'REFUNDED';
			message = 'Transaction has been refunded';
		}
		const acquirer_statuses = await Acquirer.findById(order.acquirer_id, { type: 1 }).lean();
		const [acq, mode] = (acquirer_statuses?.type ?? '').split('.');
		if (!acq || !mode) {
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Invalid acquirer type format',
				stepStatus: StepStatus.ACQ_TYPE_INVALID,
			};
		}
		const formattedMode = mode.toUpperCase();
		const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);
		if (!client || typeof client.refund !== 'function') {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'refund not available',
				stepStatus: StepStatus.REFUND_NOT_AVAILABLE,
			};
		}

		// OrderJourney: Refund Initiated
		const acquirerResponse = await client.refund(reqId, order, order.acquirer_info, refundAmount);

		let status = true;
		if (!acquirerResponse.success || acquirerResponse.status_code === 'REFUND_FAILED') {
			status = false;
			refundflag = acquirerResponse.status_code || 'REFUND_FAILED';
			remainingAmount = order.amount - total_refund;
			message = acquirerResponse.message || 'Refund failed';
		} else if (
			acquirerResponse.status_code === 'REFUND_PENDING' ||
			acquirerResponse.status_code === 'PARTIAL_REFUND_PENDING'
		) {
			refundflag = acquirerResponse.status_code;
			await Order.updateOne({ _id: order._id }, { status: refundflag });
		} else {
			await Order.updateOne({ _id: order._id }, { status: refundflag, $inc: { refunded_amount: refundAmount } });
		}
		const savedRefund = await new RefundModel({
			trans_id: order.trans_id,
			amount: refundAmount,
			reason: reqBody.reason,
			total_amount: order.amount,
			remaining_amnt: remainingAmount,
			status: refundflag,
			currency: order.curr_code,
			mid: order?.merchant?.mid || '',
		}).save();

		// OrderJourney: full refund lifecycle in one call
		await logRefundJourney({
			orderId: order._id,
			acquirerName: acquirer_statuses?.name,
			refundAmount,
			currency: order.curr_code,
			acquirerResponse,
			finalStatus: refundflag,
		});

		return {
			success: status,
			statusCode: status ? HttpStatus.OK : HttpStatus.BAD_GATEWAY,
			message,
			data: {
				id: savedRefund._id,
				status,
				status_code: refundflag,
				txn_detail: {
					txn_id: order.trans_id,
					refund_id: acquirerResponse.refundid,
					txn_amount: order.amount,
					tax_amount: null,
					surcharge_amount: null,
					status: refundflag,
					order_id: order._id,
					net_amount: order.amount,
					gateway: order.acquirer_name,
					error_message: '',
					error_code: '',
					currency: order.curr_code,
					created: order.createdAt,
				},
				message,
			},
			order,
			stepStatus: StepStatus.REFUND_CREATED,
		};
	} catch (err) {
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: 'An error occurred while refunding',
			stepStatus: StepStatus.REFUND_FAILED,
		};
	}
}

async function refundOrderv11Service(reqBody, reqId) {
	//NOSONAR
	try {
		const order = await Order.findOne({ trans_id: reqBody.transaction_id }).lean();
		if (!order) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Order not found',
				stepStatus: StepStatus.ORDER_NOT_FOUND,
				response: {
					status: false,
					message: 'Order not found',
				},
				order: { trans_id: reqBody.transaction_id },
			};
		}
		if (!['CAPTURED', 'PARTIAL_REFUNDED', 'REFUND_PENDING', 'REFUNDED'].includes(order.status)) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Refund Failed',
				stepStatus: StepStatus.REFUND_FAILED,
				response: {
					status: false,
					message: 'Refund Failed',
				},
			};
		}
		const acquirer_statuses = await Acquirer.findById(order.acquirer_id).lean();
		if (!acquirer_statuses?.status_mapping) {
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Refund Status Mapping Failed1',
				stepStatus: StepStatus.STATUS_MAPPING_FAILED,
				response: {
					status: false,
					message: 'Refund Status Mapping Failed1',
				},
			};
		}
		let refundAmount, refundflag, remainingAmount;
		if (Number(reqBody.amount) > order.amount) {
			return {
				success: false,
				statusCode: HttpStatus.UNPROCESSABLE_ENTITY,
				message: 'Refund amount cannot more than actual amount',
				stepStatus: StepStatus.REFUND_AMOUNT_EXCEEDS,
			};
		}
		if (Number(reqBody.amount) <= 0) {
			refundAmount = order.amount;
			refundflag = 'REFUNDED';
			remainingAmount = 0;
		} else {
			const refund_detail = await RefundModel.aggregate([
				{ $match: { trans_id: reqBody.transaction_id } },
				{ $group: { _id: null, amount: { $sum: '$amount' } } },
			]);
			const totalRefunded = refund_detail.length > 0 ? Number(refund_detail[0].amount) : 0;
			if (order.amount === totalRefunded + Number(reqBody.amount)) {
				refundAmount = reqBody.amount;
				refundflag = 'REFUNDED';
			} else {
				refundAmount = reqBody.amount;
				refundflag = 'PARTIAL_REFUNDED';
			}
			remainingAmount = order.amount - (totalRefunded + Number(reqBody.amount));
		}
		const [acq, mode] = (acquirer_statuses?.type ?? '').split('.');
		if (!acq || !mode) {
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Invalid acquirer type format',
				stepStatus: StepStatus.ACQ_TYPE_INVALID,
			};
		}
		const formattedMode = mode.toUpperCase();
		const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);
		if (!client || typeof client.refund !== 'function') {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'refund not available',
				stepStatus: StepStatus.REFUND_NOT_AVAILABLE,
			};
		}

		// OrderJourney: Refund Initiated
		try {
			await new OrderJourney({
				orderid: order._id,
				title: `Refund Initiated — ${order.curr_code} ${refundAmount / 100}`,
			}).save();
		} catch (error_) {
			console.error('Failed to save refund journey (initiated):', error_?.message);
		}

		// OrderJourney: Refund Request Sent to Acquirer
		try {
			await new OrderJourney({
				orderid: order._id,
				title: `Refund Request Sent to ${acquirer_statuses?.name || 'Acquirer'}`,
			}).save();
		} catch (error_) {
			console.error('Failed to save refund journey (request sent):', error_?.message);
		}

		const acquirerResponse = await client.refund(reqId, order, order.acquirer_info, refundAmount);

		if (!acquirerResponse.success) {
			// Log response-received + failed (init steps already logged above)
			await logRefundJourney({
				orderId: order._id,
				acquirerName: acquirer_statuses?.name,
				refundAmount,
				currency: order.curr_code,
				acquirerResponse,
				finalStatus: 'REFUND_FAILED',
				skipInit: true,
			});
			return {
				success: false,
				statusCode: HttpStatus.BAD_GATEWAY,
				message: acquirerResponse.message || 'error while cancelling payment',
				stepStatus: StepStatus.REFUND_FAILED,
			};
		}
		const dbstatus = acquirer_statuses.status_mapping.filter((dt) => dt.aqcode === acquirerResponse.status_code);
		if (dbstatus.length === 0) {
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Refund Status Mapping Failed2',
				stepStatus: StepStatus.STATUS_MAPPING_FAILED,
				response: {
					status: false,
					message: 'Refund Status Mapping Failed2',
				},
			};
		}
		const dbstatus_codes = await StatusCode.findOne({ code: dbstatus[0].code }).lean();
		if (!dbstatus_codes) {
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Refund Status Mapping Failed3',
				stepStatus: StepStatus.STATUS_MAPPING_FAILED,
				response: {
					status: false,
					message: 'Refund Status Mapping Failed3',
				},
			};
		}
		let newStatus;
		if (dbstatus_codes.abbreviation !== 'INVALID_AMT') {
			if (dbstatus_codes.abbreviation === 'CAPTURED') {
				newStatus = refundflag;
			} else {
				newStatus = dbstatus_codes.abbreviation;
			}
		} else {
			newStatus = 'REFUND_FAILED';
		}
		await Order.updateOne(
			{ _id: order._id },
			{
				status: newStatus,
				message: dbstatus_codes.message,
				supplier_message: acquirerResponse.message,
			}
		);
		const savedRefund = await new RefundModel({
			trans_id: order.trans_id,
			amount: refundAmount,
			reason: reqBody.reason,
			total_amount: order.amount,
			remaining_amnt: remainingAmount,
			status: dbstatus_codes.abbreviation,
			currency: order.curr_code,
			mid: order?.merchant?.mid || '',
		}).save();

		// OrderJourney: Final refund status (init steps already logged above)
		await logRefundJourney({
			orderId: order._id,
			acquirerName: acquirer_statuses?.name,
			refundAmount,
			currency: order.curr_code,
			acquirerResponse,
			finalStatus: dbstatus_codes.abbreviation === 'CAPTURED' ? refundflag : dbstatus_codes.abbreviation,
			skipInit: true,
		});

		if (['CAPTURED', 'REFUND_PENDING', 'REFUNDED', 'PARTIAL_REFUNDED'].includes(dbstatus_codes.abbreviation)) {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				message: 'Refund is ' + acquirerResponse.status_code,
				data: {
					id: savedRefund._id,
					status: true,
					txn_detail: {
						txn_id: order.trans_id,
						refund_id: acquirerResponse.refundid,
						txn_amount: order.amount,
						tax_amount: null,
						surcharge_amount: null,
						status: acquirerResponse.status_code,
						order_id: order._id,
						net_amount: order.amount,
						gateway: order.acquirer_name,
						error_message: '',
						error_code: '',
						currency: order.curr_code,
						created: order.createdAt,
					},
					data: acquirerResponse,
					payment_gateway_response: acquirerResponse.payment_gateway_response,
				},
				order,
				stepStatus: StepStatus.REFUND_CREATED,
			};
		} else if (dbstatus_codes.abbreviation === 'INVALID_AMT') {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Invalid Amount',
				stepStatus: StepStatus.REFUND_AMOUNT_INVALID,
				response: {
					status: false,
					message: 'Invalid Amount',
				},
			};
		} else {
			return {
				success: false,
				statusCode: HttpStatus.BAD_GATEWAY,
				message: 'Transaction Fail',
				stepStatus: StepStatus.REFUND_FAILED,
				response: {
					status: false,
					message: 'Refund Failed',
				},
			};
		}
	} catch (err) {
		console.error('Error in Refund :', err);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: 'Error in refund',
			stepStatus: StepStatus.REFUND_FAILED,
			response: {
				status: false,
				message: 'Error in refund',
			},
		};
	}
}

async function refundStatusService(reqBody) {
	try {
		const { mrt_refund_id, verifySupplier } = reqBody;

		if (!mrt_refund_id) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'mrt_refund_id is required',
				response: {
					status: false,
					message: 'mrt_refund_id is required',
				},
				stepStatus: StepStatus.REFUND_STATUS_INVALID_REQUEST,
				order: { mrt_refund_id: mrt_refund_id || 'N/A', merchant: reqBody.merchant }, //NOSONAR
			};
		}

		// Step 1: Find all refund records with this mrt_refund_id (since multiple merchants can use same mrt_refund_id)
		const refundRecords = await RefundModel.find({ mrt_refund_id }).lean();

		if (!refundRecords || refundRecords.length === 0) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Refund record not found with this mrt_refund_id',
				response: {
					status: false,
					message: 'Refund record not found',
				},
				stepStatus: StepStatus.REFUND_NOT_FOUND,
				order: { mrt_refund_id, merchant: reqBody.merchant },
			};
		}

		// Step 2: Extract all trans_ids from refund records
		const transIds = refundRecords.map((refund) => refund.trans_id);

		// Step 3: Find the order that matches both trans_id (from refunds) and merchant.mid
		const order = await Order.findOne({
			trans_id: { $in: transIds },
			'merchant.mid': reqBody.merchant.mid,
		}).lean();

		if (!order) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Order not found or does not belong to this merchant',
				response: {
					status: false,
					message: 'Order not found or does not belong to this merchant',
				},
				stepStatus: StepStatus.ORDER_NOT_FOUND,
				order: { mrt_refund_id, merchant: reqBody.merchant },
			};
		}

		// Step 4: Now find the correct refund record that matches this order's trans_id
		const refundRecord = refundRecords.find((refund) => refund.trans_id === order.trans_id);

		if (!refundRecord) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Refund record not found for this merchant',
				response: {
					status: false,
					message: 'Refund record not found for this merchant',
				},
				stepStatus: StepStatus.REFUND_NOT_FOUND,
				order: order,
			};
		}

		// Get acquirer data for gateway name
		const acquirerData = await Acquirer.findById(order.acquirer_id, { name: 1 }).lean();

		// Format the created date
		const formattedDate = formatTimestamp(refundRecord.createdAt);

		// Determine if the refund is successful or not
		const isSuccess = !['REFUND_FAILED', 'DECLINED', 'FAILED', 'ERROR'].includes(refundRecord.status);

		// Build response message
		let responseMessage = 'Transaction has been refunded';
		if (refundRecord.status === 'PARTIAL_REFUNDED') {
			responseMessage = 'Transaction has been partially refunded';
		} else if (!isSuccess) {
			responseMessage = 'Refund Failed';
		} else if (['REFUND_PENDING', 'PARTIAL_REFUND_PENDING'].includes(refundRecord.status)) {
			responseMessage = 'Refund is being processed and will be updated shortly';
		}

		// Build the response object
		const response = {
			id: refundRecord._id,
			status: isSuccess,
			status_code: refundRecord.status,
			acquirer_status_code: refundRecord.acquirer_status_code,
			txn_detail: {
				txn_id: order.trans_id,
				refund_id: refundRecord.acq_refund_id || '',
				mrt_refund_id: refundRecord.mrt_refund_id,
				txn_amount: refundRecord.total_amount,
				tax_amount: null,
				amount: refundRecord.amount,
				surcharge_amount: null,
				status: refundRecord.status,
				order_id: order._id,
				net_amount: refundRecord.total_amount,
				remaining_amnt: refundRecord.remaining_amnt || '',
				gateway: acquirerData?.name || order.acquirer_name || '',
				error_message: isSuccess ? '' : refundRecord.status || '',
				error_code: isSuccess ? '' : refundRecord.status || '',
				currency: refundRecord.currency,
				created: order.createdAt,
			},
			refund_createdAt: formattedDate,
			message: responseMessage,
		};

		// Include raw_response only if verifySupplier is true
		if (verifySupplier === true) {
			response.raw_response = refundRecord.raw_response || {};
		}

		return {
			success: isSuccess,
			statusCode: HttpStatus.OK,
			message: responseMessage,
			response: response,
			stepStatus: StepStatus.REFUND_STATUS_FETCHED,
			order: order,
		};
	} catch (err) {
		console.error('Error in refundStatusService:', err);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: 'Error fetching refund status',
			response: {
				status: false,
				message: 'Error fetching refund status',
			},
			stepStatus: StepStatus.REFUND_STATUS_FETCH_FAILED,
			order: { mrt_refund_id: reqBody.mrt_refund_id || 'N/A', merchant: reqBody.merchant },
		};
	}
}

// Failure reasons returned by processCardTokenPayment() so callers can tell a
// blocked card apart from one that simply could not be resolved. Both still
// return empty card fields, so existing `!resolved?.cardNumber` checks keep
// working unchanged.
const TOKEN_NOT_FOUND = 'TOKEN_NOT_FOUND';
const TOKEN_BLOCKED = 'TOKEN_BLOCKED';

// VP-3320 AC 19 — the ticket prescribes both strings verbatim. The customer-facing
// one is safe to show to the cardholder; the API one is what merchants integrate
// against, so neither may be reworded without updating the ticket.
const BLOCKED_TOKEN_CUSTOMER_ERROR = 'This card is currently unavailable for transactions. Please use another card.';
const BLOCKED_TOKEN_API_ERROR = 'Transaction failed. The card token is blocked.';

async function processCardTokenPayment(req) {
	try {
		const { card_token, payflow_id, cust_id, merchant } = req;

		// Only plain strings reach the lookup — an object like { "$ne": null } would match any token.
		// cust_id is required: a token can only be charged for the customer it was saved for.
		if (
			typeof card_token !== 'string' ||
			typeof payflow_id !== 'string' ||
			typeof cust_id !== 'string' ||
			!cust_id.trim()
		) {
			return { cardNumber: '', cardHolderName: '', cardExpiry: '', error: TOKEN_NOT_FOUND };
		}

		// Fetch order details
		// let order = await Order.findById(orderid).lean();

		const Merchant = require('../../database/models/merchant');
		const merchantInfo = await Merchant.findById(merchant._id).lean();

		// Validate card token
		const cardTokenData = {
			card_token: card_token,
			payflow_id: payflow_id,
		};
		let cardTokenDetails = await MrtCardTokenDetails.findOne({
			customer_id: cust_id,
			card_token: cardTokenData.card_token,
			payflow_id: cardTokenData.payflow_id,
			MID: merchant.mid,
			is_deleted: false,
		});

		// Token must exist for this merchant and not be soft-deleted.
		if (!cardTokenDetails) {
			return { cardNumber: '', cardHolderName: '', cardExpiry: '', error: TOKEN_NOT_FOUND };
		}

		// A blocked token must never resolve to a chargeable card. Checked here as
		// well as in validate_token (payment/util.js) so both the hosted checkout
		// and the direct S2S intent enforce the block.
		if (cardTokenDetails.is_blocked) {
			return { cardNumber: '', cardHolderName: '', cardExpiry: '', error: TOKEN_BLOCKED };
		}

		let mstCardDetails = await MstCardTokenDetails.findOne({
			_id: cardTokenDetails.card_id,
			is_deleted: false,
		});

		if (!mstCardDetails) {
			return { cardNumber: '', cardHolderName: '', cardExpiry: '', error: TOKEN_NOT_FOUND };
		}

		// The underlying vaulted card can be blocked independently of the
		// merchant's token — blocking it blocks every token pointing at it.
		if (mstCardDetails.is_blocked) {
			return { cardNumber: '', cardHolderName: '', cardExpiry: '', error: TOKEN_BLOCKED };
		}

		const key = Buffer.from(config.merchant_aes_key, 'hex');
		const salt = Buffer.from(merchantInfo.aes_salt, 'hex'); // Use merchant's salt as IV

		const decipher = crypto.createCipheriv('aes-256-gcm', key, salt);
		let decryptedCardDetails = decipher.update(mstCardDetails.enc_card_details, 'hex', 'utf8');
		// Note: Not calling final() as GCM auth tag is not appended during encryption

		// Parse pipe-separated card details: "Name | CardNumber | Expiry"
		const cardDetailsParts = decryptedCardDetails.split('|').map((part) => part.trim());

		if (cardDetailsParts.length < 3) {
			//throw ApiError.internal('Invalid card details format'); //Confirm with Pranit
		}

		// Extract card information from pipe-separated string
		const cardHolderName = cardDetailsParts[0];
		const cardNumber = cardDetailsParts[1];
		const cardExpiry = cardDetailsParts[2];

		return {
			cardNumber: cardNumber,
			cardHolderName: cardHolderName,
			cardExpiry: cardExpiry,
			// The mrt_card_token_details._id of the row this token resolved to.
			// Taken from the document itself, never from the caller-supplied
			// payflow_id, so the order always records the real _id.
			mrtCardTokenId: String(cardTokenDetails._id),
		};
	} catch (error) {
		console.error('Error in processCardTokenPayment:', error);
		return {
			cardNumber: '',
			cardHolderName: '',
			cardExpiry: '',
		};
	}
}

async function createPaymentForCardToken(reqBody) {
	try {
		let merchantInfo = await Merchant.findOne({ mid: reqBody.headers.mid }).lean();
		// let order = await Order.findById(reqBody.orderId).lean();

		// let acquirer;
		// if(merchantInfo?.rules?.length> 0){
		// 	acquirer = await rule_engine({ order, merchantInfo });
		// }else{
		// 	let acquirers = merchantInfo.acquirers.filter((acq) => acq.status).sort((a, b) => a.proprity - b.proprity);
		// 	acquirer = acquirers[0];
		// }

		let acquirers = merchantInfo.acquirers.filter((acq) => acq.status).sort((a, b) => a.proprity - b.proprity);
		let acquirer = acquirers[0];

		let acquirer_info = await Acquirer.findById(acquirer.name, {
			name: 1,
			type: 1,
		});

		await Order.findByIdAndUpdate(reqBody.orderId, {
			acquirer_id: acquirer_info._id,
			acquirer_type: acquirer_info.type,
			acquirer_info: acquirer.credential,
		});

		let securePaymentReq = {
			pay_type: 'CARDS',
			cardType: 'CC',
			cardNumber: reqBody.cardDetails.split(' | ')[1],
			cardHolder: reqBody.cardDetails.split(' | ')[0],
			cardExpiry: reqBody.cardDetails.split(' | ')[2],
			cardCvv: reqBody.cvv,
			saved_card_flag: 0,
			orderid: reqBody.orderId,
			acquirer: {
				_id:
					acquirer_info._id instanceof mongoose.Types.ObjectId
						? acquirer_info._id.toString()
						: String(acquirer_info._id),
				type: acquirer_info.type,
				name: acquirer_info.name,
			},
			merchant: {
				id:
					merchantInfo._id instanceof mongoose.Types.ObjectId ? merchantInfo._id.toString() : String(merchantInfo._id),
				mid: merchantInfo.mid,
				name: merchantInfo.business_name,
			},
			enc_card: reqBody.enc_req,
		};

		// Server-internal call to our own /api/payment/seamless: the same JWE the browser sends, bound to this order.
		let encryptedPayload = encryptCheckoutPayload(securePaymentReq, {
			aud: AUD.PAYMENT_SEAMLESS,
			tid: String(reqBody.orderId),
		});

		const finalPayload = {
			payload: encryptedPayload,
		};

		let response = await axios.post(appUrl + `/api/payment/seamless/${reqBody.orderId}`, finalPayload, {
			headers: {
				'Content-Type': 'application/json',
			},
		});

		//make here changes to call and render to the response.data.data.action_url
		if (response.data.success && response.data.data.action_url) {
			return {
				status: true,
				statusCode: HttpStatus.OK,
				message: 'Payment processing initiated successfully',
				data: {
					action_url: response.data.data.action_url,
				},
			};
		} else {
			return {
				status: false,
				statusCode: response.status || HttpStatus.BAD_REQUEST,
				message: response.data.message || 'Payment creation failed',
				data: response.data,
			};
		}
	} catch (error) {
		console.error('Error in createPaymentForCardToken:', error);

		// Handle API error response
		if (error.response?.data) {
			const errorData = error.response.data;
			// Check if response has view_name in data (error page render)
			if (errorData?.data?.view_name) {
				return {
					status: false,
					statusCode: errorData.statusCode || error.response.status || HttpStatus.BAD_REQUEST,
					message: errorData.message || errorData.data.message || 'Payment failed',
					render_type: 'render',
					render_data: {
						view_name: errorData.data.view_name,
						errormsg: errorData.data.errormsg || errorData.message,
					},
					order: errorData.order || null,
					stepStatus: errorData.stepStatus,
				};
			}

			// Check if response has render_type and render_data (alternative format)
			if (errorData.render_type === 'render' && errorData.render_data) {
				return {
					status: false,
					statusCode: errorData.statusCode || HttpStatus.BAD_REQUEST,
					message: errorData.message || 'Payment failed',
					render_type: errorData.render_type,
					render_data: errorData.render_data,
					order: errorData.order || null,
					stepStatus: errorData.stepStatus,
				};
			}

			// Handle regular error response
			return {
				status: false,
				statusCode: errorData.statusCode || error.response.status || HttpStatus.BAD_REQUEST,
				message: errorData.message || errorData.data.message || 'Payment creation failed',
				data: errorData.data || errorData,
				order: errorData.order || null,
			};
		}

		// Handle network or unexpected errors
		return {
			status: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: error.message || 'Error creating payment for card token',
		};
	}
}

// ── LEGACY BIN VALIDATION (disabled — new BIN config / evaluateBin only) ──
// // Why a BIN was denied by the binlist / merchantBinMapping check. Distinguishes
// // "not configured" (a default deny, overridable by an explicit ALLOW BIN range)
// // from "explicitly denied" (never overridable).
// const binDenyReasons = {
// 	NOT_REGISTERED: 'BIN_NOT_REGISTERED',
// 	NO_MAPPING: 'NO_MERCHANT_MAPPING',
// 	NOT_ALLOW_LISTED: 'NOT_IN_ALLOWED_LIST',
// 	BLOCKED_LIST: 'BLOCKED_LIST',
// 	TYPE_MISMATCH: 'TYPE_MISMATCH',
// 	ERROR: 'LOOKUP_ERROR',
// };
//
// // Deny reasons that mean "no configuration said yes", as opposed to
// // "configuration said no".
// const OVERRIDABLE_BIN_DENY_REASONS = new Set([
// 	binDenyReasons.NOT_REGISTERED,
// 	binDenyReasons.NO_MAPPING,
// 	binDenyReasons.NOT_ALLOW_LISTED,
// ]);
//
// // Explicit denials that an ALLOW range may still override, but only when the
// // range is the more specific rule (longer BIN prefix). A blocked 6-digit BIN
// // must not veto an explicitly allowed 8-digit sub-range carved out of it — that
// // is the whole point of an exception. Same longest-prefix ladder as
// // binRangeEvaluator/binEvaluator.
// const SPECIFICITY_BEATABLE_DENY_REASONS = new Set([binDenyReasons.BLOCKED_LIST, binDenyReasons.TYPE_MISMATCH]);
//
// /**
//  * Let an explicit ALLOW BIN range authorise a card the binlist /
//  * merchantBinMapping check denied.
//  *
//  * The grant applies when either:
//  *   - the denial was a default deny (BIN simply isn't registered/allow-listed), or
//  *   - the denial was explicit (blocked_list / card type) but was decided on a
//  *     SHORTER BIN prefix than the ALLOW range, making the range more specific.
//  *
//  * Mutates `validationResults.binStorageValid` in place when the grant applies,
//  * so the surrounding allValid computation and the API response both see it.
//  *
//  * @param {object} validationResults - { binRangeValid, binStorageValid, ... }
//  * @param {string|string[]|null} type - Requested card type(s), if any.
//  * @returns {{ applied: boolean, reason: string }} Outcome, for the Kibana log.
//  */
// function applyBinRangeGrant(validationResults, type) {
// 	const { binRangeValid, binStorageValid } = validationResults;
//
// 	if (!binRangeValid?.explicitlyAllowed) {
// 		return { applied: false, reason: 'NO_EXPLICIT_ALLOW_RANGE' };
// 	}
// 	if (binStorageValid?.status) {
// 		return { applied: false, reason: 'BIN_ALREADY_ALLOWED' };
// 	}
//
// 	const denyReason = binStorageValid?.reason;
//
// 	if (!OVERRIDABLE_BIN_DENY_REASONS.has(denyReason)) {
// 		// Not a default deny. Only a strictly more specific ALLOW range may win.
// 		if (!SPECIFICITY_BEATABLE_DENY_REASONS.has(denyReason)) {
// 			return { applied: false, reason: `DENY_NOT_OVERRIDABLE:${denyReason ?? 'UNKNOWN'}` };
// 		}
//
// 		const rangeDigits = binRangeValid.rule?.bin_length ?? 0;
// 		const denyDigits = binStorageValid?.matchedBinDigits ?? 0;
//
// 		if (!(rangeDigits > denyDigits)) {
// 			return {
// 				applied: false,
// 				reason: `DENY_MORE_SPECIFIC:${denyReason}:deny${denyDigits}>=range${rangeDigits}`,
// 			};
// 		}
// 	}
//
// 	// The range itself now authorises the card, so the range's own card_type is
// 	// what the requested type must be compatible with.
// 	const rangeCardType = binRangeValid.rule?.card_type ?? null;
// 	if (type && rangeCardType) {
// 		const allowedTypes = Array.isArray(type) ? type : [type];
// 		if (!allowedTypes.includes(rangeCardType)) {
// 			return { applied: false, reason: 'RANGE_CARD_TYPE_MISMATCH' };
// 		}
// 	}
//
// 	validationResults.binStorageValid = {
// 		status: true,
// 		message: 'BIN allowed by merchant BIN range',
// 		grantedByRange: true,
// 		overriddenDeny: binStorageValid?.reason ?? null,
// 		rule: binRangeValid.rule ?? null,
// 	};
//
// 	return {
// 		applied: true,
// 		reason: OVERRIDABLE_BIN_DENY_REASONS.has(binStorageValid?.reason)
// 			? 'GRANTED_BY_ALLOW_RANGE'
// 			: `GRANTED_BY_MORE_SPECIFIC_ALLOW_RANGE:${binStorageValid?.reason}`,
// 	};
// }
// ── END LEGACY BIN VALIDATION ──

// validate-bin payloads carry no URL id: they are bound to whichever order identifier they hold.
const binValidationTid = (data) => data.trans_id || data.order_id || data.merchant_order_token;

// ── /payment/validate-bin  (LEGACY — original implementation, untouched) ─────
async function validateBinService(reqBody, req, reqId) {
	let orderCtx = { merchant_order_token: '', trans_id: '', merchant: { mid: '' }, _id: reqId };
	try {
		// Decrypt the request payload
		let decryptedData;
		try {
			if (!reqBody.payload) {
				return {
					success: false,
					message: 'Encrypted payload is required',
					statusCode: HttpStatus.BAD_REQUEST,
				};
			}
			decryptedData = decryptCheckoutPayload(reqBody.payload, {
				aud: AUD.PAYMENT_VALIDATE_BIN,
				tid: binValidationTid,
				requestId: reqId,
			});
		} catch (decryptError) {
			console.error('Decryption error:', decryptError);
			return {
				success: false,
				message: 'Invalid encrypted payload',
				statusCode: HttpStatus.BAD_REQUEST,
			};
		}

		const { card_number, merchant_id, type, order_id, trans_id, merchant_order_token } = decryptedData;

		if (!card_number) {
			return {
				success: false,
				message: 'Card number is required',
				statusCode: HttpStatus.BAD_REQUEST,
			};
		}

		if (!merchant_id) {
			return {
				success: false,
				message: 'Merchant ID is required',
				statusCode: HttpStatus.BAD_REQUEST,
			};
		}

		// Validate merchant ID
		if (!isValidMongoId(merchant_id)) {
			return {
				success: false,
				message: 'Invalid merchant ID',
				statusCode: HttpStatus.BAD_REQUEST,
			};
		}

		// Build order context for logging from payload (no DB call needed)
		orderCtx = {
			merchant_order_token: merchant_order_token || '',
			trans_id: trans_id || '',
			merchant: { mid: '' },
			_id: order_id || '',
		};

		// Fetch merchant information
		const merchant = await Merchant.findById(merchant_id).lean();
		if (!merchant) {
			return {
				success: false,
				message: 'Merchant not found',
				statusCode: HttpStatus.NOT_FOUND,
			};
		}

		// Enrich orderCtx with merchant mid now that we have it
		orderCtx.merchant = { mid: merchant.mid || '' };

		// Prepare card data for validation
		const originalText = {
			card_number: card_number.replace(/\s+/g, ''),
			cardNumber: card_number.replace(/\s+/g, ''),
		};

		// const merchantInfo = merchant?.monitoring; // legacy BIN path only

		// Get BIN details (6-digit for backward compat, 8-digit for extended precision)
		const bin = originalText.cardNumber.substring(0, 6);
		const bin8 = originalText.cardNumber.length >= 8 ? originalText.cardNumber.substring(0, 8) : null;

		// ── Card Scheme Validation (runs BEFORE BIN validation) ───────────────
		const cardSchemeResult = await validateCardScheme(originalText.cardNumber, merchant_id);
		if (!cardSchemeResult.allowed) {
			return {
				success: true,
				data: {
					isValid: false,
					bin: bin,
					bin8: bin8,
					validations: {
						cardScheme: {
							valid: false,
							message: cardSchemeResult.message,
							scheme: cardSchemeResult.scheme || null,
						},
						binRange: { valid: true, message: 'Skipped (card scheme blocked)' },
						cardRestriction: { valid: true, message: 'Skipped (card scheme blocked)' },
						binStorage: { valid: true, message: 'Skipped (card scheme blocked)' },
					},
				},
				message: cardSchemeResult.message,
				statusCode: HttpStatus.OK,
			};
		}
		// ── End Card Scheme Validation ────────────────────────────────────────
		// ── BIN validation: new BIN config (merchantBinConfig) via evaluateBin ──
		// Supports both 6-digit and 8-digit BIN matching (longest prefix match).
		// ENBD policy is closed by default: a BIN is payable only when an ALLOW
		// rule explicitly matches it. An empty config blocks everything, and BINs
		// outside the configured allow entries stay blocked.
		const binEvalResult = await evaluateBin(card_number, merchant_id, {
			allowedTypes: type || null,
			closedByDefault: true,
		});

		// ── Log: BIN Validation Result (new config path) ─────────────────
		// The checkout page validates as the card number is typed, so one payment fires this many
		// times. Only a rejected BIN is logged; the accepted one is not worth a line per keystroke.
		if (!binEvalResult.status) {
			await extraLogger(
				reqId,
				orderCtx,
				{
					bin,
					bin8,
					source: 'ENBD',
					path: 'new_bin_config',
					isValid: binEvalResult.status,
					matched_bin_length: binEvalResult.bin_length || null,
					rule: binEvalResult.rule || null,
					message: binEvalResult.message,
				},
				extraLoggerTypes.BIN_VALIDATION_RESULT,
				logType.error
			);
		}

		return {
			success: true,
			data: {
				isValid: binEvalResult.status,
				bin: bin,
				bin8: bin8,
				matched_bin_length: binEvalResult.bin_length || null,
				validations: {
					binRange: { valid: true, message: 'Handled by new BIN config' },
					cardRestriction: { valid: true, message: 'Handled by new BIN config' },
					binStorage: {
						valid: binEvalResult.status,
						message: binEvalResult.message,
						rule: binEvalResult.rule || null,
					},
				},
			},
			message: binEvalResult.status ? 'BIN validation successful' : 'BIN validation failed',
			statusCode: HttpStatus.OK,
		};

		// ── LEGACY BIN VALIDATION (disabled — new BIN config / evaluateBin only) ──
		// // Build all possible prefix values from card number (length 6 to 8) so we
		// // can match binlist entries of either stored digit-length. This enables
		// // merchants to configure a 6-digit rule and a more specific 8-digit rule
		// // for the same card range — the longest (most specific) match wins,
		// // matching the "longest prefix match" approach used by evaluateBin()/
		// // newValidateBinService for the same purpose.
		// const maxBinLength = Math.min(originalText.cardNumber.length, 8);
		// const possibleBins = [];
		// for (let i = 6; i <= maxBinLength; i++) {
		// 	possibleBins.push(Number.parseInt(originalText.cardNumber.substring(0, i)));
		// }
		//
		// // Run validation checks
		// let validationResults;
		// let binRecordDetails = null;
		// // Decision-trace state, populated below purely for the BIN_VALIDATION_DECISION_TRACE
		// // log — never read by the actual allow/block logic, so it cannot itself change behaviour.
		// const decisionTrace = {
		// 	possibleBins,
		// 	candidateBinRecords: [], // every binlist record that matched *any* possible prefix length
		// 	selectedBinRecord: null, // the longest-prefix record actually used for the decision
		// 	mapping: null, // merchantBinMapping lookup outcome (allowed_list / blocked_list hit)
		// };
		//
		// try {
		// 	const [binRangeResult, cardRestrictionResult, binStorageResult] = await Promise.allSettled([
		// 		validateBinRangeRestriction(originalText, merchantInfo),
		// 		validateCardRestriction(originalText, merchantInfo),
		// 		// Check if BIN is allowed for this merchant
		// 		(async () => {
		// 			try {
		// 				// Find binlist record(s) for this BIN — match any stored prefix length
		// 				// (6, 7 or 8 digits) and pick the longest (most specific) match.
		// 				const binRecords = await binlist.find({ digits: { $in: possibleBins } }).lean();
		// 				decisionTrace.candidateBinRecords = binRecords.map((r) => ({
		// 					digits: r.digits,
		// 					bin_length: String(r.digits).length,
		// 					card_type: r.card_type || null,
		// 					type: r.type || null,
		// 				}));
		// 				let binRecord = null;
		// 				if (binRecords.length > 0) {
		// 					binRecord = binRecords.reduce((longest, curr) =>
		// 						String(curr.digits).length > String(longest.digits).length ? curr : longest
		// 					);
		// 				}
		// 				if (binRecord) {
		// 					binRecordDetails = {
		// 						digits: binRecord.digits,
		// 						type: binRecord.type || null,
		// 						card_type: binRecord.card_type || null,
		// 						brand: binRecord.brand || null,
		// 						bank: binRecord.bank || null,
		// 						scheme: binRecord.scheme || null,
		// 					};
		// 					decisionTrace.selectedBinRecord = binRecordDetails;
		// 				}
		// 				// Each rejection carries a `reason` so the caller can tell a
		// 				// default-deny (BIN simply isn't registered/allow-listed) from an
		// 				// explicit deny (blocked_list hit, wrong card type). Only the
		// 				// former may be overridden by an explicit ALLOW BIN range.
		// 				if (!binRecord) {
		// 					// BIN not found in storage - blocked by default
		// 					return {
		// 						status: false,
		// 						message: 'Please use an Emirates NBD card.',
		// 						reason: binDenyReasons.NOT_REGISTERED,
		// 					};
		// 				}
		//
		// 				// How many BIN digits this verdict is based on. Used to compare
		// 				// specificity against a matching ALLOW BIN range: a verdict
		// 				// derived from a 6-digit binlist record must not veto an
		// 				// explicitly allowed 8-digit range.
		// 				const matchedBinDigits = String(binRecord.digits).length;
		//
		// 				// Check type compatibility if type is provided
		// 				if (type) {
		// 					const binType = binRecord.card_type; // 'POINT' or 'CASH'
		//
		// 					// Type can be either a string or an array
		// 					const allowedTypes = Array.isArray(type) ? type : [type];
		// 					// Check if binType is in the allowed types array
		// 					if (!allowedTypes.includes(binType)) {
		// 						return {
		// 							status: false,
		// 							message: 'Plus Points unavailable for this card. Please select another payment option.',
		// 							reason: binDenyReasons.TYPE_MISMATCH,
		// 							matchedBinDigits,
		// 						};
		// 					}
		// 				}
		//
		// 				// Check merchantBinMapping for permission
		// 				const merchantMapping = await merchantBinMapping
		// 					.findOne({
		// 						merchant_id: merchant_id,
		// 					})
		// 					.lean();
		// 				if (!merchantMapping) {
		// 					decisionTrace.mapping = { found: false };
		// 					return { status: false, message: 'Please use an Emirates NBD card.', reason: binDenyReasons.NO_MAPPING };
		// 				}
		//
		// 				// Check if BIN is in blocked_list
		// 				const isBlocked = merchantMapping.blocked_list?.some(
		// 					(blockedBinId) => blockedBinId.toString() === binRecord._id.toString()
		// 				);
		// 				// Check if BIN is in allowed_list
		// 				const isAllowed = merchantMapping.allowed_list?.some(
		// 					(allowedBinId) => allowedBinId.toString() === binRecord._id.toString()
		// 				);
		// 				decisionTrace.mapping = {
		// 					found: true,
		// 					matchedBinDigits,
		// 					isBlocked: Boolean(isBlocked),
		// 					isAllowed: Boolean(isAllowed),
		// 				};
		//
		// 				if (isBlocked) {
		// 					return {
		// 						status: false,
		// 						message: 'Invalid card BIN',
		// 						reason: binDenyReasons.BLOCKED_LIST,
		// 						matchedBinDigits,
		// 					};
		// 				}
		//
		// 				if (!isAllowed) {
		// 					return {
		// 						status: false,
		// 						message: 'Please use an Emirates NBD card.',
		// 						reason: binDenyReasons.NOT_ALLOW_LISTED,
		// 						matchedBinDigits,
		// 					};
		// 				}
		//
		// 				return { status: true, message: 'BIN allowed for merchant' };
		// 			} catch (error) {
		// 				console.error('Error checking BIN storage:', error);
		// 				return {
		// 					status: false,
		// 					message: 'Error checking BIN permission: ' + error.message,
		// 					reason: binDenyReasons.ERROR,
		// 				};
		// 			}
		// 		})(),
		// 	]);
		//
		// 	validationResults = {
		// 		binRangeValid:
		// 			binRangeResult.status === 'fulfilled'
		// 				? binRangeResult.value
		// 				: { status: false, message: 'BIN range validation failed' },
		// 		cardRestrictionValid:
		// 			cardRestrictionResult.status === 'fulfilled'
		// 				? cardRestrictionResult.value
		// 				: { status: false, message: 'Card restriction validation failed' },
		// 		binStorageValid:
		// 			binStorageResult.status === 'fulfilled'
		// 				? binStorageResult.value
		// 				: { status: false, message: 'BIN storage validation failed' },
		// 	};
		// } catch (validationError) {
		// 	console.error('Validation error:', validationError);
		// 	return {
		// 		success: false,
		// 		message: 'Validation function error: ' + validationError.message,
		// 		statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
		// 	};
		// }
		//
		// // Snapshot the binStorage verdict BEFORE the grant can mutate it, purely so the
		// // decision-trace log below can show what the grant actually overrode (if anything).
		// const binStorageValidPreGrant = { ...validationResults.binStorageValid };
		//
		// // An explicit ALLOW BIN range authorises the card. Without this the range
		// // store could only ever block: this endpoint is closed by default, so a BIN
		// // covered by an "ALLOW" range was still rejected with 'Invalid card BIN'
		// // because it had no binlist record / allowed_list entry. The override is
		// // limited to default-deny outcomes — an explicit blocked_list hit or a card
		// // type mismatch still wins, since those are more specific than a range.
		// const binRangeGrant = applyBinRangeGrant(validationResults, type);
		//
		// // Check if all validations passed
		// const allValid =
		// 	validationResults.binRangeValid.status &&
		// 	validationResults.cardRestrictionValid.status &&
		// 	validationResults.binStorageValid.status;
		//
		// // ── Log: BIN Validation Result (legacy path) ─────────────────────────
		// await extraLogger(
		// 	reqId,
		// 	orderCtx,
		// 	{
		// 		bin,
		// 		bin8,
		// 		source: 'ENBD',
		// 		path: 'legacy',
		// 		binRangeGrant,
		// 		isValid: allValid,
		// 		binRecordFound: !!binRecordDetails,
		// 		binRecord: binRecordDetails,
		// 		validations: {
		// 			binRange: validationResults.binRangeValid,
		// 			cardRestriction: validationResults.cardRestrictionValid,
		// 			binStorage: validationResults.binStorageValid,
		// 		},
		// 	},
		// 	extraLoggerTypes.BIN_VALIDATION_RESULT,
		// 	allValid ? logType.info : logType.error
		// );
		//
		// return {
		// 	success: true,
		// 	data: {
		// 		isValid: allValid,
		// 		bin: bin,
		// 		validations: {
		// 			binRange: {
		// 				valid: validationResults.binRangeValid.status,
		// 				message: validationResults.binRangeValid.message || 'BIN range validation passed',
		// 			},
		// 			cardRestriction: {
		// 				valid: validationResults.cardRestrictionValid.status,
		// 				message: validationResults.cardRestrictionValid.message || 'Card restriction validation passed',
		// 			},
		// 			binStorage: {
		// 				valid: validationResults.binStorageValid.status,
		// 				message: validationResults.binStorageValid.message || 'BIN storage validation passed',
		// 			},
		// 		},
		// 	},
		// 	message: allValid ? 'BIN validation successful' : 'BIN validation failed',
		// 	statusCode: HttpStatus.OK,
		// };
		// ── END LEGACY BIN VALIDATION ──
	} catch (error) {
		await extraLogger(
			reqId,
			orderCtx,
			{ error: error.message, stack: error.stack },
			extraLoggerTypes.BIN_VALIDATION_ERROR,
			logType.error
		);

		return {
			success: false,
			message: 'Error validating BIN',
			error: error.message,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
		};
	}
}

// ── /payment/new-validate-bin  (NEW — same flow, new BIN decision policy) ────
/**
 * NEW decision policy (used by /payment/new-validate-bin).
 *
 * Decision matrix:
 * ┌──────────────┬──────────────┬─────────────────────────────┬────────┐
 * │ allowed_list │ blocked_list │ BIN position                 │ Result │
 * ├──────────────┼──────────────┼─────────────────────────────┼────────┤
 * │ empty        │ empty        │ any                           │ ALLOW  │
 * │ has items    │ empty        │ in allowed_list               │ ALLOW  │
 * │ has items    │ empty        │ not in allowed_list           │ BLOCK  │
 * │ empty        │ has items    │ in blocked_list               │ BLOCK  │
 * │ empty        │ has items    │ not in blocked_list           │ ALLOW  │
 * │ has items    │ has items    │ in blocked_list (incl. both)  │ BLOCK  │
 * │ has items    │ has items    │ not in blocked_list           │ ALLOW  │
 * └──────────────┴──────────────┴─────────────────────────────┴────────┘
 *
 * Rules, in priority order:
 * 1. allowed_list has items AND blocked_list is empty → STRICT allow-list:
 *    only BINs in allowed_list pass, everything else is blocked.
 * 2. Otherwise (blocked_list has items, regardless of allowed_list) →
 *    LENIENT blocklist-only mode: block only BINs in blocked_list, allow
 *    everything else. If a BIN is in BOTH lists, blocked_list wins (block).
 * 3. Both lists empty → ALLOW ALL.
 * No mapping doc at all → ALLOW ALL (open by default).
 * BIN not in registry → can't match either list by id → falls through
 * to "not in allowed_list" (rule 1) or "not in blocked_list" (rule 2).
 */
async function newValidateBinService(reqBody, req, reqId) {
	let orderCtx = { merchant_order_token: '', trans_id: '', merchant: { mid: '' }, _id: reqId };
	try {
		// Decrypt the request payload
		let decryptedData;
		try {
			if (!reqBody.payload) {
				console.warn('[newValidateBinService] Missing payload in request body');
				return {
					success: false,
					message: 'Encrypted payload is required',
					statusCode: HttpStatus.BAD_REQUEST,
				};
			}
			decryptedData = decryptCheckoutPayload(reqBody.payload, {
				aud: AUD.PAYMENT_NEW_VALIDATE_BIN,
				tid: binValidationTid,
				requestId: reqId,
			});
		} catch (decryptError) {
			console.error('[newValidateBinService] Decryption error:', decryptError);
			return {
				success: false,
				message: 'Invalid encrypted payload',
				statusCode: HttpStatus.BAD_REQUEST,
			};
		}

		const { card_number, merchant_id, type, order_id, trans_id, merchant_order_token } = decryptedData;

		if (!card_number) {
			console.warn('[newValidateBinService] card_number missing in decrypted payload');
			return {
				success: false,
				message: 'Card number is required',
				statusCode: HttpStatus.BAD_REQUEST,
			};
		}

		if (!merchant_id) {
			console.warn('[newValidateBinService] merchant_id missing in decrypted payload');
			return {
				success: false,
				message: 'Merchant ID is required',
				statusCode: HttpStatus.BAD_REQUEST,
			};
		}

		// Validate merchant ID
		if (!isValidMongoId(merchant_id)) {
			console.warn('[newValidateBinService] Invalid merchant ID format:', merchant_id);
			return {
				success: false,
				message: 'Invalid merchant ID',
				statusCode: HttpStatus.BAD_REQUEST,
			};
		}

		// Build order context for logging from payload (no DB call needed)
		orderCtx = {
			merchant_order_token: merchant_order_token || '',
			trans_id: trans_id || '',
			merchant: { mid: '' },
			_id: order_id || '',
		};

		// Fetch merchant information
		const merchant = await Merchant.findById(merchant_id).lean();
		if (!merchant) {
			console.warn('[newValidateBinService] Merchant not found for ID:', merchant_id);
			return {
				success: false,
				message: 'Merchant not found',
				statusCode: HttpStatus.NOT_FOUND,
			};
		}

		// Enrich orderCtx with merchant mid now that we have it
		orderCtx.merchant = { mid: merchant.mid || '' };

		// Prepare card data for validation
		const originalText = {
			card_number: card_number.replace(/\s+/g, ''),
			cardNumber: card_number.replace(/\s+/g, ''),
		};

		// const merchantInfo = merchant?.monitoring; // legacy BIN path only

		// Get BIN details (6-digit for backward compat, 8-digit for extended precision)
		const bin = originalText.cardNumber.substring(0, 6);
		const bin8 = originalText.cardNumber.length >= 8 ? originalText.cardNumber.substring(0, 8) : null;

		// ── Card Scheme Validation (runs BEFORE BIN validation) ───────────────
		// If merchant has card scheme config enabled, check whether the card's
		// network (Visa, MC, AMEX, etc.) is allowed/blocked before running BIN checks.
		const cardSchemeResult = await validateCardScheme(originalText.cardNumber, merchant_id);
		if (!cardSchemeResult.allowed) {
			return {
				success: true,
				data: {
					isValid: false,
					bin: bin,
					bin8: bin8,
					validations: {
						cardScheme: {
							valid: false,
							message: cardSchemeResult.message,
							scheme: cardSchemeResult.scheme || null,
						},
						binRange: { valid: true, message: 'Skipped (card scheme blocked)' },
						cardRestriction: { valid: true, message: 'Skipped (card scheme blocked)' },
						binStorage: { valid: true, message: 'Skipped (card scheme blocked)' },
					},
				},
				message: cardSchemeResult.message,
				statusCode: HttpStatus.OK,
			};
		}
		// ── End Card Scheme Validation ────────────────────────────────────────
		// ── BIN validation: new BIN config (merchantBinConfig) via evaluateBin ──
		// Supports both 6-digit and 8-digit BIN matching (longest prefix match).
		const binEvalResult = await evaluateBin(card_number, merchant_id, {
			allowedTypes: type || null,
		});

		// ── Log: BIN Validation Result (new config path) ─────────────────
		// Only a rejected BIN is logged (see the ENBD path above for why).
		if (!binEvalResult.status) {
			await extraLogger(
				reqId,
				orderCtx,
				{
					bin,
					bin8,
					source: 'BOOKING_BASH',
					path: 'new_bin_config',
					isValid: binEvalResult.status,
					matched_bin_length: binEvalResult.bin_length || null,
					rule: binEvalResult.rule || null,
					message: binEvalResult.message,
				},
				extraLoggerTypes.BIN_VALIDATION_RESULT,
				logType.error
			);
		}

		return {
			success: true,
			data: {
				isValid: binEvalResult.status,
				bin: bin,
				bin8: bin8,
				matched_bin_length: binEvalResult.bin_length || null,
				validations: {
					binRange: { valid: true, message: 'Handled by new BIN config' },
					cardRestriction: { valid: true, message: 'Handled by new BIN config' },
					binStorage: {
						valid: binEvalResult.status,
						message: binEvalResult.message,
						rule: binEvalResult.rule || null,
					},
				},
			},
			message: binEvalResult.status ? 'BIN validation successful' : 'BIN validation failed',
			statusCode: HttpStatus.OK,
		};

		// ── LEGACY BIN VALIDATION (disabled — new BIN config / evaluateBin only) ──
		// // Build all possible prefix values from card number (length 6 to 8)
		// // so we can match binlist entries of either stored length
		// const maxBinLength = Math.min(originalText.cardNumber.length, 8);
		// const possibleBins = [];
		// for (let i = 6; i <= maxBinLength; i++) {
		// 	possibleBins.push(Number.parseInt(originalText.cardNumber.substring(0, i)));
		// }
		//
		// // Run validation checks
		// let validationResults;
		// let bestBinRecordDetails = null;
		// let allMatchedRecords = [];
		// try {
		// 	const [binRangeResult, cardRestrictionResult, binStorageResult] = await Promise.allSettled([
		// 		// Handle merchantInfo being undefined/null/empty — skip validation if no monitoring config
		// 		merchantInfo && Object.keys(merchantInfo).length > 0
		// 			? validateBinRangeRestriction(originalText, merchantInfo)
		// 			: Promise.resolve({ status: true, message: 'No monitoring config, skipped BIN range check' }),
		// 		merchantInfo && Object.keys(merchantInfo).length > 0
		// 			? validateCardRestriction(originalText, merchantInfo)
		// 			: Promise.resolve({ status: true, message: 'No monitoring config, skipped card restriction check' }),
		// 		// Check if BIN is allowed for this merchant — NEW decision-matrix policy
		// 		(async () => {
		// 			try {
		// 				// Find binlist record for this BIN — match any stored prefix length (up to 20 digits)
		// 				// Use $in with all possible prefixes, then pick the longest (most specific) match
		// 				const binRecords = await binlist.find({ digits: { $in: possibleBins } }).lean();
		// 				let binRecord = null;
		// 				if (binRecords.length > 0) {
		// 					binRecord = binRecords.reduce((longest, curr) => {
		// 						return String(curr.digits).length > String(longest.digits).length ? curr : longest;
		// 					});
		// 				}
		//
		// 				// Capture BIN record details for logging (reuse existing query result)
		// 				if (binRecord) {
		// 					bestBinRecordDetails = {
		// 						digits: binRecord.digits,
		// 						type: binRecord.type || null,
		// 						card_type: binRecord.card_type || null,
		// 						brand: binRecord.brand || null,
		// 						bank: binRecord.bank || null,
		// 						scheme: binRecord.scheme || null,
		// 					};
		// 				}
		// 				allMatchedRecords = binRecords.map((r) => ({
		// 					digits: r.digits,
		// 					type: r.type || null,
		// 					card_type: r.card_type || null,
		// 					brand: r.brand || null,
		// 					bank: r.bank || null,
		// 					scheme: r.scheme || null,
		// 				}));
		//
		// 				// Check type compatibility if type is provided and BIN is registered
		// 				if (binRecord && type) {
		// 					const binType = binRecord.card_type; // 'POINT' or 'CASH'
		//
		// 					// Type can be either a string or an array
		// 					const allowedTypes = Array.isArray(type) ? type : [type];
		// 					// Check if binType is in the allowed types array
		// 					if (!allowedTypes.includes(binType)) {
		// 						console.warn('[newValidateBinService] Type mismatch — BIN blocked by type check');
		// 						return {
		// 							status: false,
		// 							message: 'Invalid card BIN',
		// 							reason: binDenyReasons.TYPE_MISMATCH,
		// 							matchedBinDigits: String(binRecord.digits).length,
		// 						};
		// 					}
		// 				}
		//
		// 				// Fetch merchantBinMapping for permission lists
		// 				const merchantMapping = await merchantBinMapping
		// 					.findOne({
		// 						merchant_id: merchant_id,
		// 					})
		// 					.lean();
		//
		// 				// No mapping doc at all → open by default, allow
		// 				if (!merchantMapping) {
		// 					return { status: true, message: 'No BIN mapping configured for merchant, allowed by default' };
		// 				}
		//
		// 				const blockedList = merchantMapping.blocked_list || [];
		// 				const allowedList = merchantMapping.allowed_list || [];
		//
		// 				// A missing binRecord can't match either list by id, so it's
		// 				// treated as "not present" in both.
		// 				const isBlocked = binRecord
		// 					? blockedList.some((blockedBinId) => blockedBinId.toString() === binRecord._id.toString())
		// 					: false;
		// 				const isAllowed = binRecord
		// 					? allowedList.some((allowedBinId) => allowedBinId.toString() === binRecord._id.toString())
		// 					: false;
		//
		// 				// Rule 1: allowed_list has items AND blocked_list is empty →
		// 				// STRICT allow-list mode. Only an explicit allowed_list match
		// 				// passes; everything else (including no binRecord) is blocked.
		// 				if (allowedList.length > 0 && blockedList.length === 0) {
		// 					if (isAllowed) {
		// 						return { status: true, message: 'BIN allowed for merchant' };
		// 					}
		// 					console.warn('[newValidateBinService] Rule 1: strict allow-list → BLOCKED (not in allowed_list)');
		// 					// Default deny — an explicit ALLOW BIN range may override this.
		// 					return {
		// 						status: false,
		// 						message: 'Invalid card BIN',
		// 						reason: binDenyReasons.NOT_ALLOW_LISTED,
		// 						matchedBinDigits: binRecord ? String(binRecord.digits).length : 0,
		// 					};
		// 				}
		//
		// 				// Rule 2: blocked_list has items (allowed_list may or may not) →
		// 				// LENIENT blocklist-only mode. blocked_list wins over allowed_list
		// 				// when a BIN is in both, since this check runs regardless of
		// 				// allowed_list membership.
		// 				if (isBlocked) {
		// 					console.warn('[newValidateBinService] Rule 2: blocked_list hit → BLOCKED');
		// 					// Explicit deny — only a strictly more specific ALLOW range wins.
		// 					return {
		// 						status: false,
		// 						message: 'Invalid card BIN',
		// 						reason: binDenyReasons.BLOCKED_LIST,
		// 						matchedBinDigits: binRecord ? String(binRecord.digits).length : 0,
		// 					};
		// 				}
		//
		// 				// Rule 3: both lists empty, or blocked_list has items but this
		// 				// BIN isn't in it → ALLOW.
		// 				return { status: true, message: 'BIN allowed for merchant' };
		// 			} catch (error) {
		// 				console.error('[newValidateBinService] Error checking BIN storage:', error);
		// 				return { status: false, message: 'Error checking BIN permission: ' + error.message };
		// 			}
		// 		})(),
		// 	]);
		//
		// 	validationResults = {
		// 		binRangeValid:
		// 			binRangeResult.status === 'fulfilled'
		// 				? binRangeResult.value
		// 				: { status: false, message: 'BIN range validation failed' },
		// 		cardRestrictionValid:
		// 			cardRestrictionResult.status === 'fulfilled'
		// 				? cardRestrictionResult.value
		// 				: { status: false, message: 'Card restriction validation failed' },
		// 		binStorageValid:
		// 			binStorageResult.status === 'fulfilled'
		// 				? binStorageResult.value
		// 				: { status: false, message: 'BIN storage validation failed' },
		// 	};
		// } catch (validationError) {
		// 	console.error('[newValidateBinService] Validation error:', validationError);
		// 	return {
		// 		success: false,
		// 		message: 'Validation function error: ' + validationError.message,
		// 		statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
		// 	};
		// }
		//
		// // An explicit ALLOW BIN range authorises the card, overriding a strict
		// // allow-list default deny (but never an explicit blocked_list hit).
		// const binRangeGrant = applyBinRangeGrant(validationResults, type);
		//
		// // Check if all validations passed
		// const allValid =
		// 	validationResults.binRangeValid.status &&
		// 	validationResults.cardRestrictionValid.status &&
		// 	validationResults.binStorageValid.status;
		//
		// // ── Log: BIN Validation Result (legacy path) ─────────────────────────
		// await extraLogger(
		// 	reqId,
		// 	orderCtx,
		// 	{
		// 		bin,
		// 		bin8,
		// 		source: 'BOOKING_BASH',
		// 		path: 'legacy',
		// 		binRangeGrant,
		// 		isValid: allValid,
		// 		binRecordFound: !!bestBinRecordDetails,
		// 		binRecord: bestBinRecordDetails,
		// 		allMatchedRecords,
		// 		validations: {
		// 			binRange: validationResults.binRangeValid,
		// 			cardRestriction: validationResults.cardRestrictionValid,
		// 			binStorage: validationResults.binStorageValid,
		// 		},
		// 	},
		// 	extraLoggerTypes.BIN_VALIDATION_RESULT,
		// 	allValid ? logType.info : logType.error
		// );
		//
		// return {
		// 	success: true,
		// 	data: {
		// 		isValid: allValid,
		// 		bin: bin,
		// 		validations: {
		// 			binRange: {
		// 				valid: validationResults.binRangeValid.status,
		// 				message: validationResults.binRangeValid.message || 'BIN range validation passed',
		// 			},
		// 			cardRestriction: {
		// 				valid: validationResults.cardRestrictionValid.status,
		// 				message: validationResults.cardRestrictionValid.message || 'Card restriction validation passed',
		// 			},
		// 			binStorage: {
		// 				valid: validationResults.binStorageValid.status,
		// 				message: validationResults.binStorageValid.message || 'BIN storage validation passed',
		// 			},
		// 		},
		// 	},
		// 	message: allValid ? 'BIN validation successful' : 'BIN validation failed',
		// 	statusCode: HttpStatus.OK,
		// };
		// ── END LEGACY BIN VALIDATION ──
	} catch (error) {
		console.error('[newValidateBinService] Unexpected error:', error.message, error.stack);
		await extraLogger(
			reqId,
			orderCtx,
			{ error: error.message, stack: error.stack },
			extraLoggerTypes.BIN_VALIDATION_ERROR,
			logType.error
		);

		return {
			success: false,
			message: 'Error validating BIN',
			error: error.message,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
		};
	}
}

const txnCancelledByUserService = async (reqBody, reqId) => {
	try {
		const order = await Order.findOne({ trans_id: reqBody.transaction_id }).lean();
		if (!order) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Order not found',
				stepStatus: StepStatus.ORDER_NOT_FOUND,
				data: {
					status: false,
					message: 'Order not found',
				},
				order: {
					trans_id: reqBody.transaction_id,
					merchant: { mid: reqBody.merchant.mid },
					merchant_order_token: reqBody.merchant_order_token,
				},
			};
		}
		if (order.status === 'FAIL') {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				message: 'Transaction already cancelled by user',
				stepStatus: StepStatus.TXN_ALREADY_CANCELLED,
				data: {
					status: true,
					message: 'Transaction already cancelled by user',
				},
				order,
			};
		}

		// Use custom message if provided, otherwise use default
		const cancelMessage = reqBody.message || 'Transaction cancelled by user';

		await Order.updateOne(
			{ _id: order._id },
			{
				status: 'FAIL',
				message: cancelMessage,
				failure_reason: {
					source: 'USER',
					code: 'USER_CANCELLED',
					message: cancelMessage,
					step: 'CHECKOUT',
					raw: null,
				},
			}
		);
		return {
			success: true,
			statusCode: HttpStatus.OK,
			message: 'Transaction cancelled by user successfully',
			stepStatus: StepStatus.TXN_CANCELLED_BY_USER,
			data: {
				status: true,
				message: 'Transaction cancelled by user successfully',
			},
			order,
		};
	} catch (err) {
		console.error('Error in txnCancelledByUserService :', err);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: 'Error cancelling transaction',
			stepStatus: StepStatus.TXN_CANCEL_FAILED,
			data: {
				status: false,
				message: 'Error cancelling transaction',
			},
			order: {
				trans_id: reqBody.transaction_id,
				merchant: { mid: reqBody.merchant.mid },
				merchant_order_token: reqBody.merchant_order_token,
			},
		};
	}
};

const createReconTxn = async (request) => {
	//NOSONAR
	try {
		const { transactions } = request.body;
		const headerMid = request.headers.mid;

		const successfulTransactions = [];
		const failedTransactions = [];

		for (const txnInput of transactions) {
			// Per-item schema validation
			const parsed = reconItemSchema.safeParse(txnInput);
			if (!parsed.success) {
				const zodErrors = formatZodErrors(parsed.error);
				failedTransactions.push({
					transaction_id: txnInput?.transaction_id || null,
					merchant_token: txnInput?.merchant_token || null,
					status: 'FAILED',
					message: 'Validation error',
					errors: zodErrors.errors,
					data: txnInput,
				});
				continue;
			}

			const req = parsed.data;

			// Validate mid matches header
			if (req.mid !== headerMid) {
				failedTransactions.push({
					transaction_id: req.transaction_id,
					merchant_token: req.merchant_token,
					status: 'FAILED',
					message: 'Mid in body and header do not match',
					data: txnInput,
				});
				continue;
			}

			// Validate merchant exists
			const validateMid = await Merchant.findOne({ mid: req.mid }).lean();
			if (!validateMid) {
				failedTransactions.push({
					transaction_id: req.transaction_id,
					merchant_token: req.merchant_token,
					status: 'FAILED',
					message: 'Invalid mid',
					data: txnInput,
				});
				continue;
			}

			// Validate allowed status_code values
			const allowedStatusCodes = [
				'CAPTURED',
				'CREATED',
				'INPROGRESS',
				'PARTIAL_REFUNDED',
				'REFUND_PENDING',
				'REFUNDED',
				'REFUND_FAILED',
				'DROPED',
				'FAIL',
				'PENDING',
			];
			if (!allowedStatusCodes.includes(req.status_code)) {
				failedTransactions.push({
					transaction_id: req.transaction_id,
					merchant_token: req.merchant_token,
					status: 'FAILED',
					message: `Invalid status_code. Allowed values are ${allowedStatusCodes.join(', ')}`,
					data: txnInput,
				});
				continue;
			}

			// Check for duplicate transaction
			const duplicate = await ReconTxn.findOne({
				transaction_id: req.transaction_id,
				merchant_token: req.merchant_token,
			});
			if (duplicate) {
				if (duplicate.status_code === req.status_code) {
					// Same status — treat as duplicate, skip
					const logEntry = {
						transaction_id: req.transaction_id,
						merchant_order_token: req.merchant_token,
						mid: req.mid,
						terminal_id: req.terminal_id || '',
						amount: req.amount,
						currency: req.currency,
						redeem_point: req.redeem_point || null,
						redeem_amount: req.redeem_amount || null,
						status_code: req.status_code,
						status: req.status,
						txn_datetime: req.txn_datetime,
						push_status: 'FAILED',
						message: 'Duplicate transaction_id for merchant_token',
						raw_input: txnInput,
					};
					await ReconTxnLog.create(logEntry);
					failedTransactions.push({
						transaction_id: req.transaction_id,
						merchant_token: req.merchant_token,
						status: 'FAILED',
						message: 'Duplicate transaction_id for merchant_token',
						data: txnInput,
					});
					continue;
				}
				// New status — update the existing record
				await ReconTxn.findByIdAndUpdate(duplicate._id, {
					status_code: req.status_code,
					status: req.status,
					txn_datetime: req.txn_datetime,
					terminal_id: req.terminal_id || duplicate.terminal_id,
					amount: req.amount,
					currency: req.currency,
					redeem_point: req.redeem_point || duplicate.redeem_point,
					redeem_amount: req.redeem_amount || duplicate.redeem_amount,
				});
				const updateLogEntry = {
					transaction_id: req.transaction_id,
					merchant_order_token: req.merchant_token,
					mid: req.mid,
					terminal_id: req.terminal_id || '',
					amount: req.amount,
					currency: req.currency,
					redeem_point: req.redeem_point || null,
					redeem_amount: req.redeem_amount || null,
					status_code: req.status_code,
					status: req.status,
					txn_datetime: req.txn_datetime,
					push_status: 'UPDATED',
					message: `Status updated from ${duplicate.status_code} to ${req.status_code}`,
					raw_input: txnInput,
				};
				await ReconTxnLog.create(updateLogEntry);
				successfulTransactions.push({
					transaction_id: req.transaction_id,
					merchant_token: req.merchant_token,
					status: 'UPDATED',
					message: `Transaction status updated from ${duplicate.status_code} to ${req.status_code}`,
				});
				continue;
			}

			// Validate order exists
			const checkTransactionId = await Order.findOne({
				trans_id: req.transaction_id,
				'merchant.mid': req.mid,
				merchant_order_token: req.merchant_token,
			}).lean();
			if (!checkTransactionId) {
				failedTransactions.push({
					transaction_id: req.transaction_id,
					merchant_token: req.merchant_token,
					status: 'FAILED',
					message: 'Transaction_id not found for given mid and merchant_order_token in orders',
					data: txnInput,
				});
				continue;
			}

			// Validate terminal_id if provided
			if (req.terminal_id && req.terminal_id !== checkTransactionId.api_key) {
				failedTransactions.push({
					transaction_id: req.transaction_id,
					merchant_token: req.merchant_token,
					status: 'FAILED',
					message: 'Terminal ID does not match with order details',
					data: txnInput,
				});
				continue;
			}

			// All validations passed — persist the record
			const reconPayload = {
				transaction_id: req.transaction_id,
				merchant_token: req.merchant_token,
				terminal_id: req.terminal_id || '',
				mid: req.mid || '',
				amount: req.amount,
				currency: req.currency,
				redeem_point: req.redeem_point || '',
				redeem_amount: req.redeem_amount || '',
				status_code: req.status_code,
				status: req.status,
				txn_datetime: req.txn_datetime,
			};
			await ReconTxn.create(reconPayload);

			await ReconTxnLog.create({
				...reconPayload,
				merchant_order_token: req.merchant_token,
				push_status: 'SUCCESS',
				message: 'Transaction inserted successfully',
				raw_input: txnInput,
			});

			successfulTransactions.push({
				transaction_id: req.transaction_id,
				merchant_token: req.merchant_token,
				status: 'SUCCESS',
				message: 'Transaction inserted successfully',
			});
		}

		return {
			success: true,
			response: {
				total: transactions.length,
				success_count: successfulTransactions.length,
				failed_count: failedTransactions.length,
				successful_transactions: successfulTransactions,
				failed_transactions: failedTransactions,
			},
		};
	} catch (error) {
		return {
			success: false,
			status_code: HttpStatus.INTERNAL_SERVER_ERROR,
			response: {
				status: 'FAILED',
				message: error.message,
			},
		};
	}
};

async function redemptionDetailsService(req, mid, reqId) {
	// NOSONAR
	try {
		let mrtCardDetails = await MrtCardTokenDetails.find(
			{ customer_id: req.cust_id, MID: mid },
			{ card_id: 1, points: 1, card_token: 1 }
		).lean();
		let cards = [];

		if (!mrtCardDetails?.length) {
			return {
				status: false,
				statusCode: HttpStatus.NOT_FOUND,
				data: {
					status: 'Failed',
					message: 'Card details not found for given cust_id and mid',
				},
				message: 'Card details not found for given cust_id and mid',
			};
		}

		// Get merchant info to retrieve aes_salt for decryption
		const merchantInfo = await Merchant.findOne({ mid: mid }, { aes_salt: 1, password: 1 }).lean();
		if (!merchantInfo) {
			return {
				status: false,
				statusCode: HttpStatus.NOT_FOUND,
				data: {
					status: 'Failed',
					message: 'Merchant information not found',
				},
				message: 'Merchant information not found',
			};
		}

		for (let mrtCard of mrtCardDetails) {
			// Get mask_card_details and enc_card_details from MstCardTokenDetails based on card.card_id
			let mstCardDetails = await MstCardTokenDetails.findOne(
				{
					_id: mrtCard.card_id,
					is_deleted: false,
				},
				{ mask_card_details: 1, enc_card_details: 1 }
			);

			if (mstCardDetails) {
				let cardNumberParts = mstCardDetails.mask_card_details.split('|');
				let pointsValue = mrtCard.points || 0;

				// Decrypt card details if enc_card_details exists
				if (mstCardDetails.enc_card_details) {
					try {
						const key = Buffer.from(config.merchant_aes_key, 'hex');
						const salt = Buffer.from(merchantInfo.aes_salt, 'hex'); // Use merchant's salt as IV

						const decipher = crypto.createDecipheriv('aes-256-gcm', key, salt);
						let decryptedCardDetails = decipher.update(mstCardDetails.enc_card_details, 'hex', 'utf8');
						// Note: Not calling final() as GCM auth tag is not appended during encryption

						// Parse pipe-separated card details: "Name | CardNumber | Expiry"
						const cardData = decryptedCardDetails.split('|').map((part) => part.trim());

						// Extract card number (second part in pipe-separated format)
						const cardNumber = cardData.length >= 2 ? cardData[1] : '';

						// Call internal balance-inquiry API
						if (cardNumber) {
							try {
								const balanceInquiryUrl = `${config.appUrl}/api/ENBD/balance-inquiry/${reqId}`;
								const balanceResponse = await axios.post(
									balanceInquiryUrl,
									{ cardnumber: cardNumber },
									{
										headers: {
											'Content-Type': 'application/json',
											mid: mid,
											password: merchantInfo.password,
										},
										metadata: {
											reqId,
											order: { merchant: { mid }, _id: reqId },
											name: 'Balance_Inquiry_Internal',
											type: 'internal',
											steps: 'redemptionDetails_balanceInquiry',
											evaluateResponse: (responseData) => {
												return {
													customStatusCode: responseData?.status === 'Success' ? StepStatus.SUCCESS : StepStatus.FAIL,
												};
											},
										},
									}
								);
								// Extract balance/points from response
								if (balanceResponse?.data?.balancevalues[0]?.pointbalance !== undefined) {
									pointsValue = balanceResponse.data.balancevalues[0].pointbalance;
								} else if (balanceResponse?.data?.points !== undefined) {
									pointsValue = balanceResponse.data.points;
								}
							} catch (balanceError) {
								console.error('Balance inquiry failed:', balanceError);
								// Log error but continue with existing points value
								await extraLogger(
									reqId,
									{ merchant: { mid }, _id: reqId },
									{ error: balanceError.message, cardId: mrtCard.card_id },
									'redemptionDetailsService: Balance inquiry failed',
									'ERROR'
								);
							}
						}
					} catch (decryptError) {
						console.error('Card decryption failed:', decryptError);
						// Log decryption error but continue with existing points value
						await extraLogger(
							reqId,
							{ merchant: { mid }, _id: reqId },
							{ error: decryptError.message, cardId: mrtCard.card_id },
							'redemptionDetailsService: Card decryption failed',
							'ERROR'
						);
					}
				}

				// Create response object with masked_card_number and points
				let resp = {
					masked_card_number: cardNumberParts[1] || '',
					plus_points: pointsValue,
					card_token: mrtCard.card_token || '',
				};

				// Add resp to data array
				cards.push(resp);
			}
		}

		let data = {
			cust_id: req.cust_id,
			cards: cards,
		};
		return {
			status: true,
			statusCode: HttpStatus.OK,
			message: 'Redemption details fetched successfully',
			data: {
				status: 'Success',
				data,
			},
		};
	} catch (error) {
		return {
			status: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			data: {
				status: 'Failed',
				message: error.message || 'Error getting redemption details',
			},
			message: error.message || 'Error getting redemption details',
		};
	}
}

// ── Juspay VAC (Visa Alias Card) – Get Card Details ──────────────────────────
//
// Per spec:
//   Encrypt request  = JWS (RS256, our private key)  → JWE (RSA-OAEP-256 + A256GCM, Juspay public key)
//   Decrypt response = JWE (our private key)          → JWS verify (Juspay public key)

/**
 * Sanitizes a PEM-formatted key by normalizing line endings and trimming whitespace.
 * Matches the Java implementation's sanitization approach.
 */
function _sanitizeKey(key) {
	if (!key) return key;
	// Convert literal \n escape sequences to actual newlines (keys stored in env vars have this)
	let sanitized = key.replace(/\\n/g, '\n');
	// Normalize Windows CRLF line endings to Unix LF
	sanitized = sanitized.replace(/\r\n/g, '\n');
	return sanitized.trim();
}

/**
 * Signs the payload with our RSA private key (JWS RS256),
 * then encrypts the resulting token with Juspay's RSA public key (JWE RSA-OAEP-256 + A256GCM).
 * Matches Java implementation: JWE header contains only alg, enc, kid, cty (no iat, exp, typ).
 */

async function _vacSignAndEncrypt(payload, ourPrivateKeyPem, juspayPublicKeyPem, keyId) {
	const reqId = 'VAC_SIGN';
	const mockOrder = {
		merchant: { mid: payload?.mid || '' },
		merchant_order_token: payload?.merchantOrderToken || payload?.merchant_order_token || '',
		_id: reqId,
	};

	try {
		// Sanitize keys to handle Windows line endings and extra whitespace
		const sanitizedPrivateKey = _sanitizeKey(ourPrivateKeyPem);
		const sanitizedPublicKey = _sanitizeKey(juspayPublicKeyPem);

		const keystore = jose.JWK.createKeyStore();

		// IMPORTANT: force kid while adding keys
		const privateKey = await keystore.add(sanitizedPrivateKey, 'pem', { kid: keyId });
		const publicKey = await keystore.add(sanitizedPublicKey, 'pem', { kid: keyId });

		// -------------------------
		// STEP 1 — JWS SIGN (RS256)
		// -------------------------
		const jwsToken = await jose.JWS.createSign(
			{
				format: 'compact',
				fields: {
					alg: 'RS256',
					kid: keyId,
				},
			},
			privateKey
		)
			.update(JSON.stringify(payload), 'utf8')
			.final();

		// -------------------------
		// STEP 2 — JWE ENCRYPT (RSA-OAEP-256 + A256GCM)
		// Matches Java reference: only alg, enc, kid, cty in JWE header — no typ, iat, exp
		// -------------------------
		const encryptedJwt = await jose.JWE.createEncrypt(
			{
				format: 'compact',
				fields: {
					alg: 'RSA-OAEP-256',
					enc: 'A256GCM',
					kid: keyId,
					cty: 'JWT',
				},
			},
			publicKey
		)
			.update(jwsToken, 'utf8')
			.final();

		return encryptedJwt;
	} catch (err) {
		await extraLogger(
			reqId,
			mockOrder,
			{
				error: err.message,
			},
			extraLoggerTypes.VAC_RESPONSE_DECRYPT_FAIL,
			logType.error
		);
		throw err;
	}
}

/**
 * Decrypts the JWE response with our RSA private key,
 * then verifies the inner JWS signature with Juspay's RSA public key.
 */
async function _vacDecryptAndVerify(jweToken, ourPrivateKeyPem, juspayPublicKeyPem, orderCtx = {}) {
	const reqId = 'VAC_DECRYPT';
	const mockOrder = {
		merchant: { mid: orderCtx?.mid || '' },
		merchant_order_token: orderCtx?.merchantOrderToken || '',
		_id: reqId,
	};

	try {
		// Sanitize keys to normalize line endings (env vars often have literal \n)
		const sanitizedPrivateKey = _sanitizeKey(ourPrivateKeyPem);
		const sanitizedPublicKey = _sanitizeKey(juspayPublicKeyPem);

		// Step 1 – JWE: decrypt with our private key.
		// Use jose.JWK.asKey() and pass the key directly (not a keystore) so that
		// node-jose skips 'kid' header matching — which would fail if Juspay's
		// response carries a different/unknown kid value.
		const privateKey = await jose.JWK.asKey(sanitizedPrivateKey, 'pem');
		const decryptResult = await jose.JWE.createDecrypt(privateKey).decrypt(jweToken);
		const jwsToken = decryptResult.plaintext.toString('utf8');

		// Step 2 – JWS: verify with Juspay's public key (same direct-key approach)
		const publicKey = await jose.JWK.asKey(sanitizedPublicKey, 'pem');
		const verifyResult = await jose.JWS.createVerify(publicKey).verify(jwsToken);
		const parsed = JSON.parse(verifyResult.payload.toString('utf8'));

		return parsed;
	} catch (decryptErr) {
		await extraLogger(
			reqId,
			mockOrder,
			{
				error: decryptErr.message,
			},
			extraLoggerTypes.VAC_RESPONSE_DECRYPT_FAIL,
			logType.error
		);
		throw decryptErr;
	}
}

async function getVacCardDetailsService({ card_details, requestId, mid, merchantOrderToken, trans_id }) {
	try {
		const logOrder = {
			merchant: { mid },
			_id: requestId || 'VAC_CARD',
			merchant_order_token: merchantOrderToken || '',
		};

		// Fetch the merchant's Juspay VAC config + RSA keys + Save Card Exp setting up front.
		// These are needed both to decrypt a cached response_jwt (cache hit) and to
		// sign/encrypt a fresh request + decrypt the response (cache miss).
		const merchantInfo = await Merchant.findOne(
			{ mid },
			{
				VacUrl: 1,
				VacMerchId: 1,
				VacKeyId: 1,
				VacPrivateKey: 1,
				VacPublicKey: 1,
				'Save Card Exp': 1,
			}
		).lean();
		const juspayBaseUrl = merchantInfo?.VacUrl;
		const merchantId = merchantInfo?.VacMerchId;
		const keyId = merchantInfo?.VacKeyId;
		const saveCardExp = merchantInfo?.['Save Card Exp'] || 0;

		// Determine TTL in SECONDS: `Save Card Exp` on the merchant document is stored
		// in seconds (e.g. 120 = 2 minutes). Use it directly when set (non-zero),
		// else default to 30 minutes (1800 seconds).
		// NOTE: previously this value was (incorrectly) treated as minutes, which
		// inflated the TTL by 60x (e.g. a merchant value of 60 produced a 1-hour
		// cache lifetime instead of the intended 60 seconds).
		const DEFAULT_TTL_SECONDS = 30 * 60; // 1800s
		const ttlSeconds = saveCardExp > 0 ? saveCardExp : DEFAULT_TTL_SECONDS;

		// Load keys directly from config (.env) — no file system access
		const ourPrivateKeyPem = _sanitizeKey(merchantInfo?.VacPrivateKey);
		const juspayPublicKeyPem = _sanitizeKey(merchantInfo?.VacPublicKey);

		if (!merchantId) {
			await extraLogger(requestId || 'VAC_CARD', logOrder, null, 'VAC missing merchantId', logType.error);
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Juspay VAC merchant ID is not configured',
				data: { message: 'Juspay VAC merchant ID is not configured' },
			};
		}
		if (!ourPrivateKeyPem || !juspayPublicKeyPem) {
			const msg =
				'Juspay VAC RSA key pair is not configured. Set JUSPAY_VAC_PRIVATE_KEY and JUSPAY_VAC_PUBLIC_KEY in .env';
			await extraLogger(requestId || 'VAC_CARD', logOrder, { message: msg }, 'VAC missing keys', logType.error);
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: msg,
				data: { message: msg },
			};
		}
		if (!keyId) {
			await extraLogger(requestId || 'VAC_CARD', logOrder, null, 'VAC missing keyId', logType.error);
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Juspay VAC key ID (JUSPAY_VAC_KEY_ID) is not configured',
				data: { message: 'JUSPAY_VAC_KEY_ID is not configured' },
			};
		}
		if (!card_details?.card_alias) {
			await extraLogger(requestId || 'VAC_CARD', logOrder, null, 'VAC missing card_alias', logType.error);
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'card_alias is required',
				data: { message: 'card_alias is required' },
			};
		}

		// Cache-first: reuse the raw JWE response JWT saved within the TTL period
		// to avoid a Juspay VAC round-trip on repeat intents/captures that carry the
		// same card_alias. The record is scoped per merchant. The JWT is stored exactly
		// as Juspay returned it (already encrypted with our public key) and is
		// decrypted/verified here on every hit, same as a live response.
		// Cache expiry is determined per-merchant via Save Card Exp (default 30 minutes).
		const cachedCard = await CardAliasCache.findOne({
			card_alias: card_details.card_alias,
			mid,
		}).lean();

		if (cachedCard?.response_jwt) {
			if (!cachedCard.expires_at || new Date() > cachedCard.expires_at) {
				await extraLogger(
					requestId || 'VAC_CARD',
					logOrder,
					{
						card_alias: cachedCard.card_alias,
						reason: 'expired',
					},
					extraLoggerTypes.VAC_CACHE_EXPIRED,
					logType.warn
				);
				await CardAliasCache.deleteOne({ _id: cachedCard._id }).catch(() => {});
			} else {
				try {
					const decryptedResponse = await _vacDecryptAndVerify(
						cachedCard.response_jwt,
						ourPrivateKeyPem,
						juspayPublicKeyPem,
						{
							mid,
							merchantOrderToken,
						}
					);

					if (decryptedResponse?.status === 'SUCCESS') {
						const card = decryptedResponse?.payload?.card || {};
						await extraLogger(
							requestId || 'VAC_CARD',
							logOrder,
							{
								card_alias: cachedCard.card_alias,
								card_id: card.card_id || card_details.card_alias,
								cached: true,
							},
							extraLoggerTypes.VAC_CACHE_HIT,
							logType.info
						);
						return {
							success: true,
							statusCode: HttpStatus.OK,
							message: HttpStatusMessages[HttpStatus.OK],
							data: {
								card_id: card.card_id || card_details.card_alias,
								card_number: card.card_number || null,
								isin: card.isin || null,
								nickname: card.nickname || null,
								card_exp_month: card.card_exp_month || null,
								card_exp_year: card.card_exp_year || null,
								cached: true,
							},
						};
					}

					await extraLogger(
						requestId || 'VAC_CARD',
						logOrder,
						{
							card_alias: cachedCard.card_alias,
							reason: 'invalid_status',
							response_status: decryptedResponse?.status,
						},
						extraLoggerTypes.VAC_RESPONSE_INVALID_STATUS,
						logType.warn
					);
					await CardAliasCache.deleteOne({ _id: cachedCard._id }).catch(() => {});
				} catch (decryptErr) {
					await extraLogger(
						requestId || 'VAC_CARD',
						logOrder,
						{
							card_alias: cachedCard.card_alias,
							error: decryptErr.message,
						},
						extraLoggerTypes.VAC_RESPONSE_DECRYPT_FAIL,
						logType.warn
					);
					await CardAliasCache.deleteOne({ _id: cachedCard._id }).catch(() => {});
				}
			}
		}

		await extraLogger(
			requestId || 'VAC_CARD',
			logOrder,
			{
				card_alias: card_details.card_alias,
				mid,
				reason: 'cache_miss',
			},
			extraLoggerTypes.VAC_CACHE_MISS
		);

		// Build request JWT: sign with our private key (JWS RS256), then encrypt with Juspay's public key (JWE RSA-OAEP-256 + A256GCM)
		const requestJwt = await _vacSignAndEncrypt(
			{ card_alias_type: 'card_id', card_alias: card_details.card_alias, merchant_order_token: merchantOrderToken },
			ourPrivateKeyPem,
			juspayPublicKeyPem,
			keyId
		);

		const headers = { 'Content-Type': 'application/json', 'x-merchant-id': merchantId };
		if (requestId) headers['x-request-id'] = requestId;

		let apiResponse;
		try {
			apiResponse = await axios.post(
				`${juspayBaseUrl}`,
				{ jwt: requestJwt },
				{
					headers,
					metadata: {
						reqId: requestId,
						name: 'juspay_vac',
						steps: 'get_card',
						evaluateResponse: (responseData) => {
							if (responseData?.jwt) {
								return { customStatusCode: 'VAC_GET_CARD_SUCCESS' };
							}
							return { customStatusCode: 'VAC_GET_CARD_FAILED' };
						},
					},
				}
			);
		} catch (axiosErr) {
			const juspayRaw = axiosErr.response?.data;
			const juspayStatus = axiosErr.response?.status;
			await extraLogger(
				requestId || 'VAC_CARD',
				logOrder,
				{
					status: juspayStatus,
					error: axiosErr.message,
					card_alias: card_details.card_alias,
				},
				extraLoggerTypes.VAC_API_ERROR,
				logType.error
			);
			return {
				success: false,
				statusCode: HttpStatus.BAD_GATEWAY,
				message: axiosErr.message,
				data: {
					message: axiosErr.message,
					juspay_status: juspayStatus,
					juspay_response: juspayRaw,
				},
			};
		}

		// Decrypt response JWT: JWE decrypt with our private key, then JWS verify with Juspay's public key
		// Juspay may return the field as 'jwt' (lowercase) or 'JWT' (uppercase)
		const responseJwt = apiResponse?.data?.jwt || apiResponse?.data?.JWT;
		if (!responseJwt) {
			await extraLogger(
				requestId || 'VAC_CARD',
				logOrder,
				{
					card_alias: card_details.card_alias,
					reason: 'missing_jwt_field',
				},
				extraLoggerTypes.VAC_API_ERROR,
				logType.error
			);
			return {
				success: false,
				statusCode: HttpStatus.BAD_GATEWAY,
				message: 'Invalid response from Juspay VAC: missing jwt field',
				data: { message: 'Invalid response from Juspay VAC: missing jwt field', juspay_response: apiResponse?.data },
			};
		}
		let decryptedResponse;
		try {
			decryptedResponse = await _vacDecryptAndVerify(responseJwt, ourPrivateKeyPem, juspayPublicKeyPem, {
				mid,
				merchantOrderToken,
			});
		} catch (decryptErr) {
			await extraLogger(
				requestId || 'VAC_CARD',
				logOrder,
				{
					error: decryptErr.message,
					card_alias: card_details.card_alias,
				},
				extraLoggerTypes.VAC_RESPONSE_DECRYPT_FAIL,
				logType.error
			);
			return {
				success: false,
				statusCode: HttpStatus.BAD_GATEWAY,
				message: `Failed to decrypt Juspay VAC response: ${decryptErr?.message}`,
				data: {
					message: `Failed to decrypt Juspay VAC response: ${decryptErr?.message}`,
					raw_jwt: responseJwt,
				},
			};
		}

		if (decryptedResponse?.status !== 'SUCCESS') {
			await extraLogger(
				requestId || 'VAC_CARD',
				logOrder,
				{
					response_status: decryptedResponse?.status,
					card_alias: card_details.card_alias,
				},
				extraLoggerTypes.VAC_RESPONSE_INVALID_STATUS,
				logType.warn
			);
			return {
				success: false,
				statusCode: HttpStatus.BAD_GATEWAY,
				message: 'Juspay VAC returned a failure status',
				data: {
					message: 'Juspay VAC returned a failure status',
					juspay_response: decryptedResponse,
				},
			};
		}

		const card = decryptedResponse?.payload?.card || {};

		await extraLogger(
			requestId || 'VAC_CARD',
			logOrder,
			{
				card_alias: card_details.card_alias,
				card_id: card.card_id || card_details.card_alias,
			},
			extraLoggerTypes.VAC_CARD_FETCH_SUCCESS,
			logType.info
		);

		// Save the raw JWE response JWT (exactly as Juspay returned it) to the
		// cache with TTL determined by the merchant's "Save Card Exp" setting.
		// Default: 30 minutes (1800s). If the merchant has a non-zero Save Card Exp
		// in the merchant DB, that value (in SECONDS) is used instead.
		// A cache write failure must never fail the request.
		try {
			const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
			await CardAliasCache.create({
				card_alias: card_details.card_alias,
				mid,
				trans_id,
				response_jwt: responseJwt,
				expires_at: expiresAt,
			});
		} catch (cacheErr) {
			// Cache write failures are non-blocking, just log and continue
		}

		return {
			success: true,
			statusCode: HttpStatus.OK,
			message: HttpStatusMessages[HttpStatus.OK],
			data: {
				card_id: card.card_id || card_details.card_alias,
				card_number: card.card_number || null,
				isin: card.isin || null,
				nickname: card.nickname || null,
				card_exp_month: card.card_exp_month || null,
				card_exp_year: card.card_exp_year || null,
			},
		};
	} catch (error) {
		await extraLogger(
			requestId || 'VAC_CARD',
			{ merchant: { mid }, _id: requestId || 'VAC_CARD', merchant_order_token: merchantOrderToken || '' },
			{ error: error?.message },
			'VAC card fetch unexpected error',
			logType.error
		);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: error?.message || 'Failed to fetch VAC card details',
			data: { message: error?.message || 'Failed to fetch VAC card details' },
		};
	}
}

async function getBalanceSessionService(reqBody, mid, reqId) {
	try {
		const merchant = await Merchant.findOne({ mid: mid }).lean();
		if (!merchant) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Merchant not found',
				data: { message: 'Merchant not found' },
			};
		}

		const getAcquirer = merchant.acquirers.find((acq) => acq.status == true && acq.identifier == 'Wallet Curacao');
		if (!getAcquirer) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Acquirer not found',
				data: { message: 'Acquirer not found' },
			};
		}

		const acquirerDetails = await Acquirer.findOne({ _id: getAcquirer.name }).lean();
		if (!acquirerDetails) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Acquirer details not found',
				data: { message: 'Acquirer details not found' },
			};
		}

		const [acq, mode] = (acquirerDetails?.type ?? '').split('.');

		const client = AcquirerFactory.getClient(acq.toUpperCase(), mode.toUpperCase());

		reqBody.mid = mid;
		reqBody.agg_id = getAcquirer.name;

		const sessionResponse = await client.balanceSession(reqId, reqBody, getAcquirer.credential);
		if (sessionResponse.status) {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				message: HttpStatusMessages[HttpStatus.OK],
				data: {
					status: true,
					balance_detail: sessionResponse.data,
				},
			};
		} else {
			return {
				success: false,
				statusCode: HttpStatus.BAD_GATEWAY,
				message: 'Failed to create balance session',
				data: sessionResponse.data,
			};
		}
	} catch (error) {
		console.error('Error in getBalanceSessionService:', error);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: error.message || 'Error creating balance session',
		};
	}
}

module.exports = {
	createPaymentIntent,
	checkPaymentStatus,
	createSeamlessPayment,
	// Exported so the checkout binding of the server-internal call can be tested.
	createPaymentForCardToken,
	createDirectSeamlessIntent,
	// Exported for VP-3320 scenario coverage.
	vaultCardForOrder,
	processCardTokenPayment,
	checkDuplicateReq,
	saveCardToken,
	getOffersFromService,
	validateOffer,
	transactionStatusService,
	walletsListService,
	nbListService,
	processOrderQRService,
	paymentMailConfirmationService,
	processOrderService,
	createTestPaymentIntent,
	qpayWebhookService,
	getCustomerCardListService,
	retryIntentService,
	getBinListService,
	acquirerAuthAndCaptureService,
	verifyVPAService,
	saveToken,
	getCardToken,
	rsaDecryption,
	saveCardWithHtml,
	saveCardIntent,
	rsaEncryption,
	blockCard,
	seamlessPaymentRenderService,
	refundOrderService,
	refundOrderv1Service,
	refundOrderv12Service,
	refundOrderv11Service,
	refundStatusService,
	validateBinService,
	newValidateBinService,
	txnCancelledByUserService,
	createReconTxn,
	redemptionDetailsService,
	getVacCardDetailsService,
	getBalanceSessionService,
};
