const crypto = require('crypto');

const lookup = require('country-code-lookup');
const mongoose = require('mongoose');
const qs = require('qs');

const { AcquirerFactory } = require('./acquirers/AcquirerFactory.js');
const {
	rule_engine,
	tryAcquirer,
	checkAcquirerDowntime,
	getMerchantData,
	handleSuccessfulPayment,
	getMultipleHostData,
	host_total,
	get_acquirer_balance,
} = require('./util.js');
const geoip = require('../../../geoip/lib/geoip.js');
const { getCache, setCache } = require('../../cache/index.js');
const { CacheKey } = require('../../cache/types.js');
const config = require('../../config.js');
const { environment, isPII, appUrl } = require('../../config.js');
const ApiError = require('../../core/ApiError.js');
const Acquirer = require('../../database/models/acquirer.js');
const bulksms = require('../../database/models/bulksmsdata.js');
const config_settings = require('../../database/models/config_settings.js');
const Merchant = require('../../database/models/merchant.js');
const MerchantLogin = require('../../database/models/merchantLogin');
const MrtCardTokenDetails = require('../../database/models/mrt_card_token_details.js');
const MstCardTokenDetails = require('../../database/models/mst_card_token_details.js');
const Order = require('../../database/models/order.js');
const orderJourney = require('../../database/models/orderJourney.js');
const razorpayHeader = require('../../database/models/razorpayHeader.js');
const RefundModel = require('../../database/models/refundModel');
const restrictbinrange = require('../../database/models/restrictBinRange.js');
const restrictcard = require('../../database/models/restrictCard');
const restrictemail = require('../../database/models/restrictEmail');
const restrictissuercountry = require('../../database/models/restrictIssuerCountry.js');
const restrictmobilenumber = require('../../database/models/restrictMobileNumber');
const restrictusercountry = require('../../database/models/restrictUserCountry.js');
const riskSetting = require('../../database/models/ruleSetting.js');
const seamlessOrders = require('../../database/models/seamlessOrder.js');
const StatusCode = require('../../database/models/statusCode.js');
const UtrModel = require('../../database/models/utrModel.js');
const utr_confirmation = require('../../database/models/utrModel.js');
const Webhook = require('../../database/models/webhookData.js');
const XlsPoints = require('../../database/models/xlsPoints.js');
const axios = require('../../shared/axios/axiosLogger.js');
const { logType } = require('../../shared/loggers/types.js');
const { lookupBinRange } = require('../../shared/utils/binLookup.js');
const { evaluateBinRanges } = require('../../shared/utils/binRangeEvaluator.js');
const { formatTimestamp, isValidMongoId } = require('../../shared/utils/common.js');
const { saveJourny } = require('../../shared/utils/dbQuery.js');
const { decryptJSON, isCardRestricted } = require('../../shared/utils/encrypt.js');
const { isValidStatusUpdate } = require('../../shared/utils/index.js');
const { decrypt, parseAndValidateWebhookData } = require('../../shared/utils/index.js');
const keystore = require('../../shared/utils/keystore.js');
const { extraLogger, compactAcquirerResult, summarizeAcquirerPriority } = require('../../shared/utils/logger.js');
const orderstatus = require('../../shared/utils/orderStatus.js');
const extraLoggerTypes = require('../../types/enums/extraLogger.js');
const { HttpStatus, HttpStatusMessages } = require('../../types/enums/httpStatusCode.js');
const { StepStatus } = require('../../types/stepStatus.js');
const WebhookTypes = require('../../types/webhookTypes.js');
const { Steps } = require('../payment/acquirers/acqNames.js');
const OrderJourney = require('../../database/models/orderJourney.js');
/**
 * Get current date/time in a specific timezone using pure Node.js
 * Returns a Date object with timezone offset applied
 * @param {string} timezone - IANA timezone string (e.g., 'Asia/Dubai', 'America/New_York')
 * @returns {Date} Date object with timezone offset applied
 */
function getDateInTimezone(timezone) {
	// Default to India timezone if not provided
	const merchantTimezone = timezone || 'Asia/Kolkata';

	try {
		const now = new Date();

		// Get the date string in the target timezone
		const tzDateString = now.toLocaleString('en-US', {
			timeZone: merchantTimezone,
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
			hour: '2-digit',
			minute: '2-digit',
			second: '2-digit',
			hour12: false,
		});

		// Get the same moment in UTC to calculate offset
		const tzDate = new Date(tzDateString);
		const localDate = new Date(now.toLocaleString('en-US', { hour12: false }));

		// Calculate the offset between merchant timezone and local server timezone
		const offset = tzDate.getTime() - localDate.getTime();

		// Apply offset to get the actual time in merchant's timezone
		return new Date(now.getTime() + offset);
	} catch (error) {
		console.error(`Invalid timezone '${merchantTimezone}', falling back to India time:`, error.message);
		// Fallback to India timezone
		if (merchantTimezone !== 'Asia/Kolkata') {
			return getDateInTimezone('Asia/Kolkata');
		}
		return new Date();
	}
}

/**
 * Format a date in a specific timezone for display
 * @param {Date} date - The date to format
 * @param {string} timezone - IANA timezone string
 * @returns {string} Formatted date string
 */
function formatDateInTimezone(date, timezone) {
	const merchantTimezone = timezone || 'Asia/Kolkata';
	try {
		return date.toLocaleString('en-US', {
			timeZone: merchantTimezone,
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
			hour: '2-digit',
			minute: '2-digit',
			second: '2-digit',
			hour12: false,
			timeZoneName: 'short',
		});
	} catch (error) {
		return date.toISOString();
	}
}

async function captureOrder(params) {
	//NOSONAR
	const { orderId, reqId, queryParameters, devicetype, req } = params;

	const isValidObjectId = isValidMongoId(orderId);

	if (!isValidObjectId) {
		try {
			await new OrderJourney({
				orderid: order?._id || orderId,
				title: 'Core Capture Failed',
				useragent: JSON.stringify(req.headers['user-agent']),
				ipaddress: req.socket.remoteAddress,
				failure_reason: {
					source: 'USER',
					code: null,
					message: 'Invalid Order Id',
					action: null,
					step: 'Core Capture',
					raw: null,
				},
			}).save();
		} catch (journeyErr) {
			extraLogger(extraLoggerTypes.ERROR, 'capturePayment: failed to save order journey', { error: journeyErr?.message });
		}
		return {
			success: false,
			statusCode: HttpStatus.BAD_REQUEST,
			render_type: 'render',
			render_data: {
				errormsg: 'Unable to process payment at this time. Reason:- Invalid order ID format.',
				view_name: 'error',
			},
			message: 'Invalid order ID format',
			order: null,
			stepStatus: StepStatus.ORDER_ID_INVALID,
		};
	}

	let order = await Order.findOne({ _id: orderId }).lean();
	if (!order) {
		try {
			await new OrderJourney({
				orderid: order?._id || orderId,
				title: 'Core Capture Failed',
				useragent: JSON.stringify(req.headers['user-agent']),
				ipaddress: req.socket.remoteAddress,
				failure_reason: {
					source: 'USER',
					code: null,
					message: 'Order Not Found',
					action: null,
					step: 'Core Capture',
					raw: null,
				},
			}).save();
		} catch (journeyErr) {
			extraLogger(extraLoggerTypes.ERROR, 'capturePayment: failed to save order journey', { error: journeyErr?.message });
		}
		return {
			success: false,
			statusCode: HttpStatus.NOT_FOUND,
			render_type: 'render',
			render_data: {
				errormsg: 'Unable to process payment at this time. Reason:- Order not found.',
				view_name: 'error',
			},
			message: 'Order not found',
			order: null,
			stepStatus: StepStatus.ORDER_NOT_FOUND,
		};
	}

	// Core Capture Started — saved after order is confirmed to exist
	try {
		await new OrderJourney({
			orderid: order?._id || orderId,
			title: 'Core Capture Started',
			useragent: JSON.stringify(req.headers['user-agent']),
			ipaddress: req.socket.remoteAddress,
		}).save();
	} catch (journeyErr) {
		extraLogger(extraLoggerTypes.ERROR, 'capturePayment: failed to save order journey', { error: journeyErr?.message });
	}

	let initial_status = order.status;

	if (order.status !== 'CREATED' || !['SIT', 'UAT', 'PROD'].includes(environment)) {
		try {
			await new OrderJourney({
				orderid: order?._id || orderId,
				title: 'Core Capture Failed',
				useragent: JSON.stringify(req.headers['user-agent']),
				ipaddress: req.socket.remoteAddress,
				failure_reason: {
					source: 'USER',
					code: 'NOT_VALID_STATE',
					message: 'Order is not in a valid state for capture',
					action: null,
					step: 'Core Capture',
					raw: null,
				},
			}).save();
		} catch (journeyErr) {
			extraLogger(extraLoggerTypes.ERROR, 'capturePayment: failed to save order journey', { error: journeyErr?.message });
		}
		return {
			success: false,
			statusCode: HttpStatus.BAD_REQUEST,
			render_type: 'render',
			render_data: {
				errormsg: 'Unable to process payment at this time. Reason:- Order is not in a valid state for capture.',
				view_name: 'error',
			},
			message: 'Order is not in a valid state for capture',
			order: { ...order, initial_status: initial_status },
			stepStatus: StepStatus.ORDER_MISSING_INFO,
		};
	}

	const merchantInfo = await Merchant.findOne(
		{ _id: order.merchant.id },
		{
			merchant_logo: 0,
			payout_acquirers: 0,
			payout_services: 0,
			// 'services.upis': 0, # We need these 2 for Indigo that's why commented.
			// 'services.banks': 0,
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
			bank_transfer_details: 0,
			tax: 0,
			allow_acq_mail: 0,
			qr_code_round_robin: 0,
			bank_transfer_round_robin: 0,
			updatedAt: 0,
			createdAt: 0,
			is_bank_transfer: 0,
			allowed_currencies: 0,
			whitelabel_id: 0,
			qr_mapping_name: 0,
			qr_mapping_code: 0,
			qr_mapping: 0,
			allow_international_pay: 0,
			is_qr_code: 0,
			surcharge_fixedfees: 0,
			surcharge_percentfees: 0,
			is_surcharge_on: 0,
			reseller_id: 0,
			is_random_customer: 0,
		}
	).lean();

	if (!merchantInfo) {
		return {
			success: false,
			statusCode: HttpStatus.NOT_FOUND,
			render_type: 'render',
			render_data: {
				errormsg: 'Unable to process payment at this time. Reason:- Merchant not found.',
				view_name: 'error',
			},
			message: 'Merchant not found',
			order: { ...order, initial_status },
			stepStatus: StepStatus.MERCHANT_NOT_FOUND,
		};
	}

	if (!merchantInfo.acquirers) {
		return {
			success: false,
			statusCode: HttpStatus.BAD_REQUEST,
			render_type: 'render',
			render_data: {
				errormsg: 'Unable to process payment at this time. Reason:- Merchant acquirers not configured.',
				view_name: 'error',
			},
			message: 'Merchant acquirers not configured',
			order: { ...order, initial_status },
			stepStatus: StepStatus.ACQ_NOT_FOUND,
		};
	}

	// Check for session timeout using order.createdAt + merchant's session_timeout
	// Compare times in merchant's timezone
	const sessionTimeoutMinutes = merchantInfo.session_timeout || 15; // default 15 minutes
	const merchantTimezone = merchantInfo.timezone || 'Asia/Kolkata';

	// Get current time in merchant's timezone
	const currentTimeInMerchantTz = getDateInTimezone(merchantTimezone);

	// Calculate session expiration time (order.createdAt + timeout duration)
	const orderCreatedAt = new Date(order.createdAt);
	const sessionExpiresAt = new Date(orderCreatedAt.getTime() + sessionTimeoutMinutes * 60 * 1000);

	if (currentTimeInMerchantTz > sessionExpiresAt) {

		// session timout step
		try {
			await new OrderJourney({
				orderid: order?._id || orderId,
				title: 'Core Capture Failed',
				useragent: JSON.stringify(req.headers['user-agent']),
				ipaddress: req.socket.remoteAddress,
				failure_reason: {
					source: 'USER',
					code: 'SESSION_TIMEOUT',
					message: `Session expired after ${sessionTimeoutMinutes} minutes of inactivity`,
					step: 'CHECKOUT',
					raw: null,
				}
			}).save();
		} catch (journeyErr) {
			extraLogger(extraLoggerTypes.ERROR, 'capturePayment: failed to save order journey', { error: journeyErr?.message });
		}

		// Log session timeout with times formatted in merchant's timezone
		await extraLogger(
			reqId,
			order,
			{
				sessionTimeoutMinutes,
				merchantTimezone,
				currentTime: formatDateInTimezone(currentTimeInMerchantTz, merchantTimezone),
				sessionExpiresAt: formatDateInTimezone(sessionExpiresAt, merchantTimezone),
				orderCreatedAt: formatDateInTimezone(orderCreatedAt, merchantTimezone),
			},
			extraLoggerTypes.SESSION_TIMEOUT,
			'ERROR'
		);
		// Update order status to SESSION_EXPIRED
		await Order.updateOne(
			{ _id: orderId },
			{
				status: 'SESSION_EXPIRED',
				message: 'Session timeout exceeded',
				failure_reason: {
					source: 'USER',
					code: 'SESSION_TIMEOUT',
					message: `Session expired after ${sessionTimeoutMinutes} minutes of inactivity`,
					step: 'CHECKOUT',
					raw: null,
				},
			}
		);
		return {
			success: false,
			statusCode: HttpStatus.BAD_REQUEST,
			render_type: 'render',
			render_data: {
				errormsg: 'Session timeout exceeded',
				view_name: 'error',
			},
			message: 'Session timeout exceeded',
			order: { ...order, initial_status },
			stepStatus: StepStatus.SESSION_TIMEOUT,
		};
	}

	order.customer_email = isPII ? decrypt(order.customer_email) : order.customer_email;
	order.customer_mobile = isPII ? decrypt(order.customer_mobile) : order.customer_mobile;

	order.amount = order.amount / 100;

	const currentDate = new Date();
	const downtimePeriod = new Date(currentDate.getTime() - 30 * 60 * 1000);
	let notifyEnabled = false;
	if (merchantInfo.allow_acq_mail) {
		notifyEnabled = ['auto', 'both'].includes(merchantInfo?.allow_acq_mail);
	}
	const activeRules = merchantInfo.rules?.filter((rule) => rule.status === true || rule.status === 'true') || [];
	// Tracks the rule-engine winner when it was only a priority fallback (no rule
	// matched), so Flow-2 can skip re-trying the same acquirer.
	let attemptedAcquirerId = null;
	let errorMessage = 'Something went wrong, unable to process payment.';

	// Flow-1: get Acquirer from rule engine.
	if (activeRules.length > 0) {
		// await extraLogger(reqId, order, merchantInfo.rules, extraLoggerTypes.ACQUIRER_RULE);
		const acquirer = await rule_engine({ order, merchantInfo });
		try {
			await new OrderJourney({
				orderid: order?._id || orderId,
				title: `Selected ${acquirer.identifier || 'Acquirer'} From Rules`,
				useragent: JSON.stringify(req.headers['user-agent']),
				ipaddress: req.socket.remoteAddress,
			}).save();
		} catch (journeyErr) {
			extraLogger(extraLoggerTypes.ERROR, 'capturePayment: failed to save order journey', {
				error: journeyErr?.message,
			});
		}

		// A rule explicitly selected this acquirer → respect it strictly and fail hard
		// (no priority fallback). When no rule matched, the rule engine falls back to
		// the top-priority acquirer; in that case a down/failed acquirer falls through
		// to Flow-2 so the next priority is tried.
		const ruleMatched = acquirer?.rule_matched === true;

		if (!acquirer?.name) {
			// Rule engine returned nothing (e.g. no active acquirers) → fall back to Flow-2
			console.error('Rule engine did not return a valid acquirer, falling back to Flow-2');
		} else if (!isValidMongoId(acquirer.name)) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				render_type: 'render',
				render_data: {
					errormsg: 'Unable to process payment at this time. Reason:- Invalid acquirer ID from rule engine.',
					view_name: 'error',
				},
				message: 'Invalid acquirer ID from rule engine',
				order: { ...order, initial_status },
				stepStatus: StepStatus.ACQ_ID_INVALID,
			};
		} else if (await checkAcquirerDowntime(acquirer.name, downtimePeriod)) {
			if (ruleMatched) {
				return {
					success: false,
					statusCode: HttpStatus.SERVICE_UNAVAILABLE,
					render_type: 'render',
					render_data: {
						errormsg: 'Unable to process payment at this time. Reason:- Acquirer is in downtime.',
						view_name: 'error',
					},
					message: 'Acquirer is in downtime',
					order: { ...order, initial_status },
					stepStatus: StepStatus.ACQ_PROCESS_FAIL,
				};
			}
			// Priority fallback acquirer is down → skip it and try the next priority
			console.warn(`Rule-engine fallback acquirer ${acquirer.name} is in downtime, falling back to priority flow`);
			attemptedAcquirerId = acquirer.name;
		} else {
			const acquirers_info = await Acquirer.findById(acquirer.name, {
				type: 1,
				services: 1,
				name: 1,
				code: 1,
				credentials: 1,
			});

			const result = await tryAcquirer(reqId, acquirer, acquirers_info, order, merchantInfo, orderId, req, {
				notifyEnabled: false,
				queryParameters,
				devicetype,
			});

			if (result.success) {
				return result.response;
			}
			if (ruleMatched) {
				return {
					success: false,
					statusCode: HttpStatus.SERVICE_UNAVAILABLE,
					render_type: 'render',
					render_data: {
						errormsg: result.message || 'Unable to process payment at this time. Reason:- Acquirer processing failed.',
						view_name: 'error',
					},
					message: result.message || 'Acquirer processing failed',
					order: { ...order, initial_status },
					stepStatus: StepStatus.ACQ_PROCESS_FAIL,
				};
			}
			// Priority fallback acquirer failed → skip it and try the next priority
			console.error(
				`Rule-engine fallback acquirer ${acquirer.name} failed: ${result.message || 'unknown'}, falling back to priority flow`
			);
			attemptedAcquirerId = acquirer.name;
			errorMessage = result.message || errorMessage;
		}
	}

	// Flow-2: If rules are not present, work with the acquirers array.
	let acquirers = merchantInfo.acquirers.filter((acq) => acq.status).sort((a, b) => a.proprity - b.proprity);
	//acquier selected priority
	await extraLogger(reqId, order, summarizeAcquirerPriority(acquirers), 'GET_ACQUIRER_FROM_PRIORITY');

	for (const acquirer of acquirers) {
		// Skip an acquirer already attempted as the rule-engine priority fallback
		if (attemptedAcquirerId && acquirer.name === attemptedAcquirerId) {
			console.warn(`Acquirer ${acquirer.type} already attempted in rule-engine flow, skipping to next acquirer`);
			continue;
		}
		if (!isValidMongoId(acquirer.name)) {
			console.error(`Invalid acquirer ID: ${acquirer.name}, skipping to next acquirer`);
			continue;
		}
		const acquirerId = acquirer.name;
		// Check if acquirer was recently down
		if (await checkAcquirerDowntime(acquirerId, downtimePeriod)) {
			console.warn(`Acquirer ${acquirer.type} is in downtime, skipping to next acquirer`);
			await extraLogger(
				reqId,
				order,
				{ acquirerId, downtimePeriod, message: `ACQUIRER_${acquirer.type}_IS_IN_DOWNTIME` },
				`ACQUIRER_${acquirer.type}_IS_IN_DOWNTIME`
			);

			continue;
		}

		const acquirers_info = await Acquirer.findById(acquirerId, {
			type: 1,
			services: 1,
			name: 1,
			code: 1,
			credentials: 1, // Ensure credentials are fetched
		});
		const result = await tryAcquirer(reqId, acquirer, acquirers_info, order, merchantInfo, orderId, req, {
			notifyEnabled,
		});

		if (result.success) {
			return result.response;
		} else {
			errorMessage = result.message || errorMessage;
			continue; //NOSONAR // Continue to the next acquirer if this one fails
		}
	}
	return {
		success: false,
		statusCode: HttpStatus.SERVICE_UNAVAILABLE,
		render_type: 'render',
		render_data: {
			// errormsg: 'Unable to process payment at this time. Please try again later or contact support.',
			errormsg: errorMessage,
			view_name: 'error',
		},
		message: 'Ooopsss!!!',
		order: { ...order, initial_status: initial_status },
		stepStatus: StepStatus.PROCESS_FAIL,
	};
}

/**
 * Persists acquirer-side reward redemption (Juspay + Capillary) into xlsPoints.
 *
 * Unlike the NGenius flow — where PayFlow collects the points selection and creates
 * the xlsPoints record at seamless-payment time — Capillary burns the points on
 * Juspay's hosted page. So the only place we learn how many points were redeemed
 * is the callback status check, via `reward_details`.
 *
 * Non-points transactions (NB / card / UPI / wallet) return `reward_details: null`
 * from Juspay's statusCheck, so they are skipped.
 *
 * The write is an upsert with `$setOnInsert`, which makes repeat callbacks (and a
 * webhook arriving for the same order) idempotent — an existing record is never
 * overwritten, so refund-time cancel_points bookkeeping stays intact.
 *
 * @param {object} order - order document (post status update)
 * @param {object} statusData - `intgr_status.data` from the acquirer statusCheck
 * @param {string} reqId - request UUID, for Kibana logging
 * @returns {Promise<void>}
 */
async function persistRewardPoints(order, statusData, reqId) {
	const rewardDetails = statusData?.reward_details;
	const pointsRedeemed = Number(rewardDetails?.points_redeemed || 0);

	// Not a points-based transaction — nothing to store
	if (!rewardDetails || !pointsRedeemed) {
		return;
	}

	try {
		const additionalInfo = order.additional_info || {};
		const rewardRule = Array.isArray(additionalInfo.reward_rules) ? additionalInfo.reward_rules[0] : null;
		const conversionRatio = rewardRule?.conversion_ratio ?? null;
		const vouchers = Array.isArray(rewardDetails.voucher_info) ? rewardDetails.voucher_info : [];

		await XlsPoints.updateOne(
			{ orderId: order._id },
			{
				// Vouchers don't touch refund bookkeeping, so they may fill in an existing record too
				...(vouchers.length > 0 && { $set: { voucher_info: vouchers } }),
				$setOnInsert: {
					orderId: order._id,
					points: rewardRule?.user_balance ?? null,
					used: pointsRedeemed,
					numberofpointsredeemed: pointsRedeemed,
					ratio: conversionRatio,
					// Capillary has already burned the points by the time the callback lands
					IsRedeem: true,
					IsRedeemProcessing: false,
					IsCancel: false,
					refId: rewardDetails.redemption_id || '',
					entityid: additionalInfo['CAPILLARY:customer_id'] || '',
					pointValue: conversionRatio !== null ? parseFloat((pointsRedeemed * conversionRatio).toFixed(2)) : 0,
					conversionType: statusData.payment_method || '',
					isPointConversion: false,
					cancel_points: 0,
					// Seeds the refund flow: cancel_points can never exceed this
					remaining_cancel_points: pointsRedeemed,
				},
			},
			{ upsert: true }
		);

		await extraLogger(
			reqId,
			order,
			{
				pointsRedeemed,
				redemptionId: rewardDetails.redemption_id || '',
				paymentMethod: statusData.payment_method || '',
				voucherCount: vouchers.length,
			},
			'REWARD_POINTS_STORED'
		);
	} catch (error) {
		// Never fail the customer's payment callback because points bookkeeping failed
		console.error('Failed to persist reward points for order', order._id, error?.message);
		await extraLogger(reqId, order, { error: error?.message }, 'REWARD_POINTS_STORE_ERROR', logType.error);
	}
}

async function processPaymentResponse(orderId, req, reqId) {
	//NOSONAR
	const CACHE_TTL_SECONDS = 3600; // 1 hour for cache
	//if req.body then put in args
	const args = req.body || {};

	const isValidObjectId = isValidMongoId(orderId);

	if (!isValidObjectId) {
		return {
			type: 'render',
			view: 'error',
			data: {
				errormsg: `Unable to process payment at this time. Reason:- Invalid order ID format: ${orderId}.`,
				view_name: 'error',
			},
			order: {
				_id: orderId,
			},
			message: 'Invalid order ID format',
			statusCode: HttpStatus.BAD_REQUEST,
		};
	}

	//5.callback Received
	await saveJourny(orderId, 'Callback Received', req);
	let order = await Order.findById(orderId).lean();

	if (!order) {
		// Edge case: Order not found
		throw ApiError.notFound('Order not found.');
	}

	await Order.updateOne(
		{ _id: orderId },
		{
			billing_address: req.body?.billing_address ?? '',
			billing_city: req.body?.billing_city ?? '',
			billing_state: req.body?.billing_state ?? '',
			billing_zip: req.body?.billing_zip ?? '',
		}
	);

	let initial_status = order.status;
	// timeout shortcut: return cancel URL immediately
	if (req.query.timeout === 'true') {
		if (!order) {
			throw ApiError.notFound('Order not found.');
		}
		return {
			type: 'timeout',
			url: order.pg_cancel_url,
			order: { ...order, initial_status },
			stepStatus: StepStatus.TIMEOUT,
		};
	}

	// Decrypt customer details if PII is enabled
	if (isPII) {
		order.customer_email = decrypt(order.customer_email);
		order.customer_mobile = decrypt(order.customer_mobile);
	}

	const acquirers_details = await Acquirer.findOne(
		{
			_id: order.acquirer_id,
		},
		{
			type: 1,
		}
	);

	const merchantInfo = await Merchant.findById(order.merchant.id, {
		mid: 1,
		password: 1,
		aes_salt: 1,
		oauth2_config: 1,
		reedem_api: 1,
		reedem_api_headers: 1,
		reedem_api_body: 1,
		cancel_reedem_api: 1,
		cancel_reedem_api_headers: 1,
		cancel_reedem_api_body: 1,
		token_api: 1,
		token_storage: 1,
		dummyCardNo: 1,
	}).lean();
	const [acq, mode] = (acquirers_details?.type ?? '').split('.');
	if (!acq || !mode) {
		console.error(`Invalid acquirer type format for ${acquirers_details.name}: ${acquirers_details.type}. Skipping.`);
	}

	const formattedMode = mode.toUpperCase();
	if (!['SEAMLESS', 'NONSEAMLESS'].includes(formattedMode)) {
		console.error(`Invalid mode for acquirer ${acquirers_details.name}: ${formattedMode}. Skipping.`);
	}

	const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);

	// calling xls points model:
	const xlsPointsData = await XlsPoints.findOne({ orderId: order._id }).lean();

	// Pass the original order object, merchantInfo, and acquirer's credentials

	if (args) {
		order = {
			...order,
			callbackdata: args,
			merchantInfo: merchantInfo,
			xlsPointsData,
			_callerSource: 'CALLBACK',
		};
	}

	const intgr_status = await client.statusCheck(reqId, order, order.acquirer_info, req);
	// 6. acquier status check
	await extraLogger(
		reqId,
		order,
		compactAcquirerResult(intgr_status),
		`ACQUIRER_(${acq.toUpperCase()}, ${formattedMode})_INTEGRATION_STATUS`
	);

	const acquirerType = order.acquirer_type;


	if (!intgr_status.success) {
		await saveJourny(orderId, `${acquirerType} Status Check Failed`, req, {
			source: intgr_status?.data?.failure_source || 'UNKNOWN',
			code: intgr_status?.data?.failure_code || null,
			message: intgr_status?.data?.failure_message || null,
			action: null, // no equivalent field in intgr_status — set explicitly if you have logic to derive this
			step: intgr_status?.data?.failure_step || null,
			raw: intgr_status?.data?.raw_response || null,
		});
		await Order.updateOne(
			{ _id: orderId },
			{
				message: intgr_status.message || 'Integration status check failed',
				payment_type: (order.payment_type === 'EMI' ? 'EMI' : intgr_status.data?.payment_type) || 'unknown',
				failure_reason: {
					source: intgr_status.data?.failure_source || intgr_status.failure_source || 'ACQUIRER',
					code: intgr_status.data?.failure_code || intgr_status.failure_code || null,
					message: intgr_status.data?.failure_message || intgr_status.message || 'Integration status check failed',
					step: intgr_status.data?.failure_step || intgr_status.failure_step || 'STATUS_CHECK',
					raw: null,
				},
			}
		);
		// Original logic redirects to success_url if intgr_status is falsy.
		// This might indicate a scenario where the check itself means success or no further action.
		console.warn(`Integration status check returned falsy for order ${orderId}. Redirecting to fail_url.`);
		if (
			acquirerType === 'AUTHORIZENET_NONSEAMLESS' ||
			acquirerType === 'QR_REDIRECT' ||
			acquirerType === 'UPI_POST_FORM' ||
			acquirerType === 'netauthorize.nonseamless'
		) {

			await saveJourny(orderId, 'User Redirected to Failed URL', req, order?.failure_reason);

			return {
				type: 'json_success',
				data: { url: order.fail_url },
				message: 'Payment failed.',
				order: { ...order, initial_status },
				stepStatus: StepStatus.PAYMENT_FAILED,
			};
		}

		if (acquirerType == 'ngenius.seamless' || acquirerType == 'ngeniusstandard.seamless') {
			await saveJourny(orderId, 'User Redirected to  Failed URL', req, order?.failure_reason);

			return {
				type: 'url_redirect',
				url: order.fail_url,
				order: { ...order, initial_status },
				stepStatus: StepStatus.PAYMENT_FAILED,
			};
		}
		await saveJourny(orderId, 'User Redirected to  Failed URL', req, order?.failure_reason);

		return {
			type: 'redirect',
			url: order.fail_url,
			order: { ...order, initial_status },
			stepStatus: StepStatus.INTEGRATION_STATUS_FALSE,
		};
	}

	await saveJourny(orderId, `${acquirerType} Status Check Success`, req, order?.failure_reason);


	let acquirerStatuses = await Acquirer.findById(order.acquirer_id, { status_mapping: 1 }).lean();
	if (!acquirerStatuses || !acquirerStatuses.status_mapping) {
		// Edge case: Acquirer status mapping configuration is missing.
		throw ApiError.internal('Acquirer status mapping not found or invalid.');
	}

	let decReq;
	let merchant;
	let saveCardFlag = false;

	if (order.payment_method_details?.card_details?.enc_card) {
		let encCardDetails = order.payment_method_details.card_details.enc_card;
		delete order.payment_method_details.card_details.enc_card;

		await Order.updateOne(
			{ _id: orderId },
			{
				$unset: {
					'payment_method_details.card_details.enc_card': 1,
				},
			}
		);

		merchant = await Merchant.findById(order.merchant.id).lean();

		let formatRsaResp = await formatRsaKeys(merchant.payflow_private_rsa, 'private');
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

		decReq = await rsaDecryptWithPrivateKey(payflowPrivateRsa, encCardDetails);
		saveCardFlag = true;
	}

	const dbStatusEntry = acquirerStatuses.status_mapping.find((dt) => dt.aqcode === intgr_status.data.status_code);
	// await extraLogger(reqId, order, dbStatusEntry, `ACQUIRER_${(acq.toUpperCase(), formattedMode)}_DB_STATUS_ENTRY`);
	if (!dbStatusEntry) {
		await saveJourny(orderId, `${acquirerType} Status Mapping Failed`, req, order?.failure_reason);

		// Edge case: No matching status mapping for the acquirer's response code.
		console.error(`Status mapping failed for order ${orderId}: No mapping for aqcode ${intgr_status.data.status_code}`);
		return {
			type: 'redirect',
			url: order.fail_url,
			order: { ...order, initial_status },
			stepStatus: StepStatus.STATUS_MAPPING_FAILED,
		}; // Default to fail_url as per original logic
	}

	let dbStatusCodeDetails = getCache(`${CacheKey.DB_STATUS_CODE_BY_CODE}_${dbStatusEntry.code}`);
	if (!dbStatusCodeDetails) {
		dbStatusCodeDetails = await StatusCode.findOne({ code: dbStatusEntry.code }).lean();
		if (dbStatusCodeDetails) {
			setCache(`${CacheKey.DB_STATUS_CODE_BY_CODE}_${dbStatusEntry.code}`, dbStatusCodeDetails, CACHE_TTL_SECONDS);
		}
	}

	if (!dbStatusCodeDetails) {
		await saveJourny(orderId, `${acquirerType} Status Mapping Failed`, req, order?.failure_reason);

		// Edge case: The mapped internal status code does not exist in the database.
		console.error(`Status mapping failed for order ${orderId}: DB status code ${dbStatusEntry.code} not found.`);
		return {
			type: 'redirect',
			url: order.fail_url,
			order: { ...order, initial_status },
			stepStatus: StepStatus.STATUS_MAPPING_FAILED,
		}; // Default to fail_url
	}

	//status mapping order journey
	await saveJourny(orderId, `${acquirerType} status is ${dbStatusEntry.code} mapped with ${dbStatusCodeDetails.abbreviation}`, req, order?.failure_reason);

	let updatePayload = {
		status: dbStatusCodeDetails.abbreviation,
		message: dbStatusCodeDetails.message,
		supplier_message: intgr_status.data.message,
		acquirer_transaction_id: intgr_status.data.acquirer_transaction_id,
		// payment_type: intgr_status.data.payment_type,
	};

	// Persist failure_reason only when the acquirer returned actual failure details.
	// This avoids false writes for AUTHORIZED, REFUNDED, CANCELLED, REVERSED etc.
	const hasAcquirerFailureDetails = !!(
		intgr_status.data?.failure_source ||
		intgr_status.data?.failure_code ||
		intgr_status.data?.failure_message
	);
	if (hasAcquirerFailureDetails) {
		const existingFailureReason = order.failure_reason;
		const hasSpecificFailureReason = existingFailureReason?.step && existingFailureReason.step !== 'PAYMENT_RESPONSE';
		if (!hasSpecificFailureReason) {
			updatePayload.failure_reason = {
				source: intgr_status.data.failure_source || 'ACQUIRER',
				code: intgr_status.data.failure_code || intgr_status.data?.status_code || null,
				message: intgr_status.data.failure_message || intgr_status.data?.message || null,
				action: intgr_status.data?.failure_action || null,
				step: intgr_status.data?.failure_step || 'PAYMENT_RESPONSE',
				raw: null,
			};
		}
	}

	if (intgr_status.data.authorizationCode) {
		updatePayload = {
			...updatePayload,
			authorizationCode: intgr_status.data.authorizationCode,
		};
	}

	// If the payment has now reached a terminal success state, clear any stale
	// failure_reason that may have been persisted during a transient intermediate
	// state (e.g. AWAIT_3DS for NGenius, or any acquirer pending state).
	const TERMINAL_SUCCESS_ABBREVIATIONS = new Set(['CAPTURED', 'PURCHASED', 'AUTHORIZED', 'AUTHORISED']);
	const updateOperation = { $set: updatePayload };
	if (
		!hasAcquirerFailureDetails &&
		TERMINAL_SUCCESS_ABBREVIATIONS.has(dbStatusCodeDetails.abbreviation) &&
		order.failure_reason
	) {
		updateOperation.$unset = { failure_reason: '' };
	}
	order = await Order.findByIdAndUpdate(order._id, updateOperation, { new: true, lean: true });
	// webhhokcall(orderId); // For future use - kept commented

	const abbreviation = dbStatusCodeDetails.abbreviation;

	// On a successful payment, store acquirer-side reward redemption (Juspay/Capillary)
	// into xlsPoints. No-op when the transaction was not points-based.
	if (abbreviation === 'CAPTURED') {
		await persistRewardPoints(order, intgr_status.data, reqId);
	}

	// if (abbreviation === 'REFUNDED' && order.acquirer_type == 'ngenius.seamless') {
	// 	return {
	// 		type: 'url_redirect',
	// 		url: order.success_url,
	// 		order: { ...order, initial_status },
	// 		stepStatus: StepStatus.PAYMENT_RESPONSE_CREATED_AND_REFUNDED,
	// 	};
	// }

	if (abbreviation === 'CAPTURED') {
		await saveJourny(orderId, 'User Redirected to Success URL', req, order?.failure_reason);

		// Commit any card token created for this transaction during checkout.
		// Tokens are written by createSeamlessPayment() while the payment is
		// still in flight, so they default to is_deleted: true. The transaction
		// has now reached CAPTURED, so the card is genuinely usable — flip them
		// visible. Tokens on failed or abandoned payments are never committed.
		//
		// The join is order.mrt_card_token_id, which vaultCardForOrder() sets on
		// every path (created, reused, shared, or paid with). Do NOT join on
		// reference_id: that records the transaction the token was *created*
		// against and is deliberately not updated on reuse, so a token created on
		// one transaction and reused on another could never be committed by the
		// later one. This runs before the acquirer-specific returns below so every
		// CAPTURED path is covered. A failure must not break the success redirect.
		try {
			// Legacy fallback covers orders created before mrt_card_token_id existed.
			const tokenFilter = order.mrt_card_token_id
				? { _id: order.mrt_card_token_id, is_deleted: true }
				: { reference_id: order.trans_id, MID: order.merchant.mid, is_deleted: true };
			const committedTokens = await MrtCardTokenDetails.updateMany(tokenFilter, {
				$set: { is_deleted: false, updated_at: new Date() },
			});
			if (committedTokens.modifiedCount > 0) {
				await extraLogger(
					reqId,
					order,
					{
						trans_id: order.trans_id,
						mrt_card_token_id: order.mrt_card_token_id,
						committed: committedTokens.modifiedCount,
					},
					'CARD_TOKEN_COMMITTED_ON_CAPTURE'
				);
			}
		} catch (tokenCommitError) {
			console.error('Error committing card token on capture:', tokenCommitError);
			await extraLogger(
				reqId,
				order,
				{ trans_id: order.trans_id, error: tokenCommitError.message },
				'CARD_TOKEN_COMMIT_FAILED',
				logType.error
			);
		}

		//final step respone url
		if (saveCardFlag) {
			// Hosted save-card flow. This vaults the card and refunds the
			// verification charge, then we commit the row it just created —
			// same rule, only on CAPTURED.
			const hostedSaveResult = await saveCard(decReq, merchant, order.trans_id);
			if (hostedSaveResult?.mrt_id) {
				await MrtCardTokenDetails.updateOne(
					{ _id: hostedSaveResult.mrt_id },
					{ $set: { is_deleted: false, updated_at: new Date() } }
				);
			}
		}
		if (order.acquirer_type == 'ngenius.seamless' || order.acquirer_type == 'ngeniusstandard.seamless') {

			return {
				type: 'url_redirect',
				url: order.success_url,
				order: { ...order, initial_status },
				stepStatus: StepStatus.PAYMENT_RESPONSE_CREATED,
			};
		}
		if (
			acquirerType === 'QR_REDIRECT' ||
			acquirerType === 'UPI_POST_FORM' ||
			acquirerType === 'netauthorize.nonseamless'
		) {

			return {
				type: 'json_success',
				data: { url: order.success_url },
				message: 'Payment successful.',
				order: { ...order, initial_status },
				stepStatus: StepStatus.PAYMENT_RESPONSE_CREATED,
			};
		}

		return {
			type: 'redirect',
			url: order.success_url,
			order: { ...order, initial_status },
			stepStatus: StepStatus.PAYMENT_RESPONSE_CREATED,
		};
	}

	if (abbreviation === 'PENDING' && (acquirerType === 'QR_REDIRECT' || acquirerType === 'UPI_POST_FORM')) {
		return {
			type: 'json_success',
			data: { url: order.success_url },
			message: 'Payment pending.',
			order: { ...order, initial_status },
			stepStatus: StepStatus.PAYMENT_PENDING,
		};
	}

	if (acquirerType === 'POST_FORM_TEZJET' && (abbreviation === 'PENDING' || abbreviation === 'INPROGRESS')) {
		return {
			type: 'json_success',
			data: { status: 'Pending' },
			message: 'Payment pending.',
			order: { ...order, initial_status },
			stepStatus: StepStatus.PAYMENT_PENDING,
		};
	}
	//testing can be done after deployment

	if (order.acquirer_type == 'juspay.nonseamless' && req.body.status == 'NEW' && req.body.sdk_status == 'backpressed') {
		// Default case for other non-captured statuses
		return {
			type: 'redirect',
			url: order.pg_cancel_url,
			order: { ...order, initial_status },
			stepStatus: StepStatus.PAYMENT_FAILED,
		};
	}

	if (order.acquirer_type == 'ngenius.seamless' || order.acquirer_type == 'ngeniusstandard.seamless') {
		await saveJourny(orderId, 'User Redirected to Failed URL', req, order?.failure_reason);

		return {
			type: 'url_redirect',
			url: order.fail_url,
			order: { ...order, initial_status },
			stepStatus: StepStatus.PAYMENT_FAILED,
		};
	}

	if (
		abbreviation !== 'CAPTURED' &&
		(acquirerType === 'AUTHORIZENET_NONSEAMLESS' ||
			acquirerType === 'QR_REDIRECT' ||
			acquirerType === 'UPI_POST_FORM' ||
			acquirerType === 'netauthorize.nonseamless' ||
			acquirerType === 'ngenius.seamless' ||
			acquirerType === 'ngeniusstandard.seamless')
	) {

		if (saveCardFlag) {
			await saveCard(decReq, merchant, order.trans_id);
		}
		if (order.acquirer_type == 'ngenius.seamless' || order.acquirer_type == 'ngeniusstandard.seamless') {
			await saveJourny(orderId, 'User Redirected to Failed URL', req, order?.failure_reason);


			return {
				type: 'url_redirect',
				url: order.fail_url,
				order: { ...order, initial_status },
				stepStatus: StepStatus.PAYMENT_FAILED,
			};
		}
		await saveJourny(orderId, 'User Redirected to  Failed URL', req, order?.failure_reason);


		return {
			type: 'json_success',
			data: { url: order.fail_url },
			message: 'Payment failed.',
			order: { ...order, initial_status },
			stepStatus: StepStatus.PAYMENT_FAILED,
		};
	}

	if (acquirerType == 'ngenius.seamless' || acquirerType == 'ngeniusstandard.seamless') {
		await saveJourny(orderId, 'User Redirected to Failed URL', req, order?.failure_reason);

		return {
			type: 'url_redirect',
			url: order.fail_url,
			order: { ...order, initial_status },
			stepStatus: StepStatus.PAYMENT_FAILED,
		};
	}

	await saveJourny(orderId, 'User Redirected to  Failed URL', req, order?.failure_reason);
	console.log(":5");
	console.log("order", order);

	// Default case for other non-captured statuses
	return {
		type: 'redirect',
		url: order.fail_url,
		order: { ...order, initial_status },
		stepStatus: StepStatus.PAYMENT_FAILED,
	};
}

async function refundOrder(reqBody, reqId) {
	//NOSONAR
	let order = await Order.findOne({
		trans_id: reqBody.transaction_id,
		'merchant.id': reqBody.merchant.id,
	}).lean();

	if (!order) {
		return {
			success: false,
			statusCode: HttpStatus.UNAUTHORIZED,
			message: 'Transaction does not belong to the merchant or does not exist',
			stepStatus: StepStatus.ORDER_NOT_FOUND,
		};
	}

	let initial_status = order.status;

	const totalRefunded = order.refunded_amount || 0;
	const refundAmount = Number(reqBody.amount || 0);

	// Add decimal check here
	if (reqBody.amount && (reqBody.amount % 1 !== 0 || reqBody.amount.toString().includes('.'))) {
		return {
			success: false,
			statusCode: HttpStatus.BAD_REQUEST,
			message: 'Refund amount must be a whole number, decimal values are not allowed',
			order: { ...order, initial_status },
			stepStatus: StepStatus.REFUND_AMOUNT_INVALID,
		};
	}

	if (!refundAmount || refundAmount <= 0) {
		return {
			success: false,
			statusCode: HttpStatus.BAD_REQUEST,
			message: 'Refund amount is required and must be greater than 0',
			order: { ...order, initial_status },
			stepStatus: StepStatus.REFUND_AMOUNT_REQUIRED,
		};
	}

	if (refundAmount + totalRefunded > order.amount) {
		return {
			success: false,
			statusCode: HttpStatus.UNPROCESSABLE_ENTITY,
			message: 'Refund amount exceeds original order amount',
			order: { ...order, initial_status },
			stepStatus: StepStatus.REFUND_AMOUNT_EXCEEDS,
		};
	}

	let refundStatus = 'PARTIAL_REFUNDED';
	let refundMessage = 'Transaction has been partially refunded';
	if (refundAmount + totalRefunded === order.amount) {
		refundStatus = 'REFUNDED';
		refundMessage = 'Transaction has been fully refunded';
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
		};
	}
	const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);

	const refundResponse = await client.refund(reqId, order, order.acquirer_info, refundAmount);

	if (!refundResponse?.success) {
		await saveJourny(order._id, 'Refund Failed', req, order?.failure_reason);


		return {
			success: false,
			statusCode: refundResponse?.error_code || HttpStatus.BAD_GATEWAY,
			message: refundResponse?.message || 'Refund failed at acquirer',
			order: { ...order, initial_status },
			stepStatus: StepStatus.REFUND_FAILED,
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
			shouldIncrementAmount = false; //NOSONAR
			break;

		default:
			// Unknown status - log warning and treat as pending for safety
			console.warn(`Unknown refund status code from acquirer: ${refundResponse.status_code} for order ${order._id}`);
			updatePayload = { status: 'REFUND_PENDING' };
			refundRecordStatus = 'REFUND_PENDING';
			shouldIncrementAmount = false;
			break;
	}

	// Update order
	order = await Order.findByIdAndUpdate(order._id, updatePayload, { new: true, lean: true });

	// Calculate remaining amount based on whether we incremented
	const currentRefundedAmount = shouldIncrementAmount ? totalRefunded + refundAmount : totalRefunded;

	const remainingAmount = order.amount - currentRefundedAmount;

	// Create refund record
	const savedRefund = await new RefundModel({
		trans_id: order.trans_id,
		amount: refundAmount,
		acq_refund_id: refundResponse.refundid || refundResponse.payment_ref || '',
		reason: reqBody.reason,
		total_amount: order.amount,
		remaining_amnt: remainingAmount,
		status: refundRecordStatus,
		currency: order.curr_code,
		acquirer_status_code: refundResponse.status_code, // Store original acquirer status
	}).save();

	// Determine response message and success status
	let responseMessage = refundMessage;
	let isSuccess = true;

	if (['REFUND_FAILED', 'DECLINED', 'FAILED', 'ERROR'].includes(refundResponse.status_code)) {
		responseMessage = refundResponse.message || 'Refund failed at acquirer';
		isSuccess = false;
	} else if (['REFUND_PENDING', 'PARTIAL_REFUND_PENDING'].includes(refundResponse.status_code)) {
		responseMessage = 'Refund Pending';
	}

	const formattedDate = formatTimestamp(savedRefund.createdAt);
	await saveJourny(order._id, 'Refund Success', req, order?.failure_reason);

	return {
		success: isSuccess,
		statusCode: isSuccess ? HttpStatus.OK : HttpStatus.BAD_GATEWAY,
		message: responseMessage,
		data: {
			id: savedRefund._id,
			status: isSuccess,
			status_code: refundRecordStatus,
			acquirer_status_code: refundResponse.status_code, // Include original acquirer status
			txn_detail: {
				txn_id: order.trans_id,
				refund_id: savedRefund.acq_refund_id,
				txn_amount: order.amount,
				tax_amount: null,
				surcharge_amount: null,
				status: refundRecordStatus,
				order_id: order._id,
				net_amount: order.amount,
				remaining_amnt: remainingAmount,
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
}

async function refundOrderv1(reqBody, reqId) {
	//NOSONAR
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

		if (!['CAPTURED', 'REFUND_FAILED', 'REFUND_PENDING', 'REFUNDED'].includes(order.status)) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Transaction already processed',
				stepStatus: StepStatus.REFUND_FAILED,
			};
		}

		const acquirer_statuses = await Acquirer.findById(order.acquirer_id).lean();
		if (!acquirer_statuses?.status_mapping) {
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Refund Status Mapping Failed1',
				stepStatus: StepStatus.STATUS_MAPPING_FAILED,
			};
		}

		let refundAmount;
		let refundflag;
		let remainingAmount;

		if (Number(reqBody.amount) > order.amount) {
			return {
				success: false,
				statusCode: HttpStatus.UNPROCESSABLE_ENTITY,
				message: 'Refund amount cannot more than actual amount',
				stepStatus: StepStatus.REFUND_AMOUNT_EXCEEDS,
			};
		}

		if (Number(reqBody.amount) <= 0) {
			return {
				success: false,
				statusCode: HttpStatus.UNPROCESSABLE_ENTITY,
				message: 'Refund amount must be greater than 0',
				stepStatus: StepStatus.REFUND_AMOUNT_NEGATIVE,
			};
		} else {
			const refund_detail = await RefundModel.aggregate([
				{ $match: { trans_id: reqBody.transaction_id } },
				{ $group: { _id: null, amount: { $sum: '$amount' } } },
			]);

			const totalRefunded = refund_detail.length > 0 ? Number(refund_detail[0].amount) : 0;

			if (order.amount === totalRefunded + Number(reqBody.amount)) {
				refundAmount = reqBody.amount;
				refundflag = 'REFUNDED'; //NOSONAR
			} else {
				refundAmount = reqBody.amount;
				refundflag = 'PARTIAL_REFUNDED'; //NOSONAR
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

		const acquirerResponse = await client.refund(reqId, order, order.acquirer_info, refundAmount);

		if (!acquirerResponse.success) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_GATEWAY,
				message: acquirerResponse.message || 'Failed to Refund',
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
			};
		}

		const dbstatus_codes = await StatusCode.findOne({ code: dbstatus[0].code }).lean();
		if (!dbstatus_codes) {
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Refund Status Mapping Failed3',
				stepStatus: StepStatus.STATUS_MAPPING_FAILED,
			};
		}
		// Validate status update using isValidStatusUpdate
		const newStatus = dbstatus_codes.abbreviation;

		if (isValidStatusUpdate(order.status, newStatus)) {
			// Update order only if status update is valid
			await Order.updateOne(
				{ _id: order._id },
				{
					status: dbstatus_codes.abbreviation,
					message: dbstatus_codes.message,
					supplier_message: acquirerResponse.message,
				}
			);
		} else {
			console.warn(
				`Invalid status update attempt for order ${order._id}: ${order.status} -> ${newStatus}. Status update blocked.`
			);
			// Don't update the order status if the transition is not valid
		}

		const savedRefund = await new RefundModel({
			trans_id: order.trans_id,
			amount: refundAmount,
			acq_refund_id: acquirerResponse.unique_request_id || acquirerResponse.refundid || '',
			reason: reqBody.reason,
			total_amount: order.amount,
			remaining_amnt: remainingAmount,
			status: dbstatus_codes.abbreviation,
			currency: order.curr_code,
		}).save();
		if (['CAPTURED', 'REFUND_PENDING', 'REFUND_FAILED', 'REFUNDED'].includes(dbstatus_codes.abbreviation)) {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				message: 'Payment refunded Successfully',
				data: {
					id: savedRefund._id,
					status: true,
					txn_detail: {
						txn_id: order.trans_id,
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
					refund_details: acquirerResponse.refund_details,
					payment_gateway_response: acquirerResponse.payment_gateway_response,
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
			};
		}
	} catch (err) {
		console.error('Error in Refund :', err);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: 'Error in refund',
			stepStatus: StepStatus.REFUND_FAILED,
		};
	}
}

async function getBalanceSession(merchantMID, reqId) {
	try {
		const merchantInfo = await Merchant.findOne({ mid: merchantMID }, { acquirers: 1 }).lean();

		if (!merchantInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Merchant not found',
				stepStatus: StepStatus.MERCHANT_NOT_FOUND,
			};
		}

		const active_acq = merchantInfo.acquirers.find((acq) => acq.status === true && acq.identifier === 'Wallet Curacao');

		if (!active_acq) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Active Wallet Curacao acquirer not found',
				stepStatus: StepStatus.ACQ_NOT_FOUND,
			};
		}

		const acquirerDetails = await Acquirer.findOne({ _id: active_acq.name }).lean();

		if (!acquirerDetails) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Acquirer details not found',
				stepStatus: StepStatus.ACQ_DETAILS_MISSING,
			};
		}

		const [acq, mode] = (acquirerDetails?.type ?? '').split('.');
		if (!acq || !mode) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Invalid acquirer type format: ${acquirerDetails.type}`,
				stepStatus: StepStatus.ACQ_TYPE_INVALID,
			};
		}

		const formattedMode = mode.toUpperCase();
		if (!['SEAMLESS', 'NONSEAMLESS'].includes(formattedMode)) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Invalid mode for acquirer: ${formattedMode}`,
				stepStatus: StepStatus.ACQ_MODE_INVALID,
			};
		}

		const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);

		let reqBody = {
			mid: merchantMID,
			agg_id: active_acq.agg_id,
		};

		const balance_response = await client.balanceSession(reqId, reqBody, active_acq.credential);

		if (balance_response.status) {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				data: { balance_detail: balance_response.data },
				stepStatus: StepStatus.BALANCE_SESSION_SUCCESS,
			};
		} else {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: balance_response.message || 'Failed to fetch balance',
				data: balance_response,
				stepStatus: StepStatus.BALANCE_SESSION_FAILED,
			};
		}
	} catch (err) {
		console.error('Error in getBalanceSession:', err);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: 'Error in getBalanceSession',
			stepStatus: StepStatus.BALANCE_SESSION_FAILED,
		};
	}
}

async function charge(reqBody, reqId) {
	try {
		let order = await Order.findById(reqBody.token, {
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
			acquirer_transaction_id: 1,
			temp_order_id: 1,
			additional_info: 1,
		});

		let initial_status = order.status;

		if (!order || order.status !== 'AUTHORIZED') {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Order not found or order already processed',
				order: { ...order, initial_status },
				stepStatus: StepStatus.ORDER_NOT_FOUND,
			};
		}

		const merchantInfo = await Merchant.findOne(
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

		if (!merchantInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Merchant not found',
				order: { ...order, initial_status },
				stepStatus: StepStatus.MERCHANT_NOT_FOUND,
			};
		}

		order.amount = order.amount / 100;
		order.card_token = reqBody.token ? reqBody.token : '';

		const acquirers_details = await Acquirer.findOne({ _id: order.acquirer_id }, { type: 1 });

		const [acq, mode] = (acquirers_details?.type ?? '').split('.');
		if (!acq || !mode) {
			console.error(
				`Invalid acquirer type format for ${acquirers_details?.name}: ${acquirers_details?.type}. Skipping.`
			);
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Invalid acquirer configuration',
				order: { ...order, initial_status },
			};
		}

		const formattedMode = mode.toUpperCase();
		if (!['SEAMLESS', 'NONSEAMLESS'].includes(formattedMode)) {
			console.error(`Invalid mode for acquirer ${acquirers_details?.name}: ${formattedMode}. Skipping.`);
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Invalid acquirer mode',
				order: { ...order, initial_status },
				stepStatus: StepStatus.ACQ_MODE_INVALID,
			};
		}

		const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);
		const acquirerResponse = await client.charge(reqId, order, merchantInfo, reqBody);

		if (!acquirerResponse) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_GATEWAY,
				message: 'Unable to process the request. Please try again later',
				order: { ...order, initial_status },
				stepStatus: StepStatus.PROCESS_FAIL,
			};
		}

		const acquirer_statuses = await Acquirer.findOne({ _id: order.acquirer_id });

		if (!acquirer_statuses || !acquirer_statuses.status_mapping) {
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Status mapping configuration not found',
				order: { ...order, initial_status },
				stepStatus: StepStatus.STATUS_MAPPING_FAILED,
			};
		}

		const dbstatus = acquirer_statuses.status_mapping.filter((dt) => {
			return dt.aqcode === acquirerResponse.status_code; // Fixed: use acquirerResponse instead of Acquirer
		});

		if (dbstatus.length === 0) {
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Status mapping failed - no matching status code',
				order: { ...order, initial_status },
				stepStatus: StepStatus.STATUS_MAPPING_FAILED,
			};
		}

		const dbstatus_codes = await StatusCode.findOne({ code: dbstatus[0].code });

		if (!dbstatus_codes) {
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Status mapping failed - invalid status code',
				order: { ...order, initial_status },
				stepStatus: StepStatus.STATUS_MAPPING_FAILED,
			};
		}

		order = await Order.findByIdAndUpdate(
			order._id,
			{
				status: dbstatus_codes.abbreviation,
				message: dbstatus_codes.message,
				supplier_message: acquirerResponse.message,
			},
			{ new: true, lean: true }
		);

		if (dbstatus_codes.abbreviation === 'CAPTURED') {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				message: 'Payment Charged',
				order: { ...order, initial_status },
				stepStatus: StepStatus.PAYMENT_CHARGED,
			};
		} else {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Charge failed',
				order: { ...order, initial_status },
				stepStatus: StepStatus.CHARGE_FAILED,
			};
		}
	} catch (err) {
		console.error('Charge error:', err);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: 'Error processing charge request',
			order: null,
			stepStatus: StepStatus.CHARGE_ERROR,
		};
	}
}

async function authCapture(reqBody, reqId) {
	try {
		// 1. Resolve seamless order ID
		const order_seamless = await seamlessOrders.findById(reqBody.id, { order_id: 1 });
		if (order_seamless) {
			reqBody.id = order_seamless.order_id;
		}

		// 2. Load order
		let order = await Order.findById(reqBody.id, {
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
		}).lean();

		if (!order) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Order not found',

				url: null, // No fail_url available since order not found
				order: null,
				stepStatus: StepStatus.ORDER_NOT_FOUND,
			};
		}

		let initial_status = order.status;

		// 3. Validate status
		if (order.status !== 'INPROGRESS' && environment !== 'dev') {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Order not in valid state for auth capture',
				url: order.fail_url,
				order: { ...order, initial_status },
				stepStatus: StepStatus.ORDER_STATE_INVALID,
			};
		}

		// 4. Load merchant
		const merchant_info = await Merchant.findById(order.merchant.id, {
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
		});

		if (!merchant_info) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Merchant not found',
				url: order.fail_url,
				order: { ...order, initial_status },
				stepStatus: StepStatus.MERCHANT_NOT_FOUND,
			};
		}

		// 5. Prepare order for capture
		order.amount = order.amount / 100;
		order.card_token = reqBody.token || '';

		// 6. Resolve acquirer
		const acquirers_details = await Acquirer.findById(order.acquirer_id, { type: 1, name: 1 });
		const [acq, mode] = (acquirers_details?.type ?? '').split('.');
		if (!acq || !mode || !['SEAMLESS', 'NONSEAMLESS'].includes(mode.toUpperCase())) {
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Invalid acquirer configuration',
				url: order.fail_url,
				order: { ...order, initial_status },
				stepStatus: StepStatus.ACQ_TYPE_INVALID,
			};
		}

		// 7. Invoke capture
		const client = AcquirerFactory.getClient(acq.toUpperCase(), mode.toUpperCase());
		const acquirerResponse = await client.captureOrAuthorize(reqId, order, merchant_info, reqBody, order.acquirer_info);
		if (acquirerResponse?.render_data?.action_url) {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				message: 'Auth capture successful',
				data: {
					url: acquirerResponse.render_data.action_url,
				},
				order: { ...order, initial_status },
				stepStatus: StepStatus.AUTH_CAPTURE_CREATED,
			};
		} else {
			const errorMessage = acquirerResponse?.message || 'Auth capture failed at acquirer';

			return {
				success: false,
				statusCode: HttpStatus.BAD_GATEWAY,
				message: errorMessage,
				data: {
					url: order.fail_url,
				},
				order: { ...order, initial_status },
				stepStatus: StepStatus.AUTH_CAPTURE_FAILED,
			};
		}
	} catch (error) {
		console.error('Critical error in authCapture:', error);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: 'Critical error during auth capture',
			data: {
				url: null,
			},
			order: null,
			stepStatus: StepStatus.AUTH_CAPTURE_FAILED,
		};
	}
}

// Acquirer webhook() implementations came from several generations of this
// codebase and disagree on both their parameter list and their return shape.
// Rather than rewrite 190+ clients, the dispatcher adapts to them:
//
//   Arity — every client is either `(webhookData, credential)`-shaped (older
//   clients, some with a defaulted credential) or `(reqId, webhookData,
//   credential)`-shaped. Only the >= 3 boundary is checked, because passing an
//   extra trailing argument to a 1-parameter client is harmless, while getting
//   the boundary wrong lands the payload in the wrong parameter. Function.length
//   stops counting at the first defaulted parameter, so it can only be trusted
//   for that boundary test, not for an exact count.
//
//   Envelope — older clients read fields straight off the argument
//   (`webhookData.orderid`), newer ones destructure `{ headers, rawBody, body,
//   credential }`. buildWebhookEnvelope satisfies both by spreading the payload
//   at the top level *and* exposing it as `.body`.
//
//   Return shape — older clients return a top-level `transaction_id`; newer ones
//   return `{ success, data: { payment_ref } }`. resolveWebhookTransactionId
//   accepts either.
const WEBHOOK_REQID_ARITY = 3;

/**
 * Builds the argument handed to a client's webhook(). Spreads the acquirer
 * payload at the top level for flat readers while also exposing it as `body`,
 * alongside the request context needed for signature verification.
 * @param {object} payload - the acquirer's parsed payload (req.body)
 * @param {object} context - { headers, rawBody, query } from the request
 * @param {object} credential - the merchant's acquirer credential, if resolved
 * @returns {object} envelope accepted by both old and new client shapes
 */
function buildWebhookEnvelope(payload, context = {}, credential = undefined) {
	const base = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
	return {
		...base,
		body: payload,
		headers: context.headers || {},
		rawBody: context.rawBody || '',
		query: context.query || {},
		...(credential ? { credential } : {}),
	};
}

/**
 * Normalises the differing webhook return shapes to the merchant order
 * reference the downstream update needs.
 * @param {object} webhookResp - whatever the client returned
 * @param {string} parsedTransId - trans_id extracted by parseWebhookData
 * @returns {string} resolved transaction id, or '' when none could be found
 */
function resolveWebhookTransactionId(webhookResp, parsedTransId) {
	return webhookResp?.transaction_id || webhookResp?.data?.payment_ref || parsedTransId || '';
}

/**
 * Looks up the merchant's credential for this acquirer so the client can verify
 * the webhook signature. Best-effort: an unresolved credential must not stop a
 * webhook from being processed, since not every acquirer signs its callbacks.
 * @param {string} transId - merchant order reference from the payload
 * @returns {Promise<object|undefined>} the acquirer credential, if found
 */
async function resolveWebhookCredential(transId) {
	if (!transId) {
		return undefined;
	}
	try {
		const order = await Order.findOne(
			{ $or: [{ trans_id: transId }, { temp_order_id: transId }, { acquirer_transaction_id: transId }] },
			{ acquirer_info: 1 }
		).lean();
		return order?.acquirer_info || undefined;
	} catch (err) {
		console.error('resolveWebhookCredential failed:', err.message);
		return undefined;
	}
}

async function handleAcquirerWebHook(type, webhookdata, reqId, requestContext = {}) {
	//NOSONAR
	let acquirer_name = WebhookTypes[type];

	try {
		if (acquirer_name) {
			const [acquirer, mode] = acquirer_name.split('_');
			// Encrypted webhooks (e.g. HyperPay) carry { encryptedBody: "..." } — trans_id is
			// only visible after the acquirer client decrypts the payload, so skip pre-validation.
			// CCAvenue is the same shape under a different field name: it posts its
			// AES-encrypted payload as `encResp`, with the order reference only inside it.
			const isEncryptedWebhook = !!(
				webhookdata?.encryptedBody ||
				webhookdata?.encrypted_body ||
				webhookdata?.encResp ||
				webhookdata?.enc_response
			);
			// Parse webhook data using the utility function
			const parsedWebhookData = parseAndValidateWebhookData(
				acquirer_name,
				webhookdata,
				['trans_id'] // Required fields - you can customize this
			);

			if (!parsedWebhookData.isValid && !isEncryptedWebhook) {
				return {
					success: false,
					statusCode: HttpStatus.BAD_REQUEST,
					message: parsedWebhookData.error,
					data: {
						acqName: acquirer_name,
						...parsedWebhookData.data,
					},
				};
			}

			if (!acquirer || !mode) {
				return {
					success: false,
					statusCode: HttpStatus.BAD_REQUEST,
					message: 'Invalid webhook type format',
					data: {
						acqName: acquirer_name,
						...parsedWebhookData.data,
					},
				};
			}

			await extraLogger(
				reqId,
				{
					trans_id: parsedWebhookData?.data?.trans_id,
					transRefId: parsedWebhookData?.data?.transRefId,
					amount: parsedWebhookData?.data?.amount,
					curr_code: parsedWebhookData?.data?.curr_code,
				},
				{ acquirer_name, parsedWebhookData },
				`Acquirer ${acquirer} Webhook data sanitization result`
			);

			const client = AcquirerFactory.getClient(acquirer, mode);

			// For HyperPay: collect WEBHOOK_DEC_KEY from all merchants that have a
			// HyperPay acquirer configured.  For encrypted webhooks the trans_id is
			// not visible before decryption, so we cannot do a single-merchant lookup.
			// Instead we build a list of all candidate keys and let the acquirer client
			// try each one — the first successful decryption wins.
			if (acquirer.toUpperCase() === 'HYPERPAY') {
				await extraLogger(reqId, { parsedWebhookData }, {}, 'HyperPay webhook - pre-decryption data');

				if (isEncryptedWebhook) {
					// Determine which acquirer type to search based on the webhook route
					const acqTypeFilter = `hyperpay.${mode.toLowerCase()}`; // e.g. 'hyperpay.seamless'

					// Single DB query — project only the acquirer credential fields we need
					const hyperpayMerchants = await Merchant.find(
						{ 'acquirers.type': acqTypeFilter },
						{
							'acquirers.type': 1,
							'acquirers.credential.WEBHOOK_DEC_KEY': 1,
							'acquirers.credential.WEBHOOK_SECRET': 1,
						}
					).lean();

					// Collect unique keys — only from acquirer.credential.WEBHOOK_DEC_KEY
					const keyMap = new Map(); // key -> secret (Map preserves insertion order)

					for (const m of hyperpayMerchants) {
						for (const acq of m.acquirers || []) {
							if (acq.type === acqTypeFilter && acq.credential?.WEBHOOK_DEC_KEY) {
								keyMap.set(acq.credential.WEBHOOK_DEC_KEY, acq.credential.WEBHOOK_SECRET || '');
							}
						}
					}

					const allDecryptKeys = Array.from(keyMap.entries()).map(([key, secret]) => ({ key, secret }));

					await extraLogger(
						reqId,
						{},
						{ acqTypeFilter, merchantCount: hyperpayMerchants.length, keyCount: allDecryptKeys.length },
						'HyperPay webhook - multi-merchant decrypt keys collected'
					);

					if (allDecryptKeys.length > 0) {
						webhookdata = { ...webhookdata, WEBHOOK_DEC_KEYS: allDecryptKeys };
					}
				}
			}

			// CCAvenue: same problem as HyperPay above. Its notification is the AES blob
			// in `encResp`, so when no plaintext reference is posted there is no trans_id
			// to look a merchant credential up by — and without the working key the
			// payload cannot be decrypted at all. Collect the candidate working keys of
			// every merchant configured for this CCAvenue mode and let the client try
			// each; only the right key yields a readable payload, so a forged body still
			// cannot pass.
			let ccavenueWorkingKeys = [];
			if (acquirer.toUpperCase() === 'CCAVENUE' && isEncryptedWebhook && !parsedWebhookData?.data?.trans_id) {
				const acqTypeFilter = `ccavenue.${mode.toLowerCase()}`;
				const ccavenueMerchants = await Merchant.find(
					{ 'acquirers.type': acqTypeFilter },
					{ 'acquirers.type': 1, 'acquirers.credential.WORKING_KEY': 1 }
				).lean();

				const workingKeys = new Set();
				for (const m of ccavenueMerchants) {
					for (const acq of m.acquirers || []) {
						if (acq.type === acqTypeFilter && acq.credential?.WORKING_KEY) {
							workingKeys.add(acq.credential.WORKING_KEY);
						}
					}
				}
				ccavenueWorkingKeys = Array.from(workingKeys);
			}

			const resolvedCredential = await resolveWebhookCredential(parsedWebhookData?.data?.trans_id);
			// Candidate keys ride on `credential`, never on `webhookdata`: webhookdata is
			// passed on to webhookCallAndUpdate and journalled, so every merchant's
			// primary CCAvenue secret would be persisted with the payload.
			const credential = ccavenueWorkingKeys.length
				? { ...(resolvedCredential || {}), WORKING_KEYS: ccavenueWorkingKeys }
				: resolvedCredential;
			const envelope = buildWebhookEnvelope(webhookdata, requestContext, credential);
			const webhook_resp =
				client.webhook.length >= WEBHOOK_REQID_ARITY
					? await client.webhook(reqId, envelope, credential)
					: await client.webhook(envelope, credential);
			await extraLogger(
				reqId,
				{
					trans_id: parsedWebhookData?.data?.trans_id || webhook_resp?.transaction_id,
					transRefId: parsedWebhookData?.data?.transRefId || webhook_resp?.transRefId,
					amount: parsedWebhookData?.data?.amount || webhook_resp?.amount,
					curr_code: parsedWebhookData?.data?.curr_code || webhook_resp?.currency,
				},
				webhook_resp,
				`Acquirer ${acquirer} Webhook Response`
			);

			// Some acquirers (e.g. HyperPay activation probe) legitimately send webhooks
			// that carry no payment transaction — acknowledge them with 200.
			if (webhook_resp?.isTestWebhook) {
				return {
					success: true,
					statusCode: HttpStatus.OK,
					message: webhook_resp.message || 'Webhook activation acknowledged',
					data: webhook_resp,
				};
			}

			const transactionId = resolveWebhookTransactionId(webhook_resp, parsedWebhookData?.data?.trans_id);
			if (!transactionId) {
				return {
					success: false,
					statusCode: HttpStatus.BAD_REQUEST,
					message: 'Invalid webhook response from: ' + acquirer_name,
					data: webhook_resp,
				};
			}

			const resultFromWebhookCallAndUpdate = await webhookCallAndUpdate(reqId, transactionId, webhookdata);

			return {
				success: true,
				statusCode: HttpStatus.OK,
				message: 'Webhook processed successfully',
				data: webhook_resp,
			};
		} else {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Webhook type not found in webhook response',
				data: {
					acqName: acquirer_name,
					message: 'Webhook type not found in webhook response',
				},
			};
		}
	} catch (error) {
		console.error('Error in handleAcquirerWebHook:', error);

		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: 'Error processing webhook',
			data: {
				acqName: acquirer_name,
				message: 'Error processing webhook',
			},
		};
	}
}

async function webhookCallAndUpdate(reqId, orderId, webhookData) {
	// Get order details — match by trans_id first, fall back to acquirer_transaction_id
	const order = await Order.findOne(
		{ $or: [{ trans_id: orderId }, { acquirer_transaction_id: orderId }] },
		{
			_id: 1,
			merchant: 1,
			trans_id: 1,
			status: 1,
			acquirer_id: 1,
			acquirer_type: 1,
			amount: 1,
			acquirer_info: 1,
			curr_code: 1,
			merchant_order_token: 1,
		}
	).lean();

	if (!order) {
		throw new Error(`Order not found for transaction ID: ${orderId}`);
	}

	// Get merchant credentials
	const merchantCredentials = await getMerchantData(orderId);
	if (!merchantCredentials) {
		throw new Error(`Merchant credentials not found for order: ${orderId}`);
	}

	// Prepare status check request
	const statusCheckUrl = `${process.env.APP_URL}/api/intent/check/status?flag=false&reqId=${reqId}`; //config.app url
	const requestBody = {
		identifier: orderId,
		verifySupplier: true,
	};
	try {
		// Make status check request using axios instead of request
		const statusResponse = await axios.post(statusCheckUrl, requestBody, {
			headers: {
				'Content-Type': 'application/json',
				mid: merchantCredentials.mid,
				password: merchantCredentials.password,
			},
		});

		// Log webhook response
		await saveJourny(order._id, 'PayFlow Webhook Response', {
			body: webhookData,
			statusCheckResponse: statusResponse.data,
		});

		// Update order status
		const orderData = statusResponse.data;
		if (orderData.status && orderData.status !== order.status) {
			await Order.updateOne(
				{ trans_id: order.trans_id },
				{
					// status: orderData.status,
					last_updated: new Date(),
				}
			);

			// Create order journey entry
			await new orderJourney({
				orderid: order?._id,
				title: 'Status Updated via Webhook',
				useragent: '',
				ipaddress: '',
				timestamp: new Date(),
			}).save();
		}

		// Process merchant webhook if status is not PENDING
		if (orderData.status !== 'PENDING') {
			const webhookResult = await processMerchantWebhook(reqId, order, orderData);

			return {
				success: true,
				message: 'Webhook processed successfully',
				data: {
					orderId,
					status: orderData.status,
					webhookSent: webhookResult.success,
					order,
				},
			};
		}

		return {
			success: true,
			message: 'Webhook processed successfully (no merchant notification for PENDING status)',
			data: {
				orderId,
				status: orderData.status,
				webhookSent: false,
				order,
			},
		};
	} catch (error) {
		// Handle different types of errors from status check API
		if (error.isAxiosError) {
			// This is an axios error (from status check API)
			console.error(`Error in status check API for order ${orderId}:`, {
				message: error.message,
				code: error.code,
				status: error.response?.status,
				statusText: error.response?.statusText,
				url: error.config?.url,
			});

			return {
				success: false,
				message: `Status check API error: ${error.message}`,
				error: 'STATUS_CHECK_API_ERROR',
				details: {
					statusCode: error.response?.status,
					statusText: error.response?.statusText,
					errorCode: error.code,
					url: error.config?.url,
					responseData: error.response?.data,
				},
				order,
			};
		} else {
			// This is a general error (order not found, merchant credentials, etc.)
			console.error(`Error in webhookCallAndUpdate for order ${orderId}:`, error);

			return {
				success: false,
				message: `Webhook processing error: ${error.message}`,
				error: 'WEBHOOK_PROCESSING_ERROR',
				details: {
					errorMessage: error.message,
					errorStack: error.stack,
				},
				order,
			};
		}
	}
}

/**
 * Process merchant webhook notification
 * Supports two webhook storage formats:
 *   - Old format: webhook is a plain object  { method, url }
 *   - New format: webhook is an array        [{ method, url, headers (JSON string), tid, api_key }, ...]
 *                 Each entry carries its own inline headers parsed from the JSON string.
 * Headers are strictly per entry: the merchant-level `webhook_header` is never
 * applied as a default, so an entry without headers sends Content-Type only (VP-3671).
 *
 * All configured endpoints are fired in parallel via Promise.allSettled so that
 * one failing delivery never blocks the rest.
 *
 * @param {string} reqId           - Request / trace identifier
 * @param {object} order           - Order object
 * @param {object} webhookResponse - Response data to send to merchant
 * @returns {object}               - { success, results[] } or { success, message }
 */
async function processMerchantWebhook(reqId, order, webhookResponse) {
	try {
		const merchantData = await Merchant.findById(order.merchant.id, { webhook: 1, name: 1 }).lean();

		await extraLogger(
			reqId,
			order,
			{ webhookConfig: merchantData?.webhook },
			extraLoggerTypes.MERCHANT_WEBHOOK_FETCH_CONFIG
		);

		// Clean up response data – never send raw gateway response to merchant
		const cleanWebhookResponse = { ...webhookResponse };
		delete cleanWebhookResponse.raw_response;

		await extraLogger(reqId, order, cleanWebhookResponse, extraLoggerTypes.MERCHANT_WEBHOOK_OUTGOING_PAYLOAD);

		// ── Normalise webhook config to a unified array ──────────────────────────
		// Old format : webhook = { method, url }
		// New format : webhook = [{ method, url, headers (JSON string), tid, api_key }]
		let webhookConfigs = [];

		if (Array.isArray(merchantData?.webhook) && merchantData.webhook.length > 0) {
			// New format – array already
			webhookConfigs = merchantData.webhook;
		} else if (merchantData?.webhook?.url) {
			// Old format – promote single object to array
			webhookConfigs = [merchantData.webhook];
		}

		if (webhookConfigs.length === 0) {
			await extraLogger(reqId, order, {}, extraLoggerTypes.MERCHANT_WEBHOOK_NOT_CONFIGURED);
			return { success: true, message: 'No webhook configured' };
		}

		// ── Build one async task per webhook config ───────────────────────────────
		const webhookTasks = webhookConfigs.map((config) => async () => {
			const targetUrl = config.url;
			const method = (config.method || 'POST').toUpperCase();

			// Base headers always present
			let headers = { 'Content-Type': 'application/json' };

			// Only this entry's own headers — no merchant-level default (VP-3671)
			if (config.headers) {
				try {
					const parsedHeaders = typeof config.headers === 'string' ? JSON.parse(config.headers) : config.headers;
					headers = { ...headers, ...parsedHeaders };
				} catch (_) {
					// Malformed header JSON – log and continue with base headers
					await extraLogger(
						reqId,
						order,
						{ url: targetUrl, rawHeaders: config.headers },
						extraLoggerTypes.MERCHANT_WEBHOOK_HEADER_PARSE_ERROR,
						logType.error
					);
				}
			}

			// Log outgoing request
			await saveJourny(order._id, 'Merchant Webhook Request', {
				url: targetUrl,
				body: cleanWebhookResponse,
			});

			// Send webhook – use axios.request so any HTTP method is supported
			const webhookResult = await axios.request({
				method,
				url: targetUrl,
				data: cleanWebhookResponse,
				timeout: 10000,
				headers,
				metadata: {
					reqId,
					order,
					name: merchantData.name || 'UNKNOWN',
					type: '',
					steps: Steps.merchantWebhook,
				},
			});

			await extraLogger(
				reqId,
				order,
				{ url: targetUrl, method, httpStatus: webhookResult.status },
				extraLoggerTypes.MERCHANT_WEBHOOK_DELIVERED
			);

			// Persist successful delivery
			await new Webhook({
				order_id: order.trans_id,
				data: cleanWebhookResponse,
				prev_status: { status: order.status },
				webhook_resp: webhookResult.data,
				webhook_id: config.tid || null,
				status: true,
			}).save();

			return { success: true, url: targetUrl, data: webhookResult.data };
		});

		// ── Fire all in parallel; allSettled ensures every endpoint is attempted ─
		const settled = await Promise.allSettled(webhookTasks.map((task) => task()));

		await extraLogger(
			reqId,
			order,
			{
				total: settled.length,
				fulfilled: settled.filter((s) => s.status === 'fulfilled').length,
				rejected: settled.filter((s) => s.status === 'rejected').length,
			},
			extraLoggerTypes.MERCHANT_WEBHOOK_PARALLEL_SUMMARY
		);

		// ── Persist failed deliveries and build outcome summary ───────────────────
		const outcomes = await Promise.all(
			settled.map(async (result, i) => {
				if (result.status === 'rejected') {
					const config = webhookConfigs[i];

					await extraLogger(
						reqId,
						order,
						{ url: config.url, error: result.reason?.message },
						extraLoggerTypes.MERCHANT_WEBHOOK_DELIVERY_FAILED,
						logType.error
					);

					try {
						await new Webhook({
							order_id: order.trans_id,
							data: cleanWebhookResponse,
							prev_status: { status: order.status },
							webhook_resp: result.reason?.message,
							webhook_id: config.tid || null,
							status: false,
						}).save();
					} catch (saveError) {
						await extraLogger(
							reqId,
							order,
							{ url: config.url, error: saveError.message },
							extraLoggerTypes.MERCHANT_WEBHOOK_DB_SAVE_FAILED,
							logType.error
						);
					}

					return { success: false, url: config.url, error: result.reason?.message };
				}
				return result.value;
			})
		);

		await extraLogger(reqId, order, { outcomes }, extraLoggerTypes.MERCHANT_WEBHOOK_OUTCOMES);

		const allSucceeded = outcomes.every((o) => o.success);
		return { success: allSucceeded, results: outcomes };
	} catch (error) {
		await extraLogger(
			reqId,
			order,
			{ error: error.message, stack: error.stack },
			extraLoggerTypes.MERCHANT_WEBHOOK_ERROR,
			logType.error
		);

		// Best-effort save of the top-level failure
		try {
			await new Webhook({
				order_id: order.trans_id,
				data: webhookResponse,
				prev_status: { status: order.status },
				webhook_resp: error.message,
				webhook_id: null,
				status: false,
			}).save();
		} catch (saveError) {
			await extraLogger(
				reqId,
				order,
				{ error: saveError.message },
				extraLoggerTypes.MERCHANT_WEBHOOK_TOP_LEVEL_DB_SAVE_FAILED,
				logType.error
			);
		}

		return { success: false, error: error.message };
	}
}
const processPaymentResponse3DS = async (reqId, orderId, query, body) => {
	// inline utility functions
	const is3DSAuth = (status) => status?.type === 'ACS3DSAuth';

	try {
		const order = await Order.findById(orderId);
		if (!order) {
			return {
				success: false,
				type: 'render',
				view: 'core/errorpage',
				data: {},
				message: 'Order not found',
				statusCode: HttpStatus.NOT_FOUND,
				stepStatus: StepStatus.ORDER_NOT_FOUND,
				order: null,
			};
		}

		// Check if sendCallback query parameter is true and update order
		if (body?.threeDSMethodData) {
			await Order.updateOne({ _id: orderId }, { callBackReceived: true });

			return {
				success: true,
				type: 'json',
			};
		}

		if (query?.checkCallback) {
			let callbackStatus = await Order.findById(orderId, { callBackReceived: 1 }).lean();
			if (!callbackStatus?.callBackReceived) {
				return {
					success: false,
					type: 'json',
					message: 'Callback status check failed',
					data: {
						status: false,
					},
				};
			}
			return {
				success: true,
				type: 'json',
				message: 'Callback status retrieved',
				data: {
					status: true,
				},
			};
		}

		if (query.timeout === 'true') {
			return {
				success: true,
				type: 'json',
				data: { url: order.pg_cancel_url },
				message: 'Payment timeout',
				statusCode: HttpStatus.OK,
				stepStatus: StepStatus.COMPLETED,
				order,
			};
		}

		if (isPII) {
			order.customer_email = decrypt(order.customer_email);
			order.customer_mobile = decrypt(order.customer_mobile);
		}
		const acquirerData = await Acquirer.findById(order.acquirer_id, {
			type: 1,
			name: 1,
			code: 1,
			status_mapping: 1,
		}).lean();
		const [acq, mode] = acquirerData?.type?.split('.') ?? [];

		if (!acq || !mode) {
			console.error(`Invalid acquirer type format for ${acquirerData?.name}: ${acquirerData?.type}`);
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: `Invalid acquirer type format for ${acquirerData?.name}: ${acquirerData?.type}`,
				order,
				stepStatus: StepStatus.ACQ_TYPE_INVALID,
			};
		}

		const formattedMode = mode.toUpperCase();
		if (!['SEAMLESS', 'NONSEAMLESS'].includes(formattedMode)) {
			console.error(`Invalid mode for acquirer ${acquirerData?.name}: ${formattedMode}`);
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: `Invalid mode for acquirer ${acquirerData?.name}: ${formattedMode}`,
				order,
				stepStatus: StepStatus.ACQ_MODE_INVALID,
			};
		}

		const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);
		const threeDsResponse = await client.callThreeDSRedirect(reqId, order, body);

		if (is3DSAuth(threeDsResponse)) {
			return {
				success: true,
				type: 'render',
				view: 'ngenius_3ds_acs_url',
				data: { html: threeDsResponse.html },
				message: '3DS authentication required',
				statusCode: HttpStatus.OK,
				stepStatus: StepStatus.IN_PROGRESS,
				order,
			};
		}
		if (await getMappedStatus(orderId, threeDsResponse.status, acquirerData.status_mapping)) {
			return {
				success: true,
				type: 'redirect',
				url: order.success_url,
				message: 'Payment successful',
				statusCode: HttpStatus.OK,
				stepStatus: StepStatus.COMPLETED,
				order,
			};
		}
		return {
			success: false,
			type: 'redirect',
			url: order.fail_url,
			message: 'Payment failed',
			statusCode: HttpStatus.PAYMENT_REQUIRED,
			stepStatus: StepStatus.FAILED,
			order,
		};
	} catch (error) {
		console.error('Error in processPaymentResponse3DS:', error);
		return {
			success: false,
			type: 'render',
			view: 'core/errorpage',
			data: { error: error.message },
			message: 'Internal server error while processing 3DS response',
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			stepStatus: StepStatus.FAILED,
			order: null,
		};
	}
};

async function payPageLoaderPixleService(orderId, userAgent, ipAddress) {
	try {
		const ua = userAgent;
		await new orderJourney({
			orderid: orderId,
			title: 'Proceed to Acquirer',
			useragent: ua,
			ipaddress: ipAddress,
		}).save();
	} catch (saveError) {
		console.error('Error saving order journey:', saveError);
	}
}

const processPaymentRetry = async (orderId) => {
	try {
		const order = await Order.findById(orderId, {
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
			payment_service: 1,
			success_url: 1,
			fail_url: 1,
			pg_cancel_url: 1,
			parent_token: 1,
			mask_email: 1,
			mask_mobile: 1,
		});

		if (!order) {
			return {
				success: false,
				type: 'render',
				view: 'core/order_not_found',
				data: {},
				message: 'Order not found',
				statusCode: HttpStatus.NOT_FOUND,
				stepStatus: 'ORDER_NOT_FOUND',
			};
		}

		// Decrypt customer details if needed
		if (order.mask_email && isPII) {
			order.customer_email = decrypt(order.customer_email);
		}
		if (order.mask_mobile && isPII) {
			order.customer_mobile = decrypt(order.customer_mobile);
		}

		// Only allow retry if status is CREATED (unless in dev)
		if (order.status !== 'CREATED' && environment !== 'dev') {
			return {
				success: false,
				type: 'render',
				view: 'core/session_expiry',
				data: {},
				message: 'Session expired',
				statusCode: 440,
				order,
				stepStatus: 'SESSION_EXPIRED',
			};
		}

		return {
			success: true,
			type: 'render',
			view: 'core/retry_form',
			data: {
				continue_url: appUrl + '/core/payment/response/' + order._id,
				token: order._id,
			},
			message: 'Retry form loaded successfully',
			statusCode: HttpStatus.OK,
			order,
			stepStatus: 'RETRY_FORM_LOADED',
		};
	} catch (error) {
		return {
			success: false,
			type: 'render',
			view: 'core/order_not_found',
			data: {},
			message: 'Internal server error',
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			stepStatus: 'RETRY_ERROR',
		};
	}
};

const showACSauth = async (req) => {
	if (!req.session.acsHtml) {
		return {
			success: false,
			statusCode: 400,
			message: 'Invalid request - no ACS HTML in session',
		};
	}

	return {
		success: true,
		statusCode: 200,
		data: {
			view_name: 'core/process_nonseamless_form_themap',
			view_data: {
				theMAP_res: req.session.acsHtml,
			},
		},
		message: 'ACS authentication form rendered successfully',
	};
};

const getMerchantDetails = async (reqId) => {
	try {
		let merchant_data_array = [];

		for (const host of config.admin_hosts_list) {
			let host_data = await getMultipleHostData(host);
			let merchantTotalBalance = await host_total(host_data);
			host_data.total = merchantTotalBalance;
			if (host_data.site) {
				host_data.site = host_data.site.name;
			}
			merchant_data_array.push(host_data);
		}

		let acquirer_balance = await get_acquirer_balance();

		const render_data = {
			view_name: 'core/merchant_list',
			acquirer_balance: acquirer_balance.parse_response?.status ? acquirer_balance.parse_response.walletBalance : '',
			merchant_data_array,
			currency: config.currency.symbol,
		};

		return {
			success: true,
			render_data,
			message: 'Merchant details fetched successfully',
			statusCode: HttpStatus.OK,
		};
	} catch (error) {
		return {
			success: false,
			message: 'Failed to fetch merchant details',
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
		};
	}
};

async function seamlessPaymentProcessService(id, query) {
	try {
		if (!id) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: HttpStatusMessages[HttpStatus.BAD_REQUEST],
				data: { error: "'id' parameter is required" },
				order: null,
				stepStatus: StepStatus.ORDER_MISSING_INFO,
			};
		}

		let seamlessOrder = await seamlessOrders.findById(id);
		if (!seamlessOrder) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: HttpStatusMessages[HttpStatus.NOT_FOUND],
				data: { error: 'Seamless order not found' },
				order: null,
				stepStatus: StepStatus.ORDER_NOT_FOUND,
			};
		}

		await Order.updateOne({ _id: seamlessOrder.order_id }, { status: 'INPROGRESS' });

		const mainOrder = await Order.findById(seamlessOrder.order_id).lean();

		// Step 5: Handle different order types for rendering
		const supportedTypes = ['POST_FORM', 'HOST_FORM_JUSPAY', 'HOST_FORM', 'process_nonseamless_form_themap'];
		if (supportedTypes.includes(seamlessOrder.type)) {
			// Prepare form fields for rendering
			const formFields = {
				...seamlessOrder.toObject(),
				lang: query.lang || 'en',
				order_id: seamlessOrder.order_id,
				action_url: seamlessOrder.action_url,
				method: seamlessOrder.method,
				form: seamlessOrder.form || {},
			};

			return {
				success: true,
				statusCode: HttpStatus.OK,
				message: HttpStatusMessages[HttpStatus.OK],
				data: {
					render_type: 'render',
					view_name: 'process_seamless_form',
					form_fields: formFields,
				},
				order: mainOrder,
				stepStatus: StepStatus.PROCESS_PAYMENT_SUCCESS,
			};
		}

		if (seamlessOrder.type === 'TAP_BENIFITS') {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				message: HttpStatusMessages[HttpStatus.OK],
				data: {
					render_type: 'redirect',
					view_name: 'TAP_BENIFITS',
					action_url: seamlessOrder.action_url,
				},
				order: mainOrder,
				stepStatus: StepStatus.PROCESS_PAYMENT_SUCCESS,
			};
		}

		if (seamlessOrder.type === 'process_nonseamless_form_worldline') {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				message: HttpStatusMessages[HttpStatus.OK],
				data: {
					render_type: 'render',
					view_name: 'process_nonseamless_form_worldline',
					credential: mainOrder.acquirer_info,
					form_fields: seamlessOrder.form || {},
					method: 'POST',
					APIpath: appUrl,
				},
				order: mainOrder,
				stepStatus: StepStatus.PROCESS_PAYMENT_SUCCESS,
			};
		}

		if (seamlessOrder.type === 'process_nonseamless_form_tap') {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				message: HttpStatusMessages[HttpStatus.OK],
				data: {
					render_type: 'render',
					view_name: 'process_nonseamless_form_tap',
					action_url: seamlessOrder.action_url,
					form_fields: seamlessOrder.form || {},
					method: 'POST',
				},
				order: mainOrder,
				stepStatus: StepStatus.PROCESS_PAYMENT_SUCCESS,
			};
		}

		if (seamlessOrder.type === 'REDIRECT') {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				message: HttpStatusMessages[HttpStatus.OK],
				data: {
					render_type: 'redirect',
					view_name: 'REDIRECT',
					action_url: seamlessOrder.action_url,
				},
				order: mainOrder,
				stepStatus: StepStatus.PROCESS_PAYMENT_SUCCESS,
			};
		}

		// Step 6: Handle unsupported order types
		return {
			success: false,
			statusCode: HttpStatus.BAD_REQUEST,
			message: HttpStatusMessages[HttpStatus.BAD_REQUEST],
			data: { error: `Unsupported order type: ${seamlessOrder.type}` },
			order: mainOrder,
			stepStatus: StepStatus.PROCESS_PAYMENT_FAIL,
		};
	} catch (error) {
		console.error('Error in seamlessPaymentProcessService:', error);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: HttpStatusMessages[HttpStatus.INTERNAL_SERVER_ERROR],
			data: { error: 'Internal server error while processing seamless payment' },
			order: null,
			stepStatus: StepStatus.PROCESS_PAYMENT_FAIL,
		};
	}
}

async function refundOrderv12(reqBody, reqId) {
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
				message: 'Refund not allowed in current order status',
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
				statusCode: HttpStatus.UNPROCESSABLE_ENTITY,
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
		}).save();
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
		console.log('Error in Refund :', err);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: 'An error occurred while refunding',
			stepStatus: StepStatus.REFUND_FAILED,
		};
	}
}

async function refundOrderv11(reqBody, reqId) {
	//NOSONAR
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
		if (!['CAPTURED', 'PARTIAL_REFUNDED', 'REFUND_PENDING', 'REFUNDED'].includes(order.status)) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Refund Failed',
				stepStatus: StepStatus.REFUND_FAILED,
			};
		}
		const acquirer_statuses = await Acquirer.findById(order.acquirer_id).lean();
		if (!acquirer_statuses?.status_mapping) {
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Refund Status Mapping Failed1',
				stepStatus: StepStatus.STATUS_MAPPING_FAILED,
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
		const acquirerResponse = await client.refund(reqId, order, order.acquirer_info, refundAmount);
		if (!acquirerResponse.success) {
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
			};
		}
		const dbstatus_codes = await StatusCode.findOne({ code: dbstatus[0].code }).lean();
		if (!dbstatus_codes) {
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Refund Status Mapping Failed3',
				stepStatus: StepStatus.STATUS_MAPPING_FAILED,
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
		}).save();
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
			};
		} else {
			return {
				success: false,
				statusCode: HttpStatus.BAD_GATEWAY,
				message: 'Transaction Fail',
				stepStatus: StepStatus.REFUND_FAILED,
			};
		}
	} catch (err) {
		console.error('Error in Refund :', err);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: 'Error in refund',
			stepStatus: StepStatus.REFUND_FAILED,
		};
	}
}

async function processHostedPageService(req) {
	//NOSONAR
	try {
		const { encrypted_data } = req.body;
		let originalText;
		try {
			originalText = decryptJSON(encrypted_data);
		} catch (e) {
			throw ApiError.badRequest('Invalid Request');
		}

		const order_detalis = await Order.findById(originalText.orderid, {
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
			recurring: 1,
			ipaddress: 1,
			fail_url: 1,
			success_url: 1,
		});
		if (!order_detalis) {
			throw ApiError.badRequest('Invalid Order');
		}

		let parmanentBlockRequest = await trapBlockedRequest(order_detalis, req, originalText);
		if (!parmanentBlockRequest.status) {
			await Order.updateOne(
				{ _id: mongoose.Types.ObjectId(order_detalis._id) },
				{
					status: 'FAIL',
					message: parmanentBlockRequest.message,
					supplier_message: parmanentBlockRequest.message,
				}
			);
			return {
				status: false,
				message: parmanentBlockRequest.message,
				redirection_url: order_detalis.fail_url,
				payment_link: order_detalis.fail_url,
			};
		}

		let validate_ipaddress = await validateCaptureRequest(order_detalis, req, originalText);
		if (!validate_ipaddress.status) {
			await Order.updateOne(
				{ _id: mongoose.Types.ObjectId(order_detalis._id) },
				{
					status: 'FAIL',
					message: validate_ipaddress.message,
					supplier_message: validate_ipaddress.message,
				}
			);
			return {
				status: false,
				message: validate_ipaddress.message,
				redirection_url: order_detalis.fail_url,
				payment_link: order_detalis.fail_url,
			};
		}

		if (order_detalis.customer_email) {
			order_detalis.customer_email =
				config.is_pii && config.is_pii == 'Y'
					? await decrypt(order_detalis.customer_email)
					: order_detalis.customer_email;
		}
		if (order_detalis.customer_mobile) {
			order_detalis.customer_mobile =
				config.is_pii && config.is_pii == 'Y'
					? await decrypt(order_detalis.customer_mobile)
					: order_detalis.customer_mobile;
		}

		const merchant_info = await Merchant.findOne(
			{ _id: order_detalis.merchant.id },
			{ mid: 1, password: 1, monitoring: 1 }
		);

		let validate_merchant_velocity = await validateMerchantCaptureRequest(
			order_detalis,
			req,
			originalText,
			merchant_info
		);

		if (!validate_merchant_velocity.status) {
			await Order.updateOne(
				{ _id: mongoose.Types.ObjectId(order_detalis._id) },
				{
					status: 'FAIL',
					message: validate_merchant_velocity.message,
					supplier_message: validate_merchant_velocity.message,
				}
			);
			return {
				status: false,
				message: validate_merchant_velocity.message,
				redirection_url: order_detalis.fail_url,
				payment_link: order_detalis.fail_url,
			};
		}

		let request_data = {
			coupon_code: '',
			save_method: originalText.pay_type == 'CARDS' && originalText.saved_card_flag == 1,
			authorization_id: '',
			billing_details: {
				address: {
					city: '',
					country: '',
					line1: '',
					line2: '',
					postal_code: '',
					state: '',
				},
				email: order_detalis.customer_email,
				name: order_detalis.customer_first_name + ' ' + order_detalis.customer_last_name,
				phone: order_detalis.customer_mobile,
			},
			payment_token: originalText.orderid,
			telr_token: originalText.telr_token ? originalText.telr_token : '',
		};

		if (originalText.upi_id) {
			request_data.payment_method_details = {
				type: 'UPI',
				upi: { vpa: originalText.upi_id },
			};
		} else if (originalText.netbank_name) {
			request_data.payment_method_details = {
				type: 'NETBANKING',
				bank_code: originalText.netbank_name,
			};
		} else if (originalText.card_number) {
			request_data.payment_method_details = {
				type: 'CARD',
				card_details: {
					card_type: originalText.card_type,
					card_name: originalText.card_name,
					card_number: originalText.card_number,
					exp_date: originalText.exp_date,
					card_cvv: originalText.card_cvv,
					card_holder_name: originalText.card_holder_name,
				},
			};
		} else if (originalText.wallet_method) {
			request_data.payment_method_details = {
				type: 'WL',
				provider: originalText.wallet_method,
				mobile_no: originalText.mobile_no,
			};
		} else if (originalText.pay_type == 'POINTS') {
			request_data.payment_method_details = {
				type: 'POINTS',
				tataneu_otp: originalText.tataneu_otp,
			};
		}
		request_data.lang = originalText.lang;

		const url = `${appUrl}/api/payment/capture`;
		const headers = {
			mid: merchant_info.mid,
			password: merchant_info.password,
			'Content-Type': 'application/json',
		};

		// BIN Lookup — informational, fire-and-forget, must not block acquirer
		if (originalText.cardNumber) {
			const binResult = lookupBinRange(originalText.cardNumber, merchant_info?.monitoring?.restrictbinrange);
			if (binResult.matched) {
				Order.findByIdAndUpdate(order_detalis._id, { mrt_card_bin: binResult.entry }).catch((err) => {
					console.error('MRT_CARD_BIN_PERSIST_ERROR', {
						error: String(err),
						orderId: String(order_detalis._id),
					});
				});
			}
		}

		const axiosResp = await axios.post(url, request_data, { headers });

		if (!axiosResp.data || axiosResp.data.status === false) {
			return {
				status: false,
				...(axiosResp.data || {}),
			};
		}
		return axiosResp.data;
	} catch (err) {
		console.error('Error in processHostedPageService:', err);
		if (err instanceof ApiError) throw err;
		throw ApiError.internal('Internal Server Error');
	}
}

async function trapBlockedRequest(order, req, originalText) {
	//NOSONAR
	let req_ip =
		req.headers['x-forwarded-for'] ||
		req.connection.remoteAddress ||
		req.socket.remoteAddress ||
		(req.connection.socket ? req.connection.socket.remoteAddress : null);
	let risk_data = await riskSetting.find({});
	if (risk_data.length > 0) {
		const riskParmanentCountry = risk_data[0].parmanent.attribute.find((item) => item.item_text === 'Country');
		if (riskParmanentCountry) {
			//check country block
			let usergeo = geoip.lookup(req_ip);
			let user_result = null;
			if (usergeo) {
				user_result = lookup.byFips(usergeo.country);
				if (user_result) {
					const usercountry = await restrictusercountry.findOne(
						{
							value: user_result.country.toLocaleLowerCase(),
						},
						{
							_id: 1,
						}
					);
					if (usercountry) {
						//
						return {
							status: false,
							message: 'user country blocked',
						};
					} //end
				}
			}
		} //end country block check
		if (originalText?.card_number) {
			const riskParmanentBin = risk_data[0].parmanent.attribute.find((item) => item.item_text === 'Bin');
			if (riskParmanentBin) {
				// The restrictbinrange schema is { from, to } — the previous
				// find({ value: <6 digits> }) matched no field and so never blocked
				// anything. Evaluate the card against the stored ranges instead.
				const binranges = await restrictbinrange.find({}, { from: 1, to: 1 }).lean();
				const binRangeResult = evaluateBinRanges(originalText.card_number, binranges);
				if (binRangeResult.matched && binRangeResult.blocked) {
					return {
						status: false,
						message: 'Card BIN is Blocked',
					};
				}
			}
		}
	}
	return {
		status: true,
	};
}

async function validateMerchantCaptureRequest(order, req, originalText, merchant) {
	//NOSONAR
	try {
		let req_ip =
			req.headers['x-forwarded-for'] ||
			req.connection.remoteAddress ||
			req.socket.remoteAddress ||
			(req.connection.socket ? req.connection.socket.remoteAddress : null);

		const merchant_info = JSON.parse(JSON.stringify(merchant)).monitoring;

		if (req_ip && merchant_info) {
			//check issuer country
			if (merchant_info.restrictissuercountry && merchant_info.restrictissuercountry.length > 0) {
				//if data exist
				let geo = geoip.lookup(req_ip);
				let result = null;
				if (geo) {
					result = lookup.byFips(geo.country);
				}
				if (result) {
					const issuerCountry = merchant_info.restrictissuercountry.find(
						(item) => item.value.toUpperCase() === result.country.toUpperCase()
					);
					if (issuerCountry) {
						return {
							status: false,
							message: 'Merchant Level Issuer Country is Blocked',
						};
					}
				}
			}
			// end issuer country
			// Card check — independent of BIN check (VP-2910 fix: these were wrongly nested)
			if (merchant_info.restrictcard && merchant_info.restrictcard.length > 0) {
				//if data exist
				if (originalText.card_number) {
					// Matches both legacy AES-encrypted values and SHA-256 hex digests of
					// the digits-only card number (see shared/utils/encrypt.js isCardRestricted).
					const blockcard = await isCardRestricted(originalText.card_number, merchant_info.restrictcard, (objValue) =>
						decryptCreditCardNumber(objValue, keystore.decrypt(config.encrypt_admin_password))
					);

					if (blockcard) {
						return {
							status: false,
							message: 'Merchant Level User Card is Blocked',
						};
					}
				} //end CARD check
			}
			// BIN range check — evaluated independently of restrictcard (VP-2910 fix)
			// Matching/precedence is delegated to shared/utils/binRangeEvaluator.js so
			// this check agrees with validateBinRangeRestriction() in payment/util.js.
			if (merchant_info.restrictbinrange && merchant_info.restrictbinrange.length > 0 && originalText.card_number) {
				const binRangeResult = evaluateBinRanges(originalText.card_number, merchant_info.restrictbinrange);
				if (binRangeResult.matched && binRangeResult.blocked) {
					return {
						status: false,
						message: 'Merchant Level Card BIN is Blocked',
					};
				}
			}
			// END  BIN check
			//check user country
			if (merchant_info.restrictusercountry && merchant_info.restrictusercountry.length > 0) {
				//if data exist
				let usergeo = geoip.lookup(req_ip);
				let user_result = null;
				if (usergeo) {
					user_result = lookup.byFips(usergeo.country);
				}
				if (user_result) {
					const useripaddress = merchant_info.restrictusercountry.find(
						(item) => item.value.toUpperCase() === user_result.country.toUpperCase()
					);
					if (useripaddress) {
						return {
							status: false,
							message: 'Merchant Level User Country is Blocked',
						};
					}
				}
			} //end user country check

			// check user email address
			if (merchant_info.restrictemail && merchant_info.restrictemail.length > 0) {
				//if data exist
				if (order.customer_email) {
					let user_email =
						config.is_pii && config.is_pii == 'Y' ? await decrypt(order.customer_email) : order.customer_email;
					const custemail = merchant_info.restrictemail.find((item) => item.value === user_email);
					if (custemail) {
						return {
							status: false,
							message: 'Merchan Level User Email address is Blocked',
						};
					}
				}
			} //end email check

			// check user mobile no
			if (merchant_info.restrictmobilenumber && merchant_info.restrictmobilenumber.length > 0) {
				//if data exist
				if (order.customer_mobile) {
					let user_mobile =
						config.is_pii && config.is_pii == 'Y' ? await decrypt(order.customer_mobile) : order.customer_mobile;
					const custmobile = merchant_info.restrictmobilenumber.find((item) => item.value === user_mobile);
					if (custmobile) {
						return {
							status: false,
							message: 'Merchant Level User Mobile Number is Blocked',
						};
					}
				}
			} //END Mobile check

			// domain check
			if (merchant_info.restrictdomain && merchant_info.restrictdomain.length > 0) {
				//if data exist
				let domain = new URL(order.success_url);
				const custdomain = merchant_info.restrictdomain.find((item) => item.value + '/' === domain.href);
				if (custdomain) {
					return {
						status: false,
						message: 'Merchant Level Domain is blocked',
					};
				}
			} //end domain check

			// restrictupi check
			if (originalText.upi_id)
				if (merchant_info.restrictupi && merchant_info.restrictupi.length > 0) {
					//if data exist
					const custdomain = merchant_info.restrictupi.find((item) => item.value === originalText.upi_id);
					if (custdomain) {
						return {
							status: false,
							message: 'Merchant Level VPA is Blocked',
						};
					}
				} //end domain check
			return {
				status: true,
			};
		} else {
			return {
				status: true,
			};
		}
	} catch (er) {
		console.log('merchant velocity error :', er);
		return {
			status: false,
			message: 'Something went wrong',
		};
	}
}

// Decrypt a  card number using AES encryption
async function decryptCreditCardNumber(encryptedCardNumber, encryptionKey) {
	//NOSONAR
	const decipher = crypto.createDecipher('aes-256-cbc', encryptionKey);
	let decrypted = decipher.update(encryptedCardNumber, 'hex', 'utf8');
	decrypted += decipher.final('utf8');
	return decrypted;
}

async function validateCaptureRequest(order, req, originalText) {
	//NOSONAR
	let req_ip =
		req.headers['x-forwarded-for'] ||
		req.connection.remoteAddress ||
		req.socket.remoteAddress ||
		(req.connection.socket ? req.connection.socket.remoteAddress : null);

	if (req_ip) {
		//check acquirer country
		let geo = geoip.lookup(req_ip);
		let result = null;
		if (geo) {
			result = lookup.byFips(geo.country);
		}
		if (result) {
			const issuerCountry = await restrictissuercountry.findOne(
				{
					value: result.country,
				},
				{
					_id: 1,
				}
			);
			if (issuerCountry) {
				return {
					status: false,
					message: 'Issuer Country is Blocked',
				};
			}
		}

		//check user country
		let usergeo = geoip.lookup(req_ip);
		let user_result = null;
		if (usergeo) {
			user_result = lookup.byFips(usergeo.country);
		}
		if (user_result) {
			const useripaddress = await restrictusercountry.findOne(
				{
					value: user_result.country,
				},
				{
					_id: 1,
				}
			);
			if (useripaddress) {
				return {
					status: false,
					message: 'User Country is Blocked',
				};
			}
		}
	} //end
	// check user email address
	if (order.customer_email) {
		const custemail = await restrictemail.findOne(
			{
				value: config.is_pii && config.is_pii == 'Y' ? await decrypt(order.customer_email) : order.customer_email,
			},
			{
				_id: 1,
			}
		);
		if (custemail) {
			return {
				status: false,
				message: 'User Email address is Blocked',
			};
		}
	} //end
	// check user mobile no
	if (order.customer_mobile) {
		const custemail = await restrictmobilenumber.findOne(
			{
				value: config.is_pii && config.is_pii == 'Y' ? await decrypt(order.customer_mobile) : order.customer_mobile,
			},
			{
				_id: 1,
			}
		);
		if (custemail) {
			return {
				status: false,
				message: 'User Mobile Number is Blocked',
			};
		}
	} //end
	if (originalText.card_number) {
		const custcard = await restrictcard.find({});

		// Matches both legacy AES-encrypted values and SHA-256 hex digests of the
		// digits-only card number (see shared/utils/encrypt.js isCardRestricted).
		const blockcard = await isCardRestricted(originalText.card_number, custcard, (objValue) =>
			decryptCreditCardNumber(objValue, keystore.decrypt(config.encrypt_admin_password))
		);

		if (blockcard) {
			return {
				status: false,
				message: 'User Card is Blocked',
			};
		} //end

		//check bin range block

		// The restrictbinrange schema is { from, to } — the previous
		// find({ value: <6 digits> }) matched no field, so the range loop below it
		// never executed and global BIN blocking silently did nothing. Fetch the
		// stored ranges and evaluate them with the shared evaluator, which derives
		// the prefix length (6, 7, 8, ...) from each entry's own bounds instead of
		// always truncating the card to 6 digits.
		const binranges = await restrictbinrange.find({}, { from: 1, to: 1 }).lean();
		const binRangeResult = evaluateBinRanges(originalText.card_number, binranges);
		if (binRangeResult.matched && binRangeResult.blocked) {
			return {
				status: false,
				message: 'Card BIN is Blocked',
			};
		}
	}

	return {
		status: true,
	};
}

async function testPaymentResponse(reqBody) {
	return {
		resp: reqBody,
	};
}

async function submitStagingFormService(reqBody) {
	const obj = {
		orderid: reqBody.orderid,
		status: reqBody.action === 'accept' ? 'S' : 'F',
	};
	// Assuming orderstatus is required/imported at the top of this file
	await orderstatus.setStagingResponse(obj);
	return reqBody.redirecturl;
}

async function getSeamlessOrderById(orderId) {
	try {
		const order = await seamlessOrders.findById(orderId);
		return order;
	} catch (error) {
		console.error('Error fetching seamless order:', error);
		throw error;
	}
}

async function processSeamlessPaymentS2S(orderId) {
	//NOSONAR
	try {
		const order = await seamlessOrders.findById(orderId);
		if (!order) {
			return { status: HttpStatus.NOT_FOUND, result: { status: false, message: 'Payment Option not support' } };
		}

		if (order.type === 'WAIT_PAGE') {
			return { status: HttpStatus.OK, result: { status: true, message: 'Success' } };
		}

		const fdata = {};
		for (let x in order.form) {
			fdata[x] = order.form[x];
		}
		const qsdata = qs.stringify(fdata);

		const config = {
			method: 'post',
			url: order.action_url,
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			data: qsdata,
		};

		try {
			const response = await axios(config);
			console.orderlog(order.order_id, 'Acquirer Response ' + formatTimestamp(new Date()), response.data);
			return { status: HttpStatus.OK, result: { status: true, message: 'Success' } };
		} catch (error) {
			console.orderlog(order.order_id, 'Acquirer Error Response ' + formatTimestamp(new Date()), error.message);
			return { status: HttpStatus.BAD_GATEWAY, result: { status: false, message: 'Acquirer Error' } };
		}
	} catch (e) {
		console.log('Error S2S:', e);
		console.orderlog(orderId, 'Error in payment S2S ' + formatTimestamp(new Date()), e);
		return { status: HttpStatus.INTERNAL_SERVER_ERROR, result: { status: false, message: 'Invalid Request' } };
	}
}

async function capturePayoutOrderService(orderId) {
	//NOSONAR
	try {
		const order = await Order.findById(orderId, {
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
			payment_service: 1,
			mask_email: 1,
			mask_mobile: 1,
		});
		if (!order) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Order not found',
			};
		}

		if (order.status !== 'CREATED' && config.env !== 'dev') {
			return {
				success: false,
				statusCode: 440,
				message: 'Session expired',
				view: 'core/session_expiry',
			};
		}

		// Decrypt customer details if masked
		if (order.mask_email) {
			order.customer_email =
				config.is_pii && config.is_pii == 'Y' ? await decrypt(order.customer_email) : order.customer_email;
		}
		if (order.mask_mobile) {
			order.customer_mobile =
				config.is_pii && config.is_pii == 'Y' ? await decrypt(order.customer_mobile) : order.customer_mobile;
		}

		const merchant_info = await Merchant.findOne(
			{ _id: order.merchant.id },
			{
				services: 1,
				name: 1,
				payment_logic: 1,
				acquirers: 1,
				rules: 1,
				is_qr_code: 1,
				allow_acq_mail: 1,
			}
		);

		order.amount = order.amount / 100;

		// const integration_response = await integration_pipe.create_order(order, merchant_info);
		// Simulating integration response for demonstration purposes
		// In a real scenario, this would be replaced with the actual integration call
		const integration_response = {
			integration: {
				status: true,
				type: 'HOSTED_PAGE',
				action_url: 'https://example.com/payment',
			},
			acquirer_credential: {
				name: 'Example Acquirer',
				credential: 'example_credential',
			},
			acquirer: {
				name: 'Example Acquirer',
				type: 'HOSTED_PAGE',
			},
		};

		if (!integration_response.integration || integration_response.integration.status !== true) {
			console.orderlog(
				orderId,
				'PayFlow Acquirers are not configured properly ' + new Date().toISOString(),
				integration_response.integration
			);
			return {
				success: false,
				statusCode: HttpStatus.BAD_GATEWAY,
				message: 'Acquirers not configured properly',
				view: 'core/errorpage',
			};
		}

		const integration = integration_response.integration;
		const acquirer_credential = integration_response.acquirer_credential;
		const acquirer = integration_response.acquirer;

		if (integration.type === 'POST_FORM') {
			return {
				success: true,
				render: {
					view: 'core/post_form',
					data: { resp: integration, order, merchant_info },
				},
			};
		} else if (integration.type === 'REDIRECT') {
			await Order.updateOne({ _id: order._id }, { status: 'INPROGRESS', acquirer_info: acquirer_credential });
			return {
				success: true,
				redirect: integration.action_url,
			};
		} else if (integration.type === 'QR_REDIRECT') {
			await Order.updateOne(
				{ _id: order._id },
				{ status: 'INPROGRESS', acquirer_info: acquirer_credential, acquirer_type: 'QR_REDIRECT' }
			);
			return {
				success: true,
				render: {
					view: 'core/qr_code',
					data: { resp: integration, order, merchant_info },
				},
			};
		} else {
			// handle payment service object
			let merchant_service_object = handelPaymentService(merchant_info, order);
			return {
				success: true,
				render: {
					view: 'core/hostpage',
					data: { order, merchant_info: merchant_service_object, acquirer, device_type: true },
				},
			};
		}
	} catch (e) {
		console.log('Error:', e);
		console.orderlog(orderId, 'PayFlow Error in Order Creation ' + new Date().toISOString(), e);
		return {
			success: false,
			statusCode: HttpStatus.NOT_FOUND,
			message: 'Order not found',
			view: 'core/order_not_found',
		};
	}
}
async function getAcquirerServices(active_acquirers) {
	try {
		let acq_data = await Acquirer.findOne(
			{
				_id: mongoose.Types.ObjectId(active_acquirers.name),
			},
			{
				services: 1,
			}
		);

		return acq_data;
	} catch (e) {
		console.log('Error in getAcquirerServices: ', e);
	}
}

async function handelPaymentService(merchant_info, order) {
	const pm = {
		creditcards: 'CREDIT_CARD',
		debitcards: 'DEBIT_CARD',
		upis: 'UPI',
		banks: 'BANKS',
		wallets: 'WALLETS',
	};

	//To check the length of status:true acquirers of merchant
	//if the length is 1 then pick up the acquirer services
	//if the length is more than 1 then pick up the merchant services
	let active_acquirer = [];
	for (const acquirer of merchant_info.acquirers) {
		if (acquirer.status === true) {
			active_acquirer.push(acquirer);
		}
	}

	if (active_acquirer.length == 1) {
		let acq_data = await getAcquirerServices(active_acquirer[0]);
		merchant_info.services = acq_data.services;
		merchant_info.is_qr_code = false;
		merchant_info.is_bank_transfer = false;
	}

	if (order.payment_service && order.payment_service.length > 0) {
		let merchant_parse_info = JSON.parse(JSON.stringify(merchant_info));
		let merchant_services = merchant_parse_info.services;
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

async function paymentNotificationConfirmationService(data) {
	if (!data || typeof data !== 'string') {
		throw ApiError.badRequest('Invalid data format');
	}

	if (!data.includes(' is credited to A/C No.')) {
		return { found: false };
	}

	let amount = data.substring(4, data.indexOf(' is credited'));
	amount = amount.replace(/,/g, '');
	amount = Number.parseInt(amount) * 100;
	let accountstr = data.substring(data.indexOf(' - UPI/'), data.indexOf('.Tot avbl bal-'));
	let datas = accountstr.split('/');

	// Try to find order by trans_id and amount
	let order_data = await Order.findOne(
		{
			trans_id: datas[4].replace(/\s/g, ''),
			amount: amount,
			$or: [{ status: 'PENDING' }, { status: 'INPROGRESS' }],
		},
		{ status: 1 }
	);

	const logTime = formatTimestamp(new Date());

	if (order_data) {
		await Order.updateOne(
			{
				trans_id: datas[4].replace(' ', ''),
				amount: amount,
				$or: [{ status: 'PENDING' }, { status: 'INPROGRESS' }],
			},
			{
				acquirer_name: 'In House UPI QR',
				status: 'CAPTURED',
				supplier_message: accountstr,
			}
		);
		console.orderlog(order_data._id, 'SMS Response ' + logTime, { body: data });
		await webhookCallAndUpdate(order_data._id);
		return { found: true, order: order_data };
	} else if (datas?.[1]) {
		// Try to find by UTR
		let utrdata = await utr_confirmation.findOne({ utrid: datas[1] });
		if (utrdata) {
			let oorddata = await Order.findById(utrdata.orderid, { status: 1, amount: 1, trans_id: 1 });
			if (oorddata && oorddata.status !== 'CAPTURED' && oorddata.amount == amount) {
				await Order.updateOne(
					{
						trans_id: oorddata.trans_id,
						amount: amount,
					},
					{
						acquirer_name: 'In House UPI QR',
						status: 'CAPTURED',
						supplier_message: accountstr,
					}
				);
				console.orderlog(oorddata._id, 'SMS Response ' + logTime, { body: data });
				await webhookCallAndUpdate(oorddata._id);
				return { found: true, order: oorddata };
			}
		}
	}
	return { found: false };
}

async function readBulkMessagesService(messages) {
	if (!Array.isArray(messages)) {
		throw ApiError.badRequest('Request body must be an array of messages');
	}
	for await (let message of messages) {
		const data = {
			smsid: message.id,
			sender: message.sender,
			message: message.message,
			status: 'PENDING',
		};
		await new bulksms(data).save();
	}
	return true;
}

async function processQueryService(encrypted_data) {
	if (!encrypted_data) {
		throw ApiError.badRequest('Missing encrypted_data');
	}

	let originalText;
	try {
		originalText = decryptJSON(encrypted_data);
	} catch (e) {
		throw ApiError.badRequest('Invalid Request');
	}
	originalText.status = false;

	const order_details = await Order.findById(originalText.orderid, {
		_id: 1,
		customer_email: 1,
		customer_mobile: 1,
	});
	if (!order_details) {
		throw ApiError.badRequest('Invalid Order');
	}

	// Decrypt customer details if needed
	if (order_details.customer_email) {
		order_details.customer_email =
			config.is_pii && config.is_pii == 'Y'
				? await decrypt(order_details.customer_email)
				: order_details.customer_email;
	}
	if (order_details.customer_mobile) {
		order_details.customer_mobile =
			config.is_pii && config.is_pii == 'Y'
				? await decrypt(order_details.customer_mobile)
				: order_details.customer_mobile;
	}

	// Inline UTR insert logic
	await new UtrModel(originalText).save();

	return {
		payment_link: config.location + '/core/utr/link/pending/' + order_details._id,
	};
}

async function paymentRetryService(orderId) {
	try {
		const order = await Order.findById(orderId, {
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
			payment_service: 1,
			success_url: 1,
			fail_url: 1,
			pg_cancel_url: 1,
			parent_token: 1,
			mask_email: 1,
			mask_mobile: 1,
		});

		if (!order) {
			return { status: false, code: HttpStatus.NOT_FOUND, view: 'core/order_not_found' };
		}

		// Decrypt customer details if masked
		if (order.mask_email) {
			order.customer_email =
				config.is_pii && config.is_pii == 'Y' ? await decrypt(order.customer_email) : order.customer_email;
		}
		if (order.mask_mobile) {
			order.customer_mobile =
				config.is_pii && config.is_pii == 'Y' ? await decrypt(order.customer_mobile) : order.customer_mobile;
		}

		if (order.status === 'CREATED' || config.env === 'dev') {
			return {
				status: true,
				view: 'core/retry_form',
				data: {
					continue_url: config.location + '/core/payment/response/' + order._id,
					token: order._id,
				},
			};
		} else {
			return { status: false, code: 440, view: 'core/session_expiry' };
		}
	} catch (err) {
		console.error('Error in retry :', err);
		return { status: false, code: HttpStatus.INTERNAL_SERVER_ERROR, view: 'core/order_not_found' };
	}
}

async function updateRazorpayHeader(headerData) {
	try {
		await razorpayHeader.updateOne(
			{ type: 'razor_header' },
			{ header: headerData, type: 'razor_header' },
			{ upsert: true }
		);
		return {
			success: true,
			message: 'Record Updated',
			statusCode: HttpStatus.OK,
		};
	} catch (error) {
		console.error('Error in updateRazorpayHeader:', error);
		return {
			success: false,
			message: 'Error while updating header',
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
		};
	}
}

async function getRazorpayImage(src) {
	try {
		const raw = await axios.get(src, { responseType: 'arraybuffer' });
		return { success: true, data: raw };
	} catch (err) {
		console.error('Error in getRazorpayImage:', err);
		return {
			success: false,
			message: err.message || 'Failed to process image',
			statusCode: HttpStatus.BAD_REQUEST,
		};
	}
}

async function upiResponseService(orderId, query) {
	if (!orderId) {
		return {
			success: false,
			statusCode: HttpStatus.NOT_FOUND,
			message: 'Order ID is required',
		};
	}
	const order = await Order.findById(orderId);
	if (!order) {
		return {
			success: false,
			statusCode: HttpStatus.NOT_FOUND,
			message: 'Order not found',
		};
	}

	if (query && query.timeout === 'true') {
		await Order.updateOne({ _id: orderId }, { status: 'FAIL', message: 'Timeout' });
		return {
			success: true,
			statusCode: HttpStatus.OK,
			url: order.fail_url,
			message: 'Payment timed out',
		};
	}

	if (order.status === 'CAPTURED') {
		return {
			success: true,
			statusCode: HttpStatus.OK,
			url: order.success_url,
			message: 'Payment successful',
		};
	} else if (order.status === 'FAIL') {
		return {
			success: true,
			statusCode: HttpStatus.OK,
			url: order.fail_url,
			message: 'Payment failed',
		};
	} else {
		return {
			success: false,
			statusCode: HttpStatus.OK,
			message: 'Payment status pending',
		};
	}
}

async function updateMerchantPasswordService(merchantId, newPassword) {
	const merchant = await MerchantLogin.findOne({ _id: merchantId });
	if (!merchant) {
		return { success: false, message: 'Merchant not found' };
	}

	// Hash password using SHA-256 (not recommended for real passwords)
	const hash = crypto.createHash('sha256').update(newPassword).digest('hex');

	await MerchantLogin.updateOne({ _id: merchantId }, { password: hash });

	return { success: true, message: 'Password Updated' };
}

async function sessionExpiredService(orderId) {
	const order = await Order.findById(orderId);
	if (!order) {
		return {
			success: false,
			message: 'Order not found',
			statusCode: HttpStatus.NOT_FOUND,
		};
	}

	await Order.updateOne({ _id: order._id }, { status: 'FAILED', message: 'Session Timeout' });

	return {
		success: true,
		message: 'Session expired and order marked as FAILED',
		statusCode: HttpStatus.OK,
	};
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

async function rsaDecryptWithPrivateKey(privateKey, encryptedData) {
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

async function saveCard(request, merchant, transactionId) {
	try {
		let parsedRequest = typeof request === 'string' ? JSON.parse(request) : request;
		const alphanumericKey = generateAlphanumericKey();

		const key = Buffer.from(config.merchant_aes_key, 'hex');

		// Valid 16-byte (128-bit) IV (hex)
		const salt = Buffer.from(merchant.aes_salt, 'hex');

		let maskCardDetails = await getMaskCardDetails(parsedRequest.card_details);

		let configKeys = await config_settings.find();
		let cardNumber = parsedRequest.card_details.split(' | ')[1];

		// Create cipher
		const cipher = crypto.createCipheriv('aes-256-gcm', key, salt);
		let encryptedCardDetails = cipher.update(parsedRequest.card_details, 'utf8', 'hex');
		encryptedCardDetails += cipher.final('hex');

		let configCipher = crypto.createCipheriv(
			'aes-256-gcm',
			config.payflow_aes_key,
			configKeys[0].Card_token_AES256_algo_salt
		);

		let cardHash = configCipher.update(cardNumber, 'utf8', 'hex');
		cardHash += configCipher.final('hex');

		let checkDuplicate = await checkDuplicateReq(parsedRequest, merchant.mid, cardHash);

		// Scenario 2 — this customer already has a token for this card at this
		// merchant. Mirror the intent flow: reuse the existing row instead of
		// creating a second mst and mrt row (AC 6, AC 7, AC 10). reference_id and
		// card_token_exp are left as they were. The caller commits mrt_id on
		// CAPTURED — which also activates a row left pending by an earlier payment
		// that never captured — and the verification amount is still refunded.
		if (checkDuplicate.existing_mrt_card_token_details) {
			const existing = checkDuplicate.existing_mrt_card_token_details;
			const existingCard = checkDuplicate.mst_card_token_details;

			await MrtCardTokenDetails.updateOne({ _id: existing._id }, { $set: { updated_at: new Date() } });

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

			let existingPublicKey = await formatRsaKeys(merchant.client_public_rsa, 'public');
			let existingEncResp = rsaEncryptWithPublicKey(existingPublicKey.key, JSON.stringify(existingResp));

			await callRefund(transactionId, merchant.mid, merchant.password);
			return {
				status: true,
				enc_resp: existingEncResp,
				mrt_id: existing._id,
			};
		}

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
			customer_id: parsedRequest.cust_id,
			reference_id: parsedRequest.ref_id,
			MID: merchant.mid,
			card_token: alphanumericKey,
			card_token_exp: parsedRequest.token_exp,
			card_id: mstCardDetails._id,
			is_blocked: mstCardDetails.is_blocked,
		});

		let resp = {
			payflow_id: mrt_card_token_details.payflow_id,
			ref_id: parsedRequest.ref_id,
			cust_id: parsedRequest.cust_id,
			card_token: alphanumericKey,
			card_details: maskCardDetails,
			token_exp: parsedRequest.token_exp ? parsedRequest.token_exp : '',
		};

		let clientPublicKey = await formatRsaKeys(merchant.client_public_rsa, 'public');
		let encResp = rsaEncryptWithPublicKey(clientPublicKey.key, JSON.stringify(resp));
		let response = {
			status: true,
			enc_resp: encResp,
			// Returned so the caller can commit the token (is_deleted: false) only
			// on the CAPTURED path. This row uses the merchant's ref_id, not
			// order.trans_id, so the commit in processPaymentResponse() cannot
			// find it by reference.
			mrt_id: mrt_card_token_details._id,
		};

		if (parsedRequest.card_details) {
			parsedRequest.card_details = await getMaskCardDetails(parsedRequest.card_details);
		}

		await callRefund(transactionId, merchant.mid, merchant.password);
		return response;
	} catch (error) {
		console.error('Error in SaveCard:', error);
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
		key += chars.charAt(crypto.randomInt(chars.length));
	}
	return key;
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
		console.error('Error in get mask card details', err);
		return {
			status: false,
			message: 'Error in get mask card details: ' + err.message,
		};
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

async function callRefund(transactionId, mid, password) {
	try {
		const refundData = {
			transaction_id: transactionId,
			amount: 200,
		};

		const headers = {
			'Content-Type': 'application/json',
			mid: mid,
			password: password,
		};

		const refundUrl = `${config.appUrl}/api/payment/refund`;
		const response = await axios.post(refundUrl, refundData, { headers });

		return {
			success: true,
			data: response.data,
		};
	} catch (error) {
		console.error('Error in callRefund:', error.response?.data || error.message);
		return {
			success: false,
			error: error.response?.data || error.message,
		};
	}
}

async function getMappedStatus(orderId, status, acquirerStatus) {
	try {
		if (!Array.isArray(acquirerStatus) || acquirerStatus.length === 0) {
			return false;
		}
		const dbStatus = acquirerStatus.find((mapping) => mapping.aqcode === status);
		if (!dbStatus) return false;

		const dbStatusCodes = await StatusCode.findOne({ code: dbStatus.code });
		if (!dbStatusCodes) return false;

		await Order.updateOne(
			{ _id: orderId },
			{
				status: dbStatusCodes.abbreviation,
				message: dbStatusCodes.message,
			}
		);
		return dbStatusCodes.desc === 'Success';
	} catch (err) {
		console.error('Error in getMappedStatus:', err);
		return false;
	}
}

/**
 * HyperPay Copy & Pay – Apple Pay Checkout Service.
 * Creates a HyperPay checkout session restricted to APPLEPAY brand.
 * The frontend uses this checkoutId with wpwlOptions.createCheckout so that
 * HyperPay's widget handles the Apple Pay sheet — no custom ApplePaySession,
 * no mTLS merchant validation, and no server-side token decryption required.
 *
 * @param {string} orderId - MongoDB Order _id.
 * @returns {Promise<{ checkoutId: string, widgetBaseUrl: string, shopperResultUrl: string }>}
 */
async function createHyperpayApplePayCheckoutService(reqId, orderId) {
	if (!orderId) throw ApiError.badRequest('orderId is required');

	const order = await Order.findById(orderId, { merchant: 1, curr_code: 1, amount: 1, status: 1 }).lean();
	await extraLogger(
		reqId,
		order || { _id: orderId, merchant: {}, amount: '', curr_code: '', status: '' },
		{ orderId, found: !!order, status: order?.status },
		`${extraLoggerTypes.APPLEPAY_CHECKOUT}_ORDER_LOOKUP`
	);
	if (!order) throw ApiError.notFound('Order not found');

	// Block terminal-state orders only. seamlessPaymentProcessService sets
	// order.status = 'INPROGRESS' on page load, so that must be allowed through.
	const terminalStatuses = ['CAPTURED', 'FAILED', 'DECLINED', 'CANCELLED', 'REFUNDED', 'EXPIRED'];
	if (order.status && terminalStatuses.includes(order.status.toUpperCase())) {
		await extraLogger(
			reqId,
			order,
			{ orderId, status: order.status, terminalStatuses },
			`${extraLoggerTypes.APPLEPAY_CHECKOUT}_BLOCKED_TERMINAL_STATUS`,
			logType.error
		);
		throw ApiError.badRequest('Order is not in a payable state');
	}

	const merchantInfo = await Merchant.findById(order.merchant.id).lean();
	await extraLogger(
		reqId,
		order,
		{ merchantId: order.merchant?.id, found: !!merchantInfo, acquirerCount: merchantInfo?.acquirers?.length ?? 0 },
		`${extraLoggerTypes.APPLEPAY_CHECKOUT}_MERCHANT_LOOKUP`
	);
	if (!merchantInfo) throw ApiError.notFound('Merchant not found');

	// Find the first active HyperPay seamless acquirer
	const acquirerEntry = (merchantInfo.acquirers || []).find(
		(a) => a.status && typeof a.type === 'string' && a.type.toLowerCase() === 'hyperpay.seamless'
	);
	await extraLogger(
		reqId,
		order,
		{
			acquirerFound: !!acquirerEntry,
			acquirerType: acquirerEntry?.type,
			hasToken: !!acquirerEntry?.credential?.HYPERPAY_ACCESS_TOKEN,
			hasUrl: !!acquirerEntry?.credential?.HYPERPAY_URL,
			hasEntityId: !!acquirerEntry?.credential?.entityId,
			hasApplePayEntityId: !!acquirerEntry?.credential?.HYPERPAY_ENTITY_APPLEPAY,
		},
		`${extraLoggerTypes.APPLEPAY_CHECKOUT}_ACQUIRER_LOOKUP`
	);
	if (!acquirerEntry) throw ApiError.notFound('No active HyperPay acquirer configured for this merchant');

	const credential = acquirerEntry.credential || {};
	if (!credential.HYPERPAY_ACCESS_TOKEN || !credential.HYPERPAY_URL || !credential.entityId) {
		throw ApiError.internal('HyperPay credentials (entityId, HYPERPAY_ACCESS_TOKEN, HYPERPAY_URL) are not configured');
	}

	const { HyperpaySeamlessClient } = require('./acquirers/hyperpay/seamless/index.js');
	const client = new HyperpaySeamlessClient();
	const { checkoutId, widgetBaseUrl } = await client.createCheckout(reqId, order, credential);
	await extraLogger(
		reqId,
		order,
		{ checkoutId, widgetBaseUrl },
		`${extraLoggerTypes.APPLEPAY_CHECKOUT}_HYPERPAY_RESPONSE`
	);

	return {
		checkoutId,
		widgetBaseUrl,
		shopperResultUrl: `${appUrl}/core/payment/response/${order._id}`,
		statusCode: HttpStatus.OK,
	};
}

module.exports = {
	createHyperpayApplePayCheckoutService,
	authCapture,
	captureOrder,
	processPaymentResponse,
	refundOrder,
	getBalanceSession,
	charge,
	handleAcquirerWebHook,
	// Exported for unit tests — the webhook envelope/return-shape adapters are the
	// contract every acquirer client depends on, so they are covered directly.
	buildWebhookEnvelope,
	resolveWebhookTransactionId,
	// Exported for unit tests
	persistRewardPoints,
	processHostedPageService,
	testPaymentResponse,
	submitStagingFormService,
	getSeamlessOrderById,
	processSeamlessPaymentS2S,
	capturePayoutOrderService,
	paymentNotificationConfirmationService,
	readBulkMessagesService,
	processQueryService,
	paymentRetryService,
	updateRazorpayHeader,
	getRazorpayImage,
	upiResponseService,
	updateMerchantPasswordService,
	sessionExpiredService,
	processPaymentResponse3DS,
	processPaymentRetry,
	showACSauth,
	getMerchantDetails,
	seamlessPaymentProcessService,
	payPageLoaderPixleService,
	refundOrderv12,
	refundOrderv11,
	refundOrderv1,
};
