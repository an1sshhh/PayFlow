const crypto = require('crypto');

const mongoose = require('mongoose');
const qs = require('qs');

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { extraLogger } = require('../../../../../shared/utils/logger.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const {
	FAILURE_SOURCES,
	FAILURE_STEPS,
	normalizeFailure,
	toStatusFailureFields,
} = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

/**
 * Builds the partial failure input (source/code/message/step) for a rejected
 * HyperPay `result` object. HyperPay result codes are proprietary dotted-numeric
 * strings (NOT ISO 8583), so an explicit message is always passed. Codes in the
 * 100.380.* / 100.390.* families are 3DS/authentication failures (step '3DS');
 * 100.396.* / 100.397.* indicate shopper-side cancellation (source USER).
 * @param {object} result - HyperPay `result` object ({ code, description })
 * @param {string} [defaultStep] - Step used when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyHyperpayFailure(result = {}, defaultStep = FAILURE_STEPS.AUTHORIZATION) {
	const code = result.code || null;
	const message = result.description || 'HyperPay payment failed';
	const isUserCancelled = /^100\.39[67]\./.test(code || '') || /cancell?ed by (the )?(user|shopper)/i.test(message);
	const is3dsFailure = /^100\.3(80|90)\./.test(code || '') || /3-?d(s|\s?secure)|authenticat/i.test(message);
	return {
		source: isUserCancelled ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : defaultStep,
	};
}

class HyperpaySeamlessClient extends IAcquirerClient {
	/**
	 * Creates a hosted-page payment request with HyperPay.
	 * @param {string} reqId - Request ID for tracking.
	 * @param {object} order - The order document (MongoDB).
	 * @param {object} merchantInfo - Merchant details.
	 * @param {object} credential - Contains { entityId, apiKey, baseUrl, testMode, brands }.
	 * @returns {Promise<object>} - { success, render_details } or error object.
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			// Map credentials to expected format
			const entityId = credential.entityId;
			const apiKey = credential.HYPERPAY_ACCESS_TOKEN;
			const baseUrl = credential.HYPERPAY_URL;
			const paymentType = credential.PAYMENT_TYPE || 'DB'; // 'DB' for Debit (immediate payment)
			const isTestMode = credential.testMode === true || credential.testMode === 'true';

			if (!entityId || !apiKey || !baseUrl) {
				return {
					success: false,
					message:
						'Missing required HyperPay credentials: entityId, apiKey (HYPERPAY_ACCESS_TOKEN), or baseUrl (HYPERPAY_URL)',
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Invalid HyperPay Configuration',
					},
				};
			}

			// Extract card details
			const cardDetails = order.payment_method_details?.card_details || {};
			const cardNumber = (cardDetails.card_number || '').replace(/\s+/g, '');
			const cardHolder = cardDetails.card_holder_name || '';
			const cardCvv = cardDetails.card_cvv || '';
			const cardBrand = this._detectCardBrand(cardNumber, cardDetails.card_type);

			// Parse expiry date (format: MM/YY or MM/YYYY)
			let cardExpiryMonth = '';
			let cardExpiryYear = '';
			if (cardDetails.exp_date) {
				const [m, y] = cardDetails.exp_date.split('/').map((p) => p.trim());
				cardExpiryMonth = m || '';
				cardExpiryYear = y ? (y.length === 2 ? `20${y}` : y) : '';
			}

			// Extract billing/customer details
			// Priority: additional_info.billing_info > additional_info.customer_details > hardcoded defaults
			const pmDetails = order.payment_method_details || {};
			const submittedCustomer = pmDetails.customer_info || {};
			const addlInfo = order.additional_info || {};
			const billingInfo = addlInfo.billing_info || {};
			const customerDetails = addlInfo.customer_details || {};

			const customerEmail = submittedCustomer.email || order.billing_details?.email || order.customer_email || '';
			const customerPhone = submittedCustomer.phone || order.billing_details?.phone || order.customer_mobile || '';
			const customerFirstName = submittedCustomer.first_name || order.customer_first_name || '';
			const customerLastName = submittedCustomer.last_name || order.customer_last_name || '';

			// Billing address — from additional_info.billing_info, fall back to customer_details defaults
			const billingStreet = billingInfo.street || customerDetails.street1 || 'Dubai';
			const billingCity = billingInfo.city || customerDetails.city || 'Dubai';
			const billingState = billingInfo.state || customerDetails.state || 'Dubai';
			const billingCountry = billingInfo.country_code || customerDetails.country || 'AE';
			const billingPost = billingInfo.zip || customerDetails.zip || '000000';

			// Browser fingerprint — use real values collected from browser if available, else sensible defaults
			const browserInfo = pmDetails.browser_info || {};
			const browserAccept = browserInfo.acceptHeader || 'text/html';
			const browserChalWindow = browserInfo.challengeWindow || '4';
			const browserJavaEnabled = browserInfo.javaEnabled || 'false';
			const browserJsEnabled = browserInfo.javascriptEnabled || 'true';
			const browserLanguage = browserInfo.language || 'en';
			const browserColorDepth = browserInfo.screenColorDepth || '24';
			const browserHeight = browserInfo.screenHeight || '900';
			const browserWidth = browserInfo.screenWidth || '1440';
			const browserTimezone = browserInfo.timezone || String(new Date().getTimezoneOffset());
			const browserUserAgent = browserInfo.userAgent || 'Mozilla/5.0';

			const shopperResultUrl = `${appUrl}/core/payment/response/${order._id}`;

			// Prepare direct payment payload (v1/payments)
			const paymentPayload = {
				entityId,
				amount: (Number(order.amount) / 100).toFixed(2),
				currency: order.curr_code.toUpperCase(),
				paymentType,
				paymentBrand: cardBrand,
				merchantTransactionId: order.trans_id.toString(),
				shopperResultUrl,
				// Card details
				'card.number': cardNumber,
				'card.holder': cardHolder,
				'card.expiryMonth': cardExpiryMonth,
				'card.expiryYear': cardExpiryYear,
				'card.cvv': cardCvv,
				// Customer details
				'customer.email': customerEmail,
				'customer.givenName': customerFirstName,
				'customer.surname': customerLastName,
				'customer.phone': customerPhone,
				'customer.mobile': customerPhone,
				// Billing details (all required by HyperPay for 3DS enrollment)
				'billing.street1': billingStreet,
				'billing.city': billingCity,
				'billing.state': billingState,
				'billing.country': billingCountry,
				'billing.postcode': billingPost,
				// Browser fingerprint for 3DS2
				'customer.browser.acceptHeader': browserAccept,
				'customer.browser.challengeWindow': browserChalWindow,
				'customer.browser.javaEnabled': browserJavaEnabled,
				'customer.browser.javascriptEnabled': browserJsEnabled,
				'customer.browser.language': browserLanguage,
				'customer.browser.screenColorDepth': browserColorDepth,
				'customer.browser.screenHeight': browserHeight,
				'customer.browser.screenWidth': browserWidth,
				'customer.browser.timezone': browserTimezone,
				'customer.browser.userAgent': browserUserAgent,
			};
			// Required by test server — must be added AFTER payload object is defined
			if (isTestMode) {
				paymentPayload.testMode = 'EXTERNAL';
				paymentPayload['customParameters[3DS2_enrolled]'] = 'true';
			}

			const cleanApiKey = apiKey;
			const response = await axios.post(`${baseUrl}v1/payments`, paymentPayload, {
				headers: {
					'Content-Type': 'application/x-www-form-urlencoded',
					Authorization: `Bearer ${cleanApiKey}`,
				},
				transformRequest: [
					(data) => {
						// Convert object to URL-encoded format
						return Object.keys(data)
							.map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(data[key])}`)
							.join('&');
					},
				],
				metadata: {
					reqId,
					order,
					name: AcqName.hyperpay,
					type: Type.seamless,
					steps: Steps.createOrder,
					evaluateResponse: (responseData) => {
						const resultCode = responseData?.result?.code;
						if (/^(000\.000\.|000\.100\.1|000\.[36]|000\.400\.[01])/.test(resultCode)) {
							return { customStatusCode: StepStatus.success };
						} else if (/^000\.200\./.test(resultCode)) {
							// 000.200.xxx = async/pending (3DS redirect) — not a failure
							return { customStatusCode: StepStatus.pending || 'PENDING' };
						} else {
							return { customStatusCode: StepStatus.failed };
						}
					},
				},
			});

			const paymentData = response.data;
			console.log('HyperPay payment response', { reqId, paymentData });

			const resultCode = paymentData?.result?.code;
			const resultDescription = paymentData?.result?.description || '';

			if (!paymentData?.id) {
				// Persist acquirer-wise failure classification (additive — status flow
				// unchanged): a result code means HyperPay rejected the payment (ACQUIRER);
				// no result body at all is an unusable response (OUR_END).
				try {
					await Order.updateOne(
						{ _id: order._id },
						{
							failure_reason: normalizeFailure(
								resultCode
									? {
										...classifyHyperpayFailure(paymentData?.result, FAILURE_STEPS.CREATE_ORDER),
										raw: { code: resultCode || null, description: resultDescription || null },
									}
									: {
										source: FAILURE_SOURCES.OUR_END,
										code: 'INVALID_CREATE_ORDER_RESPONSE',
										message: resultDescription || 'Invalid response from HyperPay: missing payment ID',
										step: FAILURE_STEPS.CREATE_ORDER,
										raw: null,
									}
							),
						}
					);
				} catch (_dbErr) {
					console.error('Failed to persist HyperPay createOrder failure_reason to DB:', _dbErr);
				}
				return {
					success: false,
					message: resultDescription || `HyperPay payment failed: ${resultCode}`,
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Create Order Failed',
					},
				};
			}

			// Update order with payment transaction ID
			await Order.updateOne(
				{ _id: order._id },
				{
					acquirer_transaction_id: paymentData.id,
					temp_order_id: paymentData.id,
				}
			);

			const isSuccess = /^(000\.000\.|000\.100\.1|000\.[36]|000\.400\.[01])/.test(resultCode);
			// 000.200.xxx = transaction pending / async redirect (3DS or issuer redirect)
			const isPending = /^000\.200\./.test(resultCode);

			if (isSuccess) {
				return {
					success: true,
					orderCreated: true,
					data: {
						status_code: resultCode,
						acquirer_transaction_id: paymentData.id,
						payment_ref: paymentData.merchantTransactionId || order.trans_id,
						payment_type: paymentData.paymentBrand || paymentData.paymentType || '',
						payment_id: paymentData.id,
						message: resultDescription,
						raw_response: paymentData,
					},
					acquirer_type: AcqName.hyperpay + '_' + Type.seamless,
					acquirer_transaction_id: paymentData.id,
				};
			} else if (isPending && paymentData.redirect?.url) {
				// Async payment — redirect shopper to issuer/3DS URL via auto-submit form
				return {
					success: true,
					orderCreated: true,
					render_type: viewTypes.RENDER,
					acquirer_type: AcqName.hyperpay + '_' + Type.seamless,
					acquirer_transaction_id: paymentData.id,
					render_data: {
						view_name: 'hyperpay_redirect',
						action_url: `${appUrl}/core/payment/response/${order._id}`,
						form_fields: {
							redirectUrl: paymentData.redirect.url,
							redirectMethod: paymentData.redirect.method || 'POST',
							redirectParameters: paymentData.redirect.parameters || [],
							orderId: order._id,
						},
						method: 'GET',
					},
				};
			} else {
				// Synchronous decline from HyperPay — persist acquirer-wise failure
				// classification (additive; the return shape below is unchanged).
				try {
					await Order.updateOne(
						{ _id: order._id },
						{
							failure_reason: normalizeFailure({
								...classifyHyperpayFailure(paymentData?.result, FAILURE_STEPS.CREATE_ORDER),
								raw: { code: resultCode || null, description: resultDescription || null },
							}),
						}
					);
				} catch (_dbErr) {
					console.error('Failed to persist HyperPay createOrder failure_reason to DB:', _dbErr);
				}
				return {
					success: false,
					message: resultDescription || `HyperPay payment failed: ${resultCode}`,
					data: {
						status_code: resultCode,
						acquirer_transaction_id: paymentData.id,
						payment_ref: paymentData.merchantTransactionId || order.trans_id,
						payment_id: paymentData.id,
						message: resultDescription,
						raw_response: paymentData,
					},
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: resultDescription || 'Payment Failed',
					},
				};
			}
		} catch (err) {
			console.error('Error in HyperPay createOrder:', err);
			const message = err.response?.data?.result?.description || err.message || 'Unknown error with HyperPay';
			const acquirerDown = err.isAxiosError && !err.response;

			// Persist failure classification: a genuine HyperPay reject (result present on
			// the error body) is ACQUIRER; our exceptions / network errors are OUR_END.
			const errResult = err.response?.data?.result;
			try {
				await Order.updateOne(
					{ _id: order._id },
					{
						failure_reason: normalizeFailure(
							errResult
								? {
									...classifyHyperpayFailure(errResult, FAILURE_STEPS.CREATE_ORDER),
									raw: { code: errResult.code || null, description: errResult.description || null },
								}
								: {
									source: FAILURE_SOURCES.OUR_END,
									code: String(err.response?.status || 'CREATE_ORDER_EXCEPTION'),
									message,
									step: FAILURE_STEPS.CREATE_ORDER,
									raw: null,
								}
						),
					}
				);
			} catch (_dbErr) {
				console.error('Failed to persist HyperPay createOrder failure_reason to DB:', _dbErr);
			}

			return {
				success: false,
				message,
				acquirer_down: acquirerDown || false,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					method: 'GET',
					errormsg: 'Create Order Failed',
				},
			};
		}
	}

	/**
	 * Creates a HyperPay Copy & Pay checkout session for Apple Pay.
	 * Used by the fast-checkout widget integration: the frontend calls this when the
	 * user taps the Apple Pay button (via wpwlOptions.createCheckout callback).
	 * HyperPay's widget then handles the entire Apple Pay flow — including merchant
	 * validation and token decryption — using HyperPay's own Apple Pay certificates.
	 *
	 * @param {string} reqId - Request ID for tracking.
	 * @param {object} order - The order document (must have _id, amount, curr_code).
	 * @param {object} credential - Contains { entityId, HYPERPAY_ACCESS_TOKEN, HYPERPAY_URL, PAYMENT_TYPE, TEST_MODE }.
	 * @returns {Promise<{checkoutId: string, widgetBaseUrl: string}>}
	 */
	async createCheckout(reqId, order, credential) {
		const entityId = credential.HYPERPAY_ENTITY_APPLEPAY || credential.entityId;
		const apiKey = credential.HYPERPAY_ACCESS_TOKEN;
		const baseUrl = credential.HYPERPAY_URL;
		const paymentType = credential.PAYMENT_TYPE || 'DB';
		const isTestMode = credential.testMode === true || credential.testMode === 'true';

		if (!entityId || !apiKey || !baseUrl) {
			throw new Error('Missing required HyperPay credentials: entityId, HYPERPAY_ACCESS_TOKEN, or HYPERPAY_URL');
		}

		const amount = (Number(order.amount) / 100).toFixed(2);
		const currency = (order.curr_code || '').toUpperCase();
		const shopperResultUrl = `${appUrl}/core/payment/response/${order._id}`;

		const payload = {
			entityId,
			amount,
			currency,
			paymentType,
			shopperResultUrl,
		};

		if (isTestMode) payload.testMode = 'EXTERNAL';

		const response = await axios.post(`${baseUrl}v1/checkouts`, payload, {
			headers: {
				'Content-Type': 'application/x-www-form-urlencoded',
				Authorization: `Bearer ${apiKey}`,
			},
			transformRequest: [
				(data) =>
					Object.keys(data)
						.map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(data[k])}`)
						.join('&'),
			],
			metadata: {
				reqId,
				order,
				name: AcqName.hyperpay,
				type: Type.seamless,
				steps: 'apple_pay_create_checkout',
			},
		});

		const checkoutId = response.data?.id;
		if (!checkoutId) {
			const desc = response.data?.result?.description || 'Unknown error';
			throw new Error(`HyperPay createCheckout failed: ${desc}`);
		}

		return { checkoutId, widgetBaseUrl: baseUrl };
	}

	/**
	 * Processes an Apple Pay payment via HyperPay (Path A — encrypted token passthrough).
	 * HyperPay decrypts the Apple Pay token using their Payment Processing Certificate.
	 * @param {string} reqId - Request ID for tracking.
	 * @param {object} order - The order document (MongoDB).
	 * @param {object} merchantInfo - Merchant details.
	 * @param {object} credential - Contains { entityId, HYPERPAY_ACCESS_TOKEN, HYPERPAY_URL, PAYMENT_TYPE, TEST_MODE }.
	 * @param {object} applePayData - { token: <PKPaymentToken>, cardNetwork: string, cardType: string }.
	 * @returns {Promise<object>} - { success, data } or error object.
	 */
	async createApplePayOrder(reqId, order, merchantInfo, credential, applePayData) {
		try {
			// HyperPay may provision a dedicated entity ID for Apple Pay (separate from the card entity ID).
			// Store it as APPLE_PAY_ENTITY_ID in the credential; fall back to the default entityId.
			const entityId = credential.HYPERPAY_ENTITY_APPLEPAY || credential.entityId;
			const apiKey = credential.HYPERPAY_ACCESS_TOKEN;
			const baseUrl = credential.HYPERPAY_URL;
			const paymentType = credential.PAYMENT_TYPE || 'DB';
			const isTestMode = credential.testMode === true || credential.testMode === 'true';

			if (!entityId || !apiKey || !baseUrl) {
				return {
					success: false,
					message: 'Missing required HyperPay credentials: entityId, apiKey, or baseUrl',
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Invalid HyperPay Configuration',
					},
				};
			}

			// Validate Apple Pay token
			if (!applePayData?.token) {
				return {
					success: false,
					message: 'Apple Pay payment token is required',
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Apple Pay Token Missing',
					},
				};
			}

			// Customer / billing details from order (same priority chain as createOrder)
			const pmDetails = order.payment_method_details || {};
			const submittedBilling = pmDetails.billing_address_details || {};
			const submittedCustomer = pmDetails.customer_info || {};
			const billingAddress = order.billing_details?.address || {};

			const customerEmail = submittedCustomer.email || order.billing_details?.email || order.customer_email || '';
			const customerPhone = submittedCustomer.phone || order.billing_details?.phone || order.customer_mobile || '';
			const customerFirstName = submittedCustomer.first_name || order.customer_first_name || '';
			const customerLastName = submittedCustomer.last_name || order.customer_last_name || '';

			const billingStreet = submittedBilling.street1 || billingAddress.line1 || order.billing_address || 'N/A';
			const billingCity = submittedBilling.city || billingAddress.city || order.billing_city || 'N/A';
			const billingState = submittedBilling.state || billingAddress.state || 'N/A';
			const billingCountry = submittedBilling.country || billingAddress.country || order.country_code || 'AE';
			const billingPost = submittedBilling.postcode || billingAddress.postal_code || '00000';

			const shopperResultUrl = `${appUrl}/core/payment/response/${order._id}`;

			// Build Apple Pay payload — Path A: send encrypted token as-is
			// HyperPay decrypts using their own Apple Payment Processing Certificate
			const paymentPayload = {
				entityId,
				amount: Number(order.amount).toFixed(2),
				currency: order.curr_code.toUpperCase(),
				paymentType,
				paymentBrand: 'APPLEPAY',
				merchantTransactionId: order.trans_id.toString(),
				shopperResultUrl,
				// applePay.paymentToken must be the paymentData object from the PKPaymentToken.
				// The frontend sends the full PKPaymentToken ({paymentData, paymentMethod, transactionIdentifier}).
				// HyperPay decrypts paymentData on their side using their Payment Processing Certificate (Path A).
				// We also fall back to using the raw token in case only paymentData was sent.
				'applePay.paymentToken': JSON.stringify(applePayData.token?.paymentData ?? applePayData.token),
				// Optional metadata from Apple Pay payment sheet
				...(applePayData.cardNetwork && { 'applePay.cardNetwork': applePayData.cardNetwork }),
				...(applePayData.cardType && { 'applePay.cardType': applePayData.cardType }),
				// Customer details (required for reporting and some risk checks)
				'customer.email': customerEmail,
				'customer.givenName': customerFirstName,
				'customer.surname': customerLastName,
				'customer.phone': customerPhone,
				'customer.mobile': customerPhone,
				// Billing details
				'billing.street1': billingStreet,
				'billing.city': billingCity,
				'billing.state': billingState,
				'billing.country': billingCountry,
				'billing.postcode': billingPost,
			};

			if (isTestMode) {
				paymentPayload.testMode = 'EXTERNAL';
			}

			const response = await axios.post(`${baseUrl}v1/payments`, paymentPayload, {
				headers: {
					'Content-Type': 'application/x-www-form-urlencoded',
					Authorization: `Bearer ${apiKey}`,
				},
				transformRequest: [
					(data) => {
						return Object.keys(data)
							.map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(data[key])}`)
							.join('&');
					},
				],
				metadata: {
					reqId,
					order,
					name: AcqName.hyperpay,
					type: Type.seamless,
					steps: 'apple_pay_create_order',
					evaluateResponse: (responseData) => {
						const resultCode = responseData?.result?.code;
						if (/^(000\.000\.|000\.100\.1|000\.[36]|000\.400\.[01])/.test(resultCode)) {
							return { customStatusCode: StepStatus.success };
						} else if (/^000\.200\./.test(resultCode)) {
							return { customStatusCode: StepStatus.pending || 'PENDING' };
						} else {
							return { customStatusCode: StepStatus.failed };
						}
					},
				},
			});

			const paymentData = response.data;
			console.log('HyperPay Apple Pay response', { reqId, paymentData });

			const resultCode = paymentData?.result?.code;
			const resultDescription = paymentData?.result?.description || '';

			if (!paymentData?.id) {
				return {
					success: false,
					message: resultDescription || `HyperPay Apple Pay failed: ${resultCode}`,
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Apple Pay Create Order Failed',
					},
				};
			}

			// Update order with payment transaction ID
			await Order.updateOne(
				{ _id: order._id },
				{
					acquirer_transaction_id: paymentData.id,
					temp_order_id: paymentData.id,
				}
			);

			const isSuccess = /^(000\.000\.|000\.100\.1|000\.[36]|000\.400\.[01])/.test(resultCode);
			const isPending = /^000\.200\./.test(resultCode);

			if (isSuccess) {
				return {
					success: true,
					orderCreated: true,
					data: {
						status_code: resultCode,
						acquirer_transaction_id: paymentData.id,
						payment_ref: paymentData.merchantTransactionId || order.trans_id,
						payment_type: 'APPLEPAY',
						payment_id: paymentData.id,
						message: resultDescription,
						raw_response: paymentData,
					},
					acquirer_type: AcqName.hyperpay + '_' + Type.seamless,
					acquirer_transaction_id: paymentData.id,
				};
			} else if (isPending && paymentData.redirect?.url) {
				// Async / 3DS redirect (rare for Apple Pay but handle gracefully)
				return {
					success: true,
					orderCreated: true,
					pending: true,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'POST_FORM_3DS',
						action_url: paymentData.redirect.url,
						form_fields: (paymentData.redirect.parameters || []).reduce((acc, p) => {
							acc[p.name] = p.value;
							return acc;
						}, {}),
						method: 'POST',
					},
					acquirer_transaction_id: paymentData.id,
				};
			} else {
				return {
					success: false,
					message: resultDescription || `Apple Pay payment declined: ${resultCode}`,
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Apple Pay Declined',
					},
				};
			}
		} catch (err) {
			console.error('Error in HyperPay createApplePayOrder:', err);
			const message = err.response?.data?.result?.description || err.message || 'Unknown error with HyperPay Apple Pay';
			const acquirerDown = err.isAxiosError && !err.response;

			return {
				success: false,
				message,
				acquirer_down: acquirerDown || false,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					method: 'GET',
					errormsg: 'Apple Pay Create Order Failed',
				},
			};
		}
	}

	/**
	 * Processes a Samsung Pay payment via HyperPay (Option A — encrypted token passthrough).
	 * HyperPay decrypts the Samsung Pay token server-side using the CSR configured on BIP.
	 * The merchant must use the dedicated Samsung Pay Entity ID (separate from the card entity ID).
	 *
	 * Flow:
	 *   1. Front-end collects the encrypted payment token from the Samsung Pay JS SDK.
	 *   2. Token is posted to the server inside order.payment_method_details.samsung_pay_token.
	 *   3. This method sends paymentBrand=SAMSUNGPAY + samsungPay.paymentToken to /v1/payments.
	 *   4. HyperPay decrypts the token and charges the underlying card (VISA/MASTER/MADA).
	 *   5. The final payment response paymentBrand will be the real card brand — NOT "SAMSUNGPAY".
	 *
	 * @param {string} reqId - Request ID for tracking.
	 * @param {object} order - The order document (MongoDB).
	 * @param {object} merchantInfo - Merchant details.
	 * @param {object} credential - Contains { entityId, HYPERPAY_ACCESS_TOKEN, HYPERPAY_URL, PAYMENT_TYPE, TEST_MODE }.
	 *                              NOTE: entityId must be the Samsung Pay-specific entity ID from HyperPay BIP.
	 * @param {object} samsungPayData - { token: <encrypted JSON object from Samsung Pay JS SDK> }.
	 * @returns {Promise<object>} - { success, data } or error object.
	 */
	async createSamsungPayOrder(reqId, order, merchantInfo, credential, samsungPayData) {
		try {
			const entityId = credential.entityId;
			const apiKey = credential.HYPERPAY_ACCESS_TOKEN;
			const baseUrl = credential.HYPERPAY_URL;
			const paymentType = credential.PAYMENT_TYPE || 'DB';
			const isTestMode = credential.testMode === true || credential.testMode === 'true';

			if (!entityId || !apiKey || !baseUrl) {
				return {
					success: false,
					message: 'Missing required HyperPay credentials: entityId, apiKey, or baseUrl',
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Invalid HyperPay Configuration',
					},
				};
			}

			// Validate Samsung Pay token
			if (!samsungPayData?.token) {
				return {
					success: false,
					message: 'Samsung Pay payment token is required',
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Samsung Pay Token Missing',
					},
				};
			}

			// Customer / billing details — same priority chain as createOrder
			const pmDetails = order.payment_method_details || {};
			const submittedBilling = pmDetails.billing_address_details || {};
			const submittedCustomer = pmDetails.customer_info || {};
			const billingAddress = order.billing_details?.address || {};

			const customerEmail = submittedCustomer.email || order.billing_details?.email || order.customer_email || '';
			const customerPhone = submittedCustomer.phone || order.billing_details?.phone || order.customer_mobile || '';
			const customerFirstName = submittedCustomer.first_name || order.customer_first_name || '';
			const customerLastName = submittedCustomer.last_name || order.customer_last_name || '';

			const billingStreet = submittedBilling.street1 || billingAddress.line1 || order.billing_address || 'N/A';
			const billingCity = submittedBilling.city || billingAddress.city || order.billing_city || 'N/A';
			const billingState = submittedBilling.state || billingAddress.state || 'N/A';
			const billingCountry = submittedBilling.country || billingAddress.country || order.country_code || 'AE';
			const billingPost = submittedBilling.postcode || billingAddress.postal_code || '00000';

			const shopperResultUrl = `${appUrl}/core/payment/response/${order._id}`;

			// samsungPay.paymentToken must be the raw encrypted JSON string from Samsung.
			// If the caller passed a parsed object, stringify it before sending.
			const samsungPayTokenStr =
				typeof samsungPayData.token === 'string' ? samsungPayData.token : JSON.stringify(samsungPayData.token);

			// Build Samsung Pay payload — Option A: send encrypted token as-is.
			// HyperPay decrypts using the CSR generated on BIP and uploaded to Samsung Developer portal.
			const paymentPayload = {
				entityId,
				amount: Number(order.amount).toFixed(2),
				currency: order.curr_code.toUpperCase(),
				paymentType,
				paymentBrand: 'SAMSUNGPAY',
				merchantTransactionId: order.trans_id.toString(),
				shopperResultUrl,
				// Samsung Pay encrypted token (3DS JSON object from Samsung Pay JS SDK)
				'samsungPay.paymentToken': samsungPayTokenStr,
				// Customer details
				'customer.email': customerEmail,
				'customer.givenName': customerFirstName,
				'customer.surname': customerLastName,
				'customer.phone': customerPhone,
				'customer.mobile': customerPhone,
				// Billing details (required for 3DS v2)
				'billing.street1': billingStreet,
				'billing.city': billingCity,
				'billing.state': billingState,
				'billing.country': billingCountry,
				'billing.postcode': billingPost,
			};

			if (isTestMode) {
				paymentPayload.testMode = 'EXTERNAL';
			}

			const response = await axios.post(`${baseUrl}v1/payments`, paymentPayload, {
				headers: {
					'Content-Type': 'application/x-www-form-urlencoded',
					Authorization: `Bearer ${apiKey}`,
				},
				transformRequest: [
					(data) => {
						return Object.keys(data)
							.map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(data[key])}`)
							.join('&');
					},
				],
				metadata: {
					reqId,
					order,
					name: AcqName.hyperpay,
					type: Type.seamless,
					steps: 'samsung_pay_create_order',
					evaluateResponse: (responseData) => {
						const resultCode = responseData?.result?.code;
						if (/^(000\.000\.|000\.100\.1|000\.[36]|000\.400\.[01])/.test(resultCode)) {
							return { customStatusCode: StepStatus.success };
						} else if (/^000\.200\./.test(resultCode)) {
							return { customStatusCode: StepStatus.pending || 'PENDING' };
						} else {
							return { customStatusCode: StepStatus.failed };
						}
					},
				},
			});

			const paymentData = response.data;
			console.log('HyperPay Samsung Pay response', { reqId, paymentData });

			const resultCode = paymentData?.result?.code;
			const resultDescription = paymentData?.result?.description || '';

			if (!paymentData?.id) {
				return {
					success: false,
					message: resultDescription || `HyperPay Samsung Pay failed: ${resultCode}`,
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Samsung Pay Create Order Failed',
					},
				};
			}

			// Update order with payment transaction ID
			await Order.updateOne(
				{ _id: order._id },
				{
					acquirer_transaction_id: paymentData.id,
					temp_order_id: paymentData.id,
				}
			);

			const isSuccess = /^(000\.000\.|000\.100\.1|000\.[36]|000\.400\.[01])/.test(resultCode);
			// 000.200.xxx = async redirect (3DS challenge — rare for Samsung Pay but handled gracefully)
			const isPending = /^000\.200\./.test(resultCode);

			if (isSuccess) {
				// Note: paymentData.paymentBrand here will be the underlying card brand (VISA/MASTER/MADA),
				// NOT "SAMSUNGPAY" — this is expected behaviour per HyperPay Samsung Pay documentation.
				return {
					success: true,
					orderCreated: true,
					data: {
						status_code: resultCode,
						acquirer_transaction_id: paymentData.id,
						payment_ref: paymentData.merchantTransactionId || order.trans_id,
						payment_type: 'SAMSUNGPAY',
						payment_id: paymentData.id,
						message: resultDescription,
						raw_response: paymentData,
					},
					acquirer_type: AcqName.hyperpay + '_' + Type.seamless,
					acquirer_transaction_id: paymentData.id,
				};
			} else if (isPending && paymentData.redirect?.url) {
				// Async / 3DS redirect — redirect shopper to issuer challenge page
				return {
					success: true,
					orderCreated: true,
					pending: true,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'POST_FORM_3DS',
						action_url: paymentData.redirect.url,
						form_fields: (paymentData.redirect.parameters || []).reduce((acc, p) => {
							acc[p.name] = p.value;
							return acc;
						}, {}),
						method: 'POST',
					},
					acquirer_transaction_id: paymentData.id,
				};
			} else {
				return {
					success: false,
					message: resultDescription || `Samsung Pay payment declined: ${resultCode}`,
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Samsung Pay Declined',
					},
				};
			}
		} catch (err) {
			console.error('Error in HyperPay createSamsungPayOrder:', err);
			const message =
				err.response?.data?.result?.description || err.message || 'Unknown error with HyperPay Samsung Pay';
			const acquirerDown = err.isAxiosError && !err.response;

			return {
				success: false,
				message,
				acquirer_down: acquirerDown || false,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					method: 'GET',
					errormsg: 'Samsung Pay Create Order Failed',
				},
			};
		}
	}

	/**
	 * Checks payment status for a given HyperPay transaction.
	 * @param {string} reqId - Request ID for tracking.
	 * @param {object} order - Should include acquirer_transaction_id.
	 * @param {object} credential - Authentication details.
	 * @param {object} req - Request object containing HyperPay redirect parameters.
	 * @returns {Promise<object>} - { success, data } or { success: false, message }.
	 */
	async statusCheck(reqId, order, credential, _req) {
		try {
			// Map credentials — support common key name variants stored in DB
			const entityId = credential.entityId || credential.entity_id || credential.ENTITY_ID;
			const apiKey =
				credential.HYPERPAY_ACCESS_TOKEN ||
				credential.access_token ||
				credential.ACCESS_TOKEN ||
				credential.apiKey ||
				credential.api_key;
			const baseUrl = credential.HYPERPAY_URL || credential.base_url || credential.BASE_URL || credential.url;

			// Per HyperPay docs: shopper is redirected back with ?resourcePath=/v1/payments/{id}
			// Extract payment ID from resourcePath if available, else fall back to stored transaction ID
			let transactionId = order.acquirer_transaction_id;
			if (_req?.query?.resourcePath) {
				console.log('Extracting transaction ID from HyperPay resourcePath', { resourcePath: _req.query.resourcePath });
				// resourcePath = /v1/payments/{id}
				const parts = _req.query.resourcePath.split('/');
				const idFromResource = parts[parts.length - 1];
				if (idFromResource) transactionId = idFromResource;
			}

			if (!transactionId) {
				return {
					success: false,
					message: 'HyperPay transaction ID not found in order',
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Transaction ID Missing',
					},
				};
			}

			const statusUrl = `${baseUrl}v1/payments/${transactionId}`;

			const { data: resp } = await axios.get(statusUrl, {
				params: { entityId },
				headers: {
					Authorization: `Bearer ${apiKey}`,
					'Content-Type': 'application/x-www-form-urlencoded',
				},
				metadata: {
					reqId,
					order,
					name: AcqName.hyperpay,
					type: Type.seamless, // fixed: was Type.nonseamless
					steps: Steps.statusCheck,
					evaluateResponse: (responseData) => {
						if (!responseData?.result) {
							return { customStatusCode: StepStatus.STATUS_FAIL };
						} else if (!responseData?.id) {
							return { customStatusCode: StepStatus.TRANSACTION_ID_MISSING };
						} else {
							const resultCode = responseData.result.code;
							if (/^(000\.000\.|000\.100\.1|000\.[36]|000\.400\.[01])/.test(resultCode)) {
								return { customStatusCode: StepStatus.STATUS_SUCCESS };
							} else {
								return { customStatusCode: StepStatus.STATUS_FAIL };
							}
						}
					},
				},
			});

			if (resp?.result?.parameterErrors) {
				await extraLogger(reqId, order, resp.result.parameterErrors, 'HYPERPAY_PARAMETER_ERRORS');
			}

			if (!(resp?.result && resp?.id)) {
				return {
					success: false,
					message: 'Status check failed: Missing result or transaction ID in response.',
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'HyperPay Status Check Failed: Invalid response.',
					},
				};
			}

			const resultCode = resp.result.code;
			const resultDescription = resp.result.description || 'Payment status retrieved';

			// Update stored transaction ID if it differs (e.g. resolved from resourcePath)
			if (resp.id && resp.id !== order.acquirer_transaction_id) {
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: resp.id });
			}

			const isSuccess = /^(000\.000\.|000\.100\.1|000\.[36]|000\.400\.[01])/.test(resultCode);
			// Acquirer-wise failure classification: only for terminal rejected codes.
			// Pending codes (000.200.*) never produce failure_* fields so the generic
			// layer's clear-on-success behaviour is preserved.
			const isPending = /^000\.200\./.test(resultCode);
			let failureDetails = {};
			if (!isSuccess && !isPending) {
				failureDetails = toStatusFailureFields(classifyHyperpayFailure(resp.result));
			}

			const responseData = {
				status_code: resultCode,
				acquirer_transaction_id: resp.id,
				payment_ref: resp.merchantTransactionId || order.trans_id,
				payment_type: resp.paymentBrand || resp.paymentType || '',
				payment_id: resp.id,
				message: resultDescription,
				raw_response: resp,
				...failureDetails,
			};

			return { success: isSuccess, data: responseData };
		} catch (err) {
			console.error('HyperPay: Error in statusCheck:', err);

			const message =
				err.response?.data?.result?.description || err.message || 'Unknown error with HyperPay status check';
			const acquirerDown = err.isAxiosError && !err.response;

			return {
				success: false,
				message,
				acquirer_down: acquirerDown || false,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					method: 'GET',
					errormsg: 'HyperPay Status Check Failed',
				},
			};
		}
	}

	/**
	 * Detects card brand from card number BIN ranges.
	 * @param {string} cardNumber - Card number digits only.
	 * @param {string} cardType - Optional card type hint from the front-end.
	 * @returns {string} HyperPay paymentBrand value.
	 */
	_detectCardBrand(cardNumber, cardType) {
		if (cardType) {
			const normalized = cardType.toUpperCase().trim();
			const brandMap = {
				// Standard brands
				VISA: 'VISA',
				MASTER: 'MASTER',
				MASTERCARD: 'MASTER',
				AMEX: 'AMEX',
				'AMERICAN EXPRESS': 'AMEX',
				DISCOVER: 'DISCOVER',
				MADA: 'MADA',
				// Debit sub-brands (UAE/Saudi/international)
				JAYWAN: 'JAYWAN',
				VISADEBIT: 'VISADEBIT',
				MASTERDEBIT: 'MASTERDEBIT',
				VISAELECTRON: 'VISAELECTRON',
				MAESTRO: 'MAESTRO',
			};
			if (brandMap[normalized]) return brandMap[normalized];
		}

		if (!cardNumber) return 'VISA';

		// Authoritative MADA BINs – sourced from Saudi Payments authority (blackBins.txt)
		const madaBins6 = new Set([
			'588845',
			'440647',
			'440795',
			'446404',
			'457865',
			'968208',
			'588846',
			'493428',
			'539931',
			'558848',
			'557606',
			'968210',
			'636120',
			'417633',
			'468540',
			'468541',
			'468542',
			'468543',
			'968201',
			'446393',
			'409201',
			'458456',
			'484783',
			'968205',
			'462220',
			'455708',
			'588848',
			'455036',
			'968203',
			'486094',
			'486095',
			'486096',
			'504300',
			'440533',
			'489318',
			'489319',
			'445564',
			'968211',
			'401757',
			'410685',
			'406996',
			'432328',
			'428671',
			'428672',
			'428673',
			'968206',
			'446672',
			'543357',
			'434107',
			'407197',
			'407395',
			'412565',
			'431361',
			'604906',
			'521076',
			'588850',
			'968202',
			'529415',
			'535825',
			'543085',
			'524130',
			'554180',
			'549760',
			'588849',
			'968209',
			'524514',
			'529741',
			'537767',
			'535989',
			'536023',
			'513213',
			'520058',
			'585265',
			'588983',
			'588982',
			'589005',
			'508160',
			'531095',
			'530906',
			'532013',
			'605141',
			'968204',
			'422817',
			'422818',
			'422819',
			'428331',
			'483010',
			'483011',
			'483012',
			'589206',
			'968207',
			'419593',
			'439954',
			'530060',
			'531196',
		]);
		const madaBins8 = new Set([
			'45488707',
			'40177800',
			'49098000',
			'40545400',
			'49098001',
			'40719700',
			'40739500',
			'53973776',
			'52166100',
			'22402030',
			'22337902',
			'22337986',
			'45501701',
		]);
		if (cardNumber.length >= 8 && madaBins8.has(cardNumber.substring(0, 8))) return 'MADA';
		if (cardNumber.length >= 6 && madaBins6.has(cardNumber.substring(0, 6))) return 'MADA';

		// JAYWAN — UAE local debit network (issued by Al-Etihad, BIN prefix 6690)
		// Must be checked before DISCOVER to avoid the 6xxx fallthrough.
		if (/^6690/.test(cardNumber)) return 'JAYWAN';

		// Visa Electron — specific BIN ranges (subset of Visa IIN space)
		// Check before generic Visa so these don't get labelled VISA.
		if (/^(?:4026|417500|4508|4844|4913|4917)/.test(cardNumber)) return 'VISAELECTRON';

		// Maestro — before generic Mastercard
		if (/^(?:6304|6759|6761|6762|6763)/.test(cardNumber)) return 'MAESTRO';

		if (/^4/.test(cardNumber)) return 'VISA';
		if (/^(5[1-5]|2[2-7])/.test(cardNumber)) return 'MASTER';
		if (/^3[47]/.test(cardNumber)) return 'AMEX';
		if (/^6(?:011|5)/.test(cardNumber)) return 'DISCOVER';

		return 'VISA'; // fallback
	}

	async refund(reqId, order, acquirer_info, refundAmount) {
		const apiKey = acquirer_info.HYPERPAY_ACCESS_TOKEN;
		const baseUrl = acquirer_info.HYPERPAY_URL;
		const entityId = acquirer_info.entityId;

		// Only block if transaction ID is completely missing
		if (!order.acquirer_transaction_id) {
			return {
				success: false,
				message: 'HyperPay Refund ID not found in order',
				acquirer_down: false,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					method: 'GET',
					errormsg: 'Transaction ID Missing',
				},
			};
		}

		try {
			// fixed: Type.seamless (was Type.nonseamless)
			refundAmount = convertRefundAmount(refundAmount, AcqName.hyperpay, Type.seamless);

			const formattedAmount = Number(refundAmount).toFixed(2);

			const refundUrl = `${baseUrl}v1/payments/${order.acquirer_transaction_id}`;

			const payload = {
				entityId,
				amount: formattedAmount,
				paymentType: 'RF',
				currency: order.curr_code.toUpperCase(),
			};

			const { data: resp } = await axios.post(refundUrl, payload, {
				headers: {
					'Content-Type': 'application/x-www-form-urlencoded',
					Authorization: `Bearer ${apiKey}`,
				},
				transformRequest: [
					(data) => {
						return Object.keys(data)
							.map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(data[key])}`)
							.join('&');
					},
				],
				metadata: {
					reqId,
					order,
					name: AcqName.hyperpay,
					type: Type.seamless, // fixed: was Type.nonseamless
					steps: Steps.refundOrder,
					evaluateResponse: (responseData) => {
						if (!responseData?.result) {
							return { customStatusCode: StepStatus.REFUND_FAIL };
						}
						const resultCode = responseData.result.code;
						// Same success patterns used elsewhere in this client
						if (/^(000\.000\.|000\.100\.1|000\.[36]|000\.400\.[01])/.test(resultCode)) {
							return { customStatusCode: StepStatus.REFUND_CREATED };
						}
						return { customStatusCode: StepStatus.REFUND_FAILED };
					},
				},
			});

			if (resp?.result?.parameterErrors) {
				await extraLogger(reqId, order, resp.result.parameterErrors, 'HYPERPAY_REFUND_PARAMETER_ERRORS');
			}

			let status_code = 'REFUND_FAILED';
			const resultCode = resp?.result?.code || '';
			if (resultCode) {
				const isSuccess = /^(000\.000\.|000\.100\.1|000\.[36]|000\.400\.[01])/.test(resultCode);
				if (isSuccess) {
					status_code = 'REFUNDED';
				}
			}

			return {
				success: true,
				status_code,
				payment_ref: resp?.id || order.trans_id, // fixed: refund txn id (was referencedId)
				payment_id: order.trans_id,
				raw_response: resp,
				payment_gateway_response: {
					supplier_id: resp?.referencedId || '', // original payment id referenced by refund
					sub_supplier_id: '',
					created: resp?.timestamp || '',
				},
			};
		} catch (err) {
			console.error('HyperPay: Error in refund:', err.response?.data?.result || err.message || err);

			const message = err.response?.data?.result?.description || err.message || 'Unknown error with HyperPay refund';
			const acquirerDown = err.isAxiosError && !err.response;

			return {
				success: false,
				message,
				acquirer_down: acquirerDown || false,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					method: 'GET',
					errormsg: 'HyperPay Refund Failed',
				},
			};
		}
	}

	async webhook(webhookData) {
		const acquirerName = `${AcqName.hyperpay}_${Type.seamless}`;
		try {
			const normalized = await this.#normalizeBody(webhookData);
			if (!normalized.success) {
				return normalized.payload;
			}
			const body = normalized.payload;

			// Encrypted body received but we cannot decrypt it:
			//   NO_KEY    → HYPERPAY_WEBHOOK_ENC_KEY env var not set
			//   NO_HEADERS → key is set but X-Initialization-Vector / X-Authentication-Tag
			//                headers were not forwarded into the request body
			// In both cases we ACK with 200 (prevents HyperPay from retrying forever)
			// and log a clear warning so the operator knows what is missing.
			if (normalized.cannotDecrypt) {
				console.warn(
					`HyperPay webhook: cannotDecrypt reason=${normalized.reason}. Returning isTestWebhook=true to ACK.`
				);
				return {
					success: true,
					isTestWebhook: true,
					message:
						normalized.reason === 'NO_KEY'
							? 'Encrypted HyperPay webhook acknowledged — set HYPERPAY_WEBHOOK_ENC_KEY to enable processing'
							: 'Encrypted HyperPay webhook acknowledged — forward X-Initialization-Vector and X-Authentication-Tag headers into the request body to enable decryption',
					raw_response: webhookData,
					acqName: acquirerName,
				};
			}

			// Optional signature verification (HMAC-SHA256 of sorted key/value pairs)
			// Prefer secret injected from merchant DB record; fall back to env var
			const secret = webhookData?.WEBHOOK_SECRET || process.env.HYPERPAY_WEBHOOK_SECRET;
			const signature = body.signature || body['x-opp-signature'] || body['X-OPP-Signature'];
			if (secret && signature) {
				const isValid = this.#verifySignature(body, signature, secret);
				if (!isValid) {
					return {
						success: false,
						message: 'Invalid HyperPay webhook signature',
						error: 'INVALID_SIGNATURE',
						raw_response: webhookData,
						acqName: acquirerName,
					};
				}
			}

			// HyperPay sends a one-time probe to verify the endpoint is reachable.
			// The decrypted payload has type="test" / action="webhook activation" and
			// carries no payment identifiers — acknowledge it immediately with 200.
			if (body?.type === 'test' || body?.action === 'webhook activation') {
				return {
					success: true,
					isTestWebhook: true,
					message: 'HyperPay webhook activation acknowledged',
					raw_response: body,
					acqName: acquirerName,
				};
			}

			// HyperPay wraps the decrypted payment notification in { type: "PAYMENT", payload: { ... } }.
			// Unwrap to access the actual payment fields directly.
			const data = body?.type === 'PAYMENT' && body?.payload && typeof body.payload === 'object' ? body.payload : body;

			const merchantTransactionId = data.merchantTransactionId || data.merchantInvoiceId || data.id || data.checkoutId;
			const paymentId = data.id || data.resourcePath || data.checkoutId;
			const resultCode = data?.result?.code || '';
			const resultDescription = data?.result?.description || '';
			const notificationType = data.notificationType || '';

			// Map HyperPay result codes to internal status buckets
			let status_code = 'PENDING';
			if (/^(000\.000\.|000\.100\.1|000\.[36]|000\.400\.[01])/.test(resultCode)) {
				status_code = 'CAPTURED';
			} else if (/^000\.200\./.test(resultCode) || /^800\./.test(resultCode)) {
				status_code = 'PENDING';
			} else if (/^000\.400\.020/.test(resultCode) || /^000\.400\.030/.test(resultCode) || notificationType === 'RF') {
				status_code = 'REFUNDED';
			} else if (resultCode) {
				status_code = 'FAIL';
			}

			const searchConditions = [];
			if (merchantTransactionId) {
				searchConditions.push({ trans_id: merchantTransactionId });
				searchConditions.push({ acquirer_transaction_id: merchantTransactionId });
				searchConditions.push({ temp_order_id: merchantTransactionId });
				if (mongoose.Types.ObjectId.isValid(merchantTransactionId)) {
					searchConditions.push({ _id: merchantTransactionId });
				}
			}
			if (paymentId) {
				searchConditions.push({ acquirer_transaction_id: paymentId });
				searchConditions.push({ temp_order_id: paymentId });
			}

			if (!searchConditions.length) {
				return {
					success: false,
					message: 'HyperPay webhook missing identifiers',
					error: 'MISSING_TRANSACTION_REFERENCE',
					raw_response: webhookData,
					acqName: acquirerName,
				};
			}

			const order = await Order.findOne({ $or: searchConditions }).lean();

			await extraLogger(
				'hyperpay-webhook-decrypt',
				{
					trans_id: order?.trans_id || null,
					amount: data.amount || null,
					curr_code: data.currency || null,
				},
				{
					resolved: !!order,
					payflow_trans_id: order?.trans_id || null,
					hyperpay_merchantTransactionId: merchantTransactionId,
					hyperpay_payment_id: paymentId,
					mapped_status: status_code,
				},
				'HYPERPAY_ORDER_RESOLVED'
			);

			if (!order) {
				return {
					success: false,
					message: 'Order not found for HyperPay webhook',
					error: 'ORDER_NOT_FOUND',
					raw_response: webhookData,
					acqName: acquirerName,
				};
			}

			// Persist status inline — but guard against backward status transitions.
			// E.g. if order is already REFUNDED, do NOT overwrite with CAPTURED from a delayed webhook.
			const { isValidStatusUpdate } = require('../../../../../shared/utils/common.js');
			const updateData = {};
			if (paymentId && order.acquirer_transaction_id !== paymentId) {
				updateData.acquirer_transaction_id = paymentId;
			}
			// Acquirer-wise failure classification for rejected payments (additive —
			// the status mapping above is unchanged; gated on the FAIL bucket only).
			let webhookFailureDetails = {};
			if (status_code === 'FAIL') {
				const failureInput = classifyHyperpayFailure(data?.result);
				updateData.failure_reason = normalizeFailure({
					...failureInput,
					raw: {
						code: resultCode || null,
						description: resultDescription || null,
						notificationType: notificationType || null,
					},
				});
				webhookFailureDetails = toStatusFailureFields(failureInput);
			}
			// const updatedOrder = await Order.findOneAndUpdate({ _id: order._id }, updateData, {
			// 	new: true,
			// 	lean: true,
			// });
			if (isValidStatusUpdate(order.status, status_code)) {
				updateData.status = status_code;
			}

			let updatedOrder = order;
			if (Object.keys(updateData).length > 0) {
				updatedOrder = await Order.findOneAndUpdate({ _id: order._id }, updateData, {
					new: true,
					lean: true,
				});
			}

			return {
				success: true,
				order: updatedOrder,
				status_code,
				amount: data.amount || updatedOrder.amount,
				currency: data.currency || updatedOrder.curr_code,
				transaction_id: updatedOrder.trans_id,
				pay_id: paymentId || merchantTransactionId || updatedOrder.acquirer_transaction_id,
				payment_ref: merchantTransactionId || updatedOrder.trans_id,
				message: resultDescription || 'HyperPay webhook processed',
				raw_response: data,
				req_body: data,
				acqName: acquirerName,
				event: notificationType || resultCode,
				...webhookFailureDetails,
			};
		} catch (error) {
			console.error('Error in HyperPay webhook response:', error);
			return {
				success: false,
				message: 'Error processing HyperPay webhook',
				error: error.message || 'Unknown error',
				raw_response: webhookData,
				acqName: acquirerName,
			};
		}
	}

	async #normalizeBody(webhookData) {
		try {
			// Try decryption first (handles encryptedBody field)
			const decrypted = await this.#tryDecrypt(webhookData);
			if (decrypted) {
				// Propagate inability-to-decrypt flags up to webhook() for graceful handling
				if (decrypted.noDecryptionKey || decrypted.noDecryptionHeaders) {
					return {
						success: true,
						payload: decrypted.payload,
						cannotDecrypt: true,
						reason: decrypted.noDecryptionKey ? 'NO_KEY' : 'NO_HEADERS',
					};
				}
				return decrypted;
			}

			if (!webhookData) {
				return { success: true, payload: {} };
			}

			// Handle already-parsed objects
			if (typeof webhookData === 'object') {
				return { success: true, payload: webhookData };
			}

			// Handle URL-encoded or raw string bodies
			if (typeof webhookData === 'string') {
				// Try JSON first
				try {
					return { success: true, payload: JSON.parse(webhookData) };
				} catch (_) {
					// If it looks like pure hex and headers have IV/AuthTag, let decrypt handle it (already attempted above)
					if (/^[0-9a-fA-F]+$/.test(webhookData)) {
						return { success: true, payload: webhookData };
					}
					// Fallback to URL-encoded parsing
					return { success: true, payload: qs.parse(webhookData) };
				}
			}

			return { success: true, payload: webhookData };
		} catch (err) {
			return {
				success: false,
				payload: {
					success: false,
					message: 'Failed to parse HyperPay webhook payload',
					error: err.message || 'PARSE_ERROR',
					raw_response: webhookData,
					acqName: `${AcqName.hyperpay}_${Type.seamless}`,
				},
			};
		}
	}

	#verifySignature(body, signature, secret) {
		try {
			// Remove signature fields before signing
			const sanitized = { ...body };
			delete sanitized.signature;
			delete sanitized['x-opp-signature'];
			delete sanitized['X-OPP-Signature'];

			// Flatten top-level keys, sort alphabetically, and concatenate key=value
			const keys = Object.keys(sanitized).sort();
			const signingString = keys
				.filter((k) => sanitized[k] !== undefined && sanitized[k] !== null)
				.map((k) => `${k}=${sanitized[k]}`)
				.join('');

			const computed = crypto.createHmac('sha256', secret).update(signingString).digest('hex');
			return computed.toLowerCase() === String(signature).toLowerCase();
		} catch (err) {
			console.error('HyperPay signature verification error:', err);
			return false;
		}
	}

	async #tryDecrypt(webhookData) {
		try {
			// Detect any encrypted body field regardless of key name
			const encryptedBody =
				(webhookData && webhookData.encryptedBody) ||
				(webhookData && webhookData.encrypted_body) ||
				(webhookData && webhookData.cipherText) ||
				(typeof webhookData === 'string' && /^[0-9a-fA-F]+$/.test(webhookData) ? webhookData : null);

			if (!encryptedBody) {
				// No encrypted content at all — let normalizeBody handle it as plain JSON
				return null;
			}

			// Read IV / auth tag — HyperPay sends them as HTTP headers.
			// The controller is expected to forward them into the body object under
			// the standard header names so the client can read them here.
			const ivHex =
				webhookData?.['x-initialization-vector'] ||
				webhookData?.['X-Initialization-Vector'] ||
				webhookData?.initializationVector ||
				webhookData?.iv;
			const authTagHex =
				webhookData?.['x-authentication-tag'] ||
				webhookData?.['X-Authentication-Tag'] ||
				webhookData?.authenticationTag ||
				webhookData?.authTag;

			// Key is configured but IV / auth-tag headers were not forwarded to the body
			if (!ivHex || !authTagHex) {
				await extraLogger(
					'hyperpay-webhook-decrypt',
					{},
					{
						reason: 'X-Initialization-Vector or X-Authentication-Tag header missing',
						ivPresent: !!ivHex,
						authTagPresent: !!authTagHex,
					},
					'HYPERPAY_DECRYPT_NO_HEADERS'
				);
				return { success: true, payload: {}, noDecryptionHeaders: true };
			}

			// ── Multi-key path ────────────────────────────────────────────────────────
			// service.js injects WEBHOOK_DEC_KEYS (array of { key, secret }) collected
			// from all merchants that have a HyperPay acquirer configured.
			// Try each key sequentially (crypto is synchronous); return on first hit.
			const multiKeys = webhookData?.WEBHOOK_DEC_KEYS;
			if (Array.isArray(multiKeys) && multiKeys.length > 0) {
				await extraLogger(
					'hyperpay-webhook-decrypt',
					{},
					{
						keyCount: multiKeys.length,
						ivPresent: !!ivHex,
						authTagPresent: !!authTagHex,
						encryptedBodyLength: encryptedBody?.length,
					},
					'HYPERPAY_DECRYPT_ATTEMPT'
				);

				let lastError = null;
				for (let i = 0; i < multiKeys.length; i++) {
					const { key: candidateKey, secret: candidateSecret } = multiKeys[i];
					try {
						const plaintext = this.#decryptAesGcm(candidateKey, ivHex, authTagHex, encryptedBody);
						let payload = plaintext;
						if (typeof plaintext === 'string') {
							try {
								payload = JSON.parse(plaintext);
							} catch (_) {
								// keep raw string
							}
						}
						// Inject the matching secret so signature verification downstream works
						if (candidateSecret && !webhookData.WEBHOOK_SECRET) {
							webhookData.WEBHOOK_SECRET = candidateSecret;
						}
						await extraLogger(
							'hyperpay-webhook-decrypt',
							{},
							{ keyIndex: i, keySource: 'MULTI_MERCHANT_DB', decryptedPayload: payload },
							'HYPERPAY_DECRYPT_SUCCESS'
						);
						return { success: true, payload };
					} catch (keyErr) {
						lastError = keyErr;
						// This key didn't work — try next silently
					}
				}

				// All keys tried — none succeeded
				await extraLogger(
					'hyperpay-webhook-decrypt',
					{},
					{ reason: 'All candidate keys failed', keyCount: multiKeys.length, lastError: lastError?.message },
					'HYPERPAY_DECRYPT_ALL_KEYS_FAILED'
				);
				return { success: false, payload: {}, allKeysFailed: true };
			}

			// No keys were collected from DB at all
			await extraLogger(
				'hyperpay-webhook-decrypt',
				{},
				{ reason: 'No WEBHOOK_DEC_KEYS found in acquirer credentials' },
				'HYPERPAY_DECRYPT_NO_KEY'
			);
			return { success: true, payload: {}, noDecryptionKey: true };
		} catch (err) {
			console.error('HyperPay webhook decryption failed:', err);
			await extraLogger(
				'hyperpay-webhook-decrypt',
				{},
				{
					error: err.message,
					stack: err.stack,
				},
				'HYPERPAY_DECRYPT_FAILED'
			);
			return {
				success: false,
				payload: {
					success: false,
					message: 'Failed to decrypt HyperPay webhook payload',
					error: err.message || 'DECRYPT_ERROR',
					raw_response: webhookData,
					acqName: `${AcqName.hyperpay}_${Type.seamless}`,
				},
			};
		}
	}

	#decryptAesGcm(keyHex, ivHex, authTagHex, cipherHex) {
		const key = Buffer.from(keyHex, 'hex');
		const iv = Buffer.from(ivHex, 'hex');
		const authTag = Buffer.from(authTagHex, 'hex');
		const cipherText = Buffer.from(cipherHex, 'hex');

		if (key.length !== 32) {
			throw new Error('Invalid HyperPay webhook key length; expected 32 bytes');
		}

		const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
		decipher.setAuthTag(authTag);
		const decrypted = Buffer.concat([decipher.update(cipherText), decipher.final()]);
		return decrypted.toString('utf8');
	}
}

module.exports = { HyperpaySeamlessClient };
