const crypto = require('crypto');

const mongoose = require('mongoose');

const { getCache, setCache } = require('../../cache/index.js');
const CacheKey = require('../../cache/types.js');
const config = require('../../config.js');
const secrateKey = config.encryptionKey;
const { isPII, appUrl } = require('../../config.js');
const Acquirer = require('../../database/models/acquirer.js');
const Customer = require('../../database/models/customer.js');
const CustomerCard = require('../../database/models/customerCard.js');
const ExchangeRate = require('../../database/models/exchangeRates.js');
const Merchant = require('../../database/models/merchant.js');
const Order = require('../../database/models/order.js');
const OrderJourney = require('../../database/models/orderJourney.js');
const recurringOrder = require('../../database/models/recurringOrder.js');
const RefundModel = require('../../database/models/refundModel.js');
const RestrictEmail = require('../../database/models/restrictEmail.js');
const RuleSetting = require('../../database/models/ruleSetting.js');
const seamlessOrders = require('../../database/models/seamlessOrder.js');
const Whitelabel = require('../../database/models/whitelabel.js');
const { logType } = require('../../shared/loggers/types.js');
const { encrypt, decrypt, maskEmail, maskPhone, maskCardDetails, isValidMongoId } = require('../../shared/utils/index');
const { extraLogger } = require('../../shared/utils/logger.js');
const extraLoggerTypes = require('../../types/enums/extraLogger.js');
const { HttpStatus, HttpStatusMessages } = require('../../types/enums/httpStatusCode.js');
const { StepStatus } = require('../../types/stepStatus.js');
const { rule_engine, tryAcquirer, checkAcquirerDowntime } = require('../payment/util.js');

const TTL_LG = 60 * 60 * 24 * 2; // Cache for 2 days

// Helper functions for legacy CryptoJS compatibility
function decryptLegacy(encryptedData, key) {
	try {
		const decipher = crypto.createDecipher('aes-256-cbc', key);
		let decrypted = decipher.update(encryptedData, 'base64', 'utf8');
		decrypted += decipher.final('utf8');
		return decrypted;
	} catch (error) {
		console.error('Error decrypting legacy data:', error);
		return null;
	}
}

function encryptLegacy(text, key) {
	try {
		const cipher = crypto.createCipher('aes-256-cbc', key);
		let encrypted = cipher.update(JSON.stringify(text), 'utf8', 'base64');
		encrypted += cipher.final('base64');
		return encrypted;
	} catch (error) {
		console.error('Error encrypting legacy data:', error);
		return null;
	}
}

async function exchangeRatesDetails(baseCurrency, targetCurrency) {
	try {
		// Fetch rates from cache
		let rates = getCache(CacheKey.EXCHANGE_RATES);

		// If rates are not in cache, fetch from the database and update the cache
		if (!rates) {
			rates = await ExchangeRate.find({}).lean();
			if (rates && Array.isArray(rates) && rates.length > 0) {
				setCache(CacheKey.EXCHANGE_RATES, rates, TTL_LG);
			} else {
				console.warn('No exchange rates found in the database.');
				return { found: false }; // Return early if no rates are found
			}
		}

		// Ensure rates is an array before proceeding
		if (!Array.isArray(rates)) {
			console.error('Cached exchange rates are not in the expected format.');
			return { found: false };
		}

		// Find the specific exchange rate
		const rate = rates.find((r) => r.base_currency === baseCurrency && r.target_currency === targetCurrency);

		if (!rate?.sell_rate) return { found: false };

		return {
			found: true,
			rate: parseFloat(rate.sell_rate),
		};
	} catch (error) {
		console.error('Exchange rate lookup failed:', error);
		return { found: false };
	}
}

async function convertCurrency({ from, to, amount, fallback = amount }) {
	const result = await exchangeRatesDetails(from, to);
	if (result.found && result.rate) {
		return amount * result.rate;
	}
	return fallback;
}

function encryptData(OrderData) {
	try {
		if (OrderData.customer_email && OrderData.customer_mobile) {
			const maskedEmail = maskEmail(OrderData.customer_email);
			const maskedPhone = maskPhone(OrderData.customer_mobile, '*', 2);

			return {
				...OrderData,
				mask_email: maskedEmail,
				mask_mobile: maskedPhone,
				customer_email: isPII ? encrypt(OrderData.customer_email) : OrderData.customer_email,
				customer_mobile: isPII ? encrypt(OrderData.customer_mobile) : OrderData.customer_mobile,
				is_pii: isPII ? 'Y' : 'N',
			};
		} else {
			return {
				...OrderData,
				is_pii: 'N',
			};
		}
	} catch (err) {
		throw new Error('Error in encryptData: ' + err);
	}
}

async function buildResponse(reqId, order, host, captureResponse = null) {
	try {
		let refUrl = appUrl;
		let acquirer_order_id;
		let refLink;
		let sdk_payload;

		if (host) {
			const wl = await Whitelabel.findOne({ url: host });
			if (wl?.url) {
				refUrl = `https://${wl.url}`;
			}
		}
		if (order.additional_info?.acq_ordid_flag) {
			acquirer_order_id = captureResponse?.render_data?.form_fields?.order_id || order._id;
			refLink = undefined;
		} else {
			refLink = `${refUrl}/core/capture/${order._id}`;
			if (captureResponse?.render_data?.action_url && order.additional_info?.merchant_view_url) {
				refLink = captureResponse.render_data.action_url;
				sdk_payload = {
					...captureResponse.render_data.sdk_payload,
					gatewayReferenceId: order.additional_info.gateway_reference_id,
				};
			}
		}

		const response = {
			status: true,
			data: order._id instanceof mongoose.Types.ObjectId ? order._id.toString() : String(order._id),
			transaction_id: order.trans_id,
			message: 'Order created',
			status_code: 200,
			acquirer_order_id,
		};

		if (refLink !== undefined) {
			response.ref_link = refLink;
		}
		if (sdk_payload !== undefined) {
			response.sdk_payload = sdk_payload;
		}

		return response;
	} catch (error) {
		await extraLogger(reqId, order, error, extraLoggerTypes.BUILD_ERROR, logType.error);

		throw new Error('Unable to build success response');
	}
}

async function evaluateEmailRisk(customer_email, velocity_score) {
	try {
		let riskData = getCache(CacheKey.RISK_DATA);
		if (!riskData) {
			riskData = await RuleSetting.find({}).lean();
			if (riskData && riskData.length > 0) {
				setCache(CacheKey.RISK_DATA, riskData, TTL_LG);
			} else {
				console.warn('No risk data found in the database.');
				return { status: true }; // Return early if no risk data is found
			}
		}

		const customerEmail = customer_email?.toLowerCase();
		if (!customerEmail) return { status: true };

		const restricted = await RestrictEmail.findOne({ value: customerEmail }, { _id: 1 }).lean();

		// 1. Check Permanent Block
		const permanentEmailBlock = riskData?.[0]?.parmanent?.attribute?.find(
			(attr) => attr.item_text.toLowerCase() === 'email'
		);

		if (permanentEmailBlock && restricted) {
			return {
				status: false,
				reason: 'Email is permanently blocked',
			};
		}

		// 2. Adjust Velocity Score if risk rule exists
		const velocityRisk = riskData[0].billing_risk.find((risk) => risk.name === 'Email Velocity');
		if (velocityRisk && restricted) {
			const currentScore = Number(velocity_score || 0);
			const adjusted = currentScore - velocityRisk.to;

			return {
				status: true,
				adjustedVelocityScore: adjusted,
			};
		}

		return { status: true };
	} catch (error) {
		console.error('Error evaluating email risk:', error);
		return { status: true }; // fail-safe fallback: allow request
	}
}

async function attachWhitelabelName(whitelabelId) {
	if (!whitelabelId || !mongoose.Types.ObjectId.isValid(whitelabelId) || typeof whitelabelId !== 'string') return;

	try {
		const wl = await Whitelabel.findOne({ _id: new mongoose.Types.ObjectId(whitelabelId) }, { app_name: 1 }).lean();

		if (wl && wl.app_name) {
			return wl;
		}
	} catch (error) {
		console.error('Failed to fetch whitelabel name:', error);
	}
}

async function buildStatusResponse(order, statusCode, message = undefined) {
	let maskedCard = null;

	if (order.payment_method_details?.type === 'CARD') {
		maskedCard = maskCardDetails(order.payment_method_details);
	}

	const refundItems = await RefundModel.find({ trans_id: order.trans_id }).select(
		'-raw_response -acquirer_status_code'
	);

	if (order.payment_method_details?.card_details && typeof order.payment_method_details.card_details === 'object') {
		if (!Object.hasOwn(order.payment_method_details.card_details, 'card_number')) {
			order.payment_method_details.card_details.card_number = '';
		}
	}

	let paymentDetails = maskedCard || order.payment_method_details;
	if (typeof paymentDetails === 'string') {
		try {
			paymentDetails = JSON.parse(paymentDetails);
		} catch (e) {
			console.error('Error parsing payment details:', e);
		}
	}

	let messageStat = order.supplier_message || order.message || statusCode?.message || message || '';
	if (order.acquirer_type == 'netauthorize.nonseamless') {
		messageStat = order.supplier_message;
	}
	if (order.acquirer_type == 'RAZORPAY_NONSEAMLESS') {
		messageStat = statusCode?.message;
	}

	if (order.authorizationCode) {
		paymentDetails = { ...paymentDetails, authorizationCode: order.authorizationCode };
	}

	if (order.prev_amount) {
		paymentDetails = { ...paymentDetails, initialAmount: order.prev_amount };
	}

	// Card BIN + brand captured on seamless createOrder (see shared/utils/cardBin.js).
	// The stored card brand takes priority over the existing payment type.
	if (order.card_details?.card_bin) {
		paymentDetails = {
			...paymentDetails,
			...(order.card_details.card_type && { type: order.card_details.card_type }),
			card_bin: order.card_details.card_bin,
		};
	}

	return {
		amount: Number(order.amount) / 100,
		currency: order.curr_code,
		transactionId: order.trans_id,
		orderId: order.merchant_order_token,
		refund_items: refundItems,
		customer_details: {
			email: maskEmail(order.customer_email),
			mobile: maskPhone(order.customer_mobile?.toString?.(), '*', '2'),
		},
		payment_details: { ...paymentDetails, payment_reference_id: order.acquirer_transaction_id || '' },
		status: statusCode?.abbreviation || order.status,
		message: messageStat,
		payment_method_type: order.payment_type || order.payment_method || '',
		tabSelection: order.tabSelection || '',
		//for Indigo
	};
}
// Helper functions
async function handleSavedCard(body, secrateKey) {
	const customer_card_detail = await CustomerCard.findOne(
		{ checksum: body.authorization_id },
		{
			card_no: 1,
			expiry_year: 1,
			expiry_month: 1,
			name_on_card: 1,
			card_type: 1,
			customer_token: 1,
			card_token: 1,
		}
	);

	if (!customer_card_detail) {
		return {
			success: false,
			statusCode: HttpStatus.UNAUTHORIZED,
			message: 'invalid authorization id',
			data: null,
			stepStatus: StepStatus.INVALID_AUTH_ID,
		};
	}

	const crd_no_decrypted = decryptLegacy(customer_card_detail.card_no, secrateKey);
	const exp_mnth_decrypted = decryptLegacy(customer_card_detail.expiry_month, secrateKey);
	const exp_yr_decrypted = decryptLegacy(customer_card_detail.expiry_year, secrateKey);
	const name_in_card_decrypted = decryptLegacy(customer_card_detail.name_on_card, secrateKey);

	const updatedBody = {
		...body,
		payment_method_details: {
			type: 'CARD',
			card_details: {
				card_type: 'DC',
				card_number: crd_no_decrypted ? JSON.parse(crd_no_decrypted) : '',
				exp_date:
					exp_mnth_decrypted && exp_yr_decrypted
						? JSON.parse(exp_mnth_decrypted) + '/' + JSON.parse(exp_yr_decrypted)
						: '',
				card_cvv: body.payment_method_details?.card_details?.card_cvv || '',
				card_holder_name: name_in_card_decrypted ? JSON.parse(name_in_card_decrypted) : '',
				card_token: customer_card_detail.card_token || '',
				customer_token: customer_card_detail.customer_token || '',
			},
		},
	};

	try {
		await CustomerCard.updateOne({ _id: customer_card_detail._id }, { $currentDate: { updatedAt: true } });
	} catch (err) {
		console.error('Error updating card time:', err);
	}

	return {
		success: true,
		data: updatedBody,
	};
}

async function handleCardScheme(body, secrateKey) {
	const cardDetails = body.payment_method_details?.card_details;
	if (!cardDetails?.card_number) return null;

	const cardNumber = cardDetails.card_number.replace(/\s+/g, '').slice(0, 8);
	return encryptLegacy(cardNumber, secrateKey);
	// Add card scheme logic here if needed
}

async function decryptOrderData(isPII, order_details) {
	const { customer_email, customer_mobile } = order_details;

	if (isPII === 'Y') {
		order_details.customer_email = await decrypt(customer_email);
		order_details.customer_mobile = await decrypt(customer_mobile);
	}

	return { plain_email: customer_email, plain_mobile: customer_mobile };
}

async function encryptCard(card_data) {
	try {
		if (card_data.type === 'UPI' && card_data.upi?.vpa) {
			const vpa = card_data.upi.vpa;
			card_data.upi.vpa = await encrypt(vpa);
			card_data.upi.mask_vpa = maskEmail(vpa);
		} else if (card_data.type === 'CARD' && card_data.card_details) {
			const details = card_data.card_details;
			if (details.card_number) {
				details.mask_card_number = maskPhone(details.card_number, '*', 4);
				details.card_number = await encrypt(details.card_number);
			}
			if (details.exp_date) {
				details.exp_date = await encrypt(details.exp_date);
			}
		}
		return card_data;
	} catch (e) {
		console.error('Error in encryptCard:', e);
		return card_data;
	}
}

async function decryptCard(card_data) {
	try {
		if (card_data.type === 'UPI' && card_data.upi?.vpa) {
			card_data.upi.vpa = await decrypt(card_data.upi.vpa);
		} else if (card_data.type === 'CARD' && card_data.card_details) {
			const details = card_data.card_details;
			if (details.card_number) details.card_number = await decrypt(details.card_number);
			if (details.exp_date) details.exp_date = await decrypt(details.exp_date);
		}
		return card_data;
	} catch (e) {
		console.error('Error in decryptCard:', e);
		return card_data;
	}
}

function buildTempOrderData(body) {
	const { payment_method_details = {}, billing_details, coupon_code, telr_token } = body;
	const { type = '', provider = '', mobile_no = '', card_details = {} } = payment_method_details;
	const { card_type = '', mask_card_number = '', card_holder_name = '', card_cvv = '' } = card_details;

	const temp_od = {
		status: 'PENDING',
		payment_method_details: {
			type: '',
			card_details: {
				card_type: '',
				mask_card_number: '',
				card_holder_name: '',
			},
		},
		billing_details,
		coupon_code,
		telr_token,
	};

	if (card_cvv) {
		temp_od.payment_method_details.type = type;
		temp_od.payment_method_details.card_details = {
			card_type,
			mask_card_number,
			card_holder_name,
		};
	}

	if (type === 'WL' && provider) {
		temp_od.payment_method_details.type = type;
		temp_od.payment_method_details.provider = provider;
		temp_od.payment_method_details.mobile_no = mobile_no;
	}

	return temp_od;
}

async function getWhitelabelUrl(host) {
	const wl = await Whitelabel.findOne({ url: host }, { url: 1 }).lean();
	return wl?.url ? `https://${wl.url}` : process.env.APP_URL || 'http://localhost:8000';
}
async function insert_card(order, customer, merchant_info, _integration_response) {
	try {
		const cardDetails = order.payment_method_details.card_details;
		const { card_number, exp_date, card_holder_name } = cardDetails;
		const [exp_month, exp_year] = exp_date.split('/');

		const checksumString = `${customer._id}_${card_number}_${exp_year}_${exp_month}_${merchant_info._id}`;
		const cardreq = {
			customer_id: customer._id,
			card_no: maskCreditCardNumber(card_number),
			expiry_year: encryptLegacy(exp_year, secrateKey),
			expiry_month: encryptLegacy(exp_month, secrateKey),
			card_type: getCardType(card_number),
			name_on_card: encryptLegacy(card_holder_name, secrateKey),
			checksum: crypto.createHash('sha256').update(checksumString).digest('base64'),
			merchant_id: merchant_info._id,
		};

		await new CustomerCard(cardreq).save();

		return {
			status: true,
			customer_id: customer._id,
		};
	} catch (e) {
		return {
			status: false,
			customer_id: customer._id,
		};
	}
}
async function insert_recurring_order(order, customer, card_checksum) {
	try {
		const recurringOrderData = {
			customer_id: customer._id,
			recurring_amount: Number(order.amount).toFixed(2),
			recurring_currency: order.curr_code?.toUpperCase?.() || '',
			card_id: card_checksum?.checksum || '',
			status: true,
		};
		await recurringOrder.create(recurringOrderData);
	} catch (error) {
		console.error('Error inserting recurring order:', error);
	}
}

async function paymentType(payment_type) {
	switch (payment_type) {
		case 'DC':
			return 'DC';
		case 'CC':
			return 'CC';
		case 'UPI':
			return 'UPI';
		case 'NETBANKING':
			return 'NB';
		case 'WL':
			return 'WL';
		case 'NeuCoins':
			return 'NeuCoins';
		default:
			break;
	}
}

function getCardType(number) {
	if (!number) return '';

	const patterns = [
		{ type: 'Visa', regex: /^4/ },
		{ type: 'Mastercard', regex: /^(5[1-5]|2(2[2-9]|[3-6]\d|7[01]|720))/ },
		{ type: 'AMEX', regex: /^3[47]/ },
		{ type: 'Discover', regex: /^(6011|65|64[4-9]|622(12[6-9]|1[3-9]\d|[2-8]\d{2}|9[0-1]\d|92[0-5]))/ },
		{ type: 'Diners', regex: /^36/ },
		{ type: 'Diners - Carte Blanche', regex: /^30[0-5]/ },
		{ type: 'Diners - Club', regex: /^38/ },
		{ type: 'JCB', regex: /^35(2[89]|[3-8]\d)/ },
		{ type: 'Visa Electron', regex: /^(4026|417500|4508|4844|491[37])/ },
	];

	for (const { type, regex } of patterns) {
		if (regex.test(number)) return type;
	}

	return 'Visa';
}
function maskCreditCardNumber(cardNumber) {
	const visible = 4;
	const masked =
		cardNumber.slice(0, visible) + '*'.repeat(cardNumber.length - visible * 2) + cardNumber.slice(-visible);
	return masked;
}

// Helper functions for processOrderService to reduce cognitive complexity

async function validateOrderExists(paymentToken) {
	const duplicateExists = await seamlessOrders.exists({ order_id: paymentToken, retry: false });
	if (duplicateExists) {
		return {
			isValid: false,
			error: {
				success: true,
				statusCode: HttpStatus.OK,
				message: 'Duplicate request',
				data: { status: false, message: 'Duplicate request' },
				stepStatus: StepStatus.DUPLICATE_REQUEST,
				order: { _id: paymentToken, trans_id: paymentToken, merchant_order_token: paymentToken },
			},
		};
	}

	const order = await Order.findById(paymentToken).lean();
	if (!order) {
		return {
			isValid: false,
			error: {
				success: true,
				statusCode: HttpStatus.OK,
				message: 'Order Not Found',
				data: { status: false, message: 'Order Not Found' },
				stepStatus: StepStatus.ORDER_NOT_FOUND,
				order: { _id: paymentToken, trans_id: paymentToken, merchant_order_token: paymentToken },
			},
		};
	}

	return { isValid: true, order };
}

async function processCardAndOrderData(body, order, secretKey) {
	// Handle saved card flow
	if (body.authorization_id) {
		const cardResult = await handleSavedCard(body, secretKey);
		if (!cardResult.success) return { success: false, result: cardResult, order };
		body = cardResult.data;
	}

	// Handle card scheme
	if (body.payment_method_details.type === 'CARD') {
		await handleCardScheme(body, secretKey);
	}

	// Decrypt PII data
	await decryptOrderData(isPII, order);

	// Prepare order data
	const { payment_method_details: pmDetails, billing_details, coupon_code, save_method, lang } = body;
	const payType = pmDetails.type === 'CARD' ? pmDetails.card_details.card_type : pmDetails.type;

	order.payment_method_details = await encryptCard(pmDetails);
	order.payment_type = paymentType(payType);
	order.billing_details = billing_details;
	order.coupon_code = coupon_code;
	order.save_method = save_method;

	// Persist temp order data
	try {
		await Order.updateOne({ _id: order._id }, buildTempOrderData(body));
		return { success: true, body, save_method, lang, order };
	} catch (err) {
		console.error('Error updating order:', err);
		return { success: false, message: err.message || 'Unable to process order' };
	}
}

async function validateMerchantAndCustomer(order) {
	const merchantInfo = await Merchant.findOne(
		{ _id: order.merchant.id },
		{
			merchant_logo: 0,
		}
	).lean();
	if (!merchantInfo) {
		return {
			isValid: false,
			error: {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Merchant Not Found',
				data: { status: false, message: 'Merchant Not Found' },
				stepStatus: StepStatus.MERCHANT_NOT_FOUND,
				order,
			},
		};
	}

	// Normalize amount and fetch customer
	order.amount /= 100;
	const customerDetail = await Customer.findOne(
		{ email: order.customer_email, merchant: merchantInfo._id },
		'_id email phone'
	);

	// Decrypt card for acquirer call
	order.payment_method_details = await decryptCard(order.payment_method_details);

	return { isValid: true, merchantInfo, customerDetail, order };
}

async function buildAcquirerCandidates(merchantInfo, order) {
	const candidates = [];

	// Check if rule engine should be used
	if (merchantInfo.rules?.length) {
		const fromRule = await rule_engine({ order, merchantInfo });

		// A rule explicitly selected this acquirer → respect it strictly: process
		// only the rule winner (hasRuleEngine=true makes processAcquirers fail hard
		// on downtime/failure). When no rule matched, the winner is just the
		// top-priority fallback → fall through to the full priority list so the
		// next priority is tried if it is down or fails.
		if (fromRule?.name && isValidMongoId(fromRule.name) && fromRule.rule_matched === true) {
			candidates.push(fromRule);
			return { success: true, candidates, hasRuleEngine: true, order };
		}
	}

	// Add fallback acquirers
	candidates.push(...merchantInfo.acquirers.filter((a) => a.status).sort((a, b) => a.proprity - b.proprity));

	return { success: true, candidates, hasRuleEngine: false, order };
}

async function processAcquirers(candidates, hasRuleEngine, order, merchantInfo, paymentToken, reqId) {
	const downSince = new Date(Date.now() - 30 * 60 * 1000);
	const notifyEnabled = merchantInfo.allow_acq_mail && ['auto', 'both'].includes(merchantInfo.allow_acq_mail);

	let result;
	for (const acq of candidates) {
		if (!isValidMongoId(acq.name)) continue;
		if (await checkAcquirerDowntime(acq.name, downSince)) {
			// Rule-engine flow respects the selected acquirer strictly: a down rule
			// winner is a hard failure, not a fallback trigger.
			if (hasRuleEngine) {
				return {
					success: false,
					error: {
						success: false,
						statusCode: HttpStatus.SERVICE_UNAVAILABLE,
						render_type: 'render',
						render_data: {
							errormsg: 'Unable to process payment at this time. Reason:- Acquirer is in downtime.',
							view_name: 'error',
						},
						message: 'Acquirer is in downtime',
						order: { ...order },
						stepStatus: StepStatus.ACQ_PROCESS_FAIL,
					},
				};
			}
			continue;
		}

		const acqInfo = await Acquirer.findById(acq.name, {
			type: 1,
			services: 1,
			name: 1,
			code: 1,
			credentials: 1,
		});

		result = await tryAcquirer(reqId, acq, acqInfo, order, merchantInfo, paymentToken, { notifyEnabled });

		if (result.success) break;

		// If rule engine acquirer failed, return error immediately
		if (hasRuleEngine) {
			return {
				success: false,
				error: {
					success: false,
					statusCode: HttpStatus.BAD_REQUEST,
					render_type: 'render',
					render_data: {
						errormsg: result.message ?? 'Unable to process payment: rule-engine acquirer failed.',
						view_name: 'error',
					},
					message: 'ACQ_FAILED',
					order: { ...order },
					stepStatus: StepStatus.ACQ_INTEGRATION_FAILED,
				},
			};
		}
	}

	if (!result?.success) {
		return {
			success: false,
			error: {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: result.message ?? 'Invalid Request',
				data: {
					status: false,
					message: result.message ?? 'Invalid Request',
					redirection_url: result.acquirerResponse?.host_url || order.fail_url,
				},
				stepStatus: StepStatus.INTEGRATION_STATUS_FALSE,
			},
		};
	}

	return { success: true, result };
}

async function createSeamlessOrderRecord(order, result) {
	const seamlessOrder = await new seamlessOrders({
		order_id: order._id,
		form: result.acquirerResponse.render_data.form_fields || {},
		type: result.acquirerResponse.render_data.type,
		action_url: result.acquirerResponse.render_data.action_url,
		method: result.acquirerResponse.render_data.method,
		created_at: new Date(),
		updated_at: new Date(),
	}).save();

	return seamlessOrder;
}

async function handleCardAndRecurringSave(saveMethod, order, customerDetail, merchantInfo, acquirerResponse) {
	if (saveMethod || order.recurring) {
		const checksum = await insert_card(order, customerDetail, merchantInfo, acquirerResponse);
		if (checksum.status && order.recurring) {
			await insert_recurring_order(order, customerDetail, checksum);
		}
	}
}

async function buildProcessOrderResponse(seamlessOrder, result, host, lang, order, ip) {
	const baseUrl = await getWhitelabelUrl(host);
	const resp = {
		status: true,
		data: seamlessOrder._id,
		message: 'Processing Payment',
		status_code: 200,
		authorization_id: result.acquirerResponse.customer_id || '',
		payment_link: `${baseUrl}/core/process/payment/${seamlessOrder._id}?lang=${lang}`,
		payment_s2s: `${baseUrl}/core/process/payment_s2s/${seamlessOrder._id}`,
	};

	await new OrderJourney({
		orderid: order._id,
		title: 'Proceed to payment',
		useragent: 'ua',
		ipaddress: ip,
	}).save();

	return {
		success: true,
		data: resp,
		statusCode: HttpStatus.OK,
		message: HttpStatusMessages[HttpStatus.OK],
		order: order,
		stepStatus: StepStatus.PROCESS_ORDER_SUCCESS,
	};
}

module.exports = {
	convertCurrency,
	encryptData,
	buildResponse,
	evaluateEmailRisk,
	attachWhitelabelName,
	buildStatusResponse,
	handleSavedCard,
	getWhitelabelUrl,
	buildTempOrderData,
	decryptCard,
	encryptCard,
	decryptOrderData,
	handleCardScheme,
	insert_recurring_order,
	insert_card,
	paymentType,
	// processOrderService helpers
	validateOrderExists,
	processCardAndOrderData,
	validateMerchantAndCustomer,
	buildAcquirerCandidates,
	processAcquirers,
	createSeamlessOrderRecord,
	handleCardAndRecurringSave,
	buildProcessOrderResponse,
};
