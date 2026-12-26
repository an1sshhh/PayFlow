const crypto = require('crypto');

const mongoose = require('mongoose');
const qs = require('qs');

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { extraLogger } = require('../../../../../shared/utils/logger.js');
const { StepStatus } = require('../../../../../types/stepStatus.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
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

class HyperpayNonSeamlessClient extends IAcquirerClient {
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
			const configuredBrands = credential.BRANDS || '';
			const paymentType = credential.PAYMENT_TYPE || 'DB'; // 'DB' for Debit (immediate payment)
			const integrity = credential.INTEGRITY || 'true'; // 'true' for widget security
			const currCode = (order.curr_code || order.currency || 'AED').toUpperCase();
			const countryCode = (order.country_code || 'AE').toUpperCase();

			// Apple Pay Copy and Pay enablement:
			// - Use existing BRANDS as-is when it already contains APPLEPAY/APPLEPAYTKN.
			// - Otherwise auto-append APPLEPAY only when Apple Pay appears configured on credentials.
			const applePayConfigured = Boolean(
				credential.APPLE_PAY_MERCHANT_ID ||
				credential.HYPERPAY_ENTITY_APPLEPAY ||
				credential.APPLEPAY_ENABLED ||
				credential.APPLE_PAY_ENABLED
			);
			const hasApplePayBrand = /(^|\s)(APPLEPAY|APPLEPAYTKN)(\s|$)/i.test(configuredBrands);
			const brands = [configuredBrands, applePayConfigured && !hasApplePayBrand ? 'APPLEPAY' : '']
				.join(' ')
				.trim()
				.replace(/\s+/g, ' ');

			const applePaySupportedNetworks = currCode === 'SAR' ? ['masterCard', 'visa', 'mada'] : ['masterCard', 'visa'];
			const applePayOptions = {
				displayName: merchantInfo?.name || merchantInfo?.business_name || 'MyStore',
				total: { label: merchantInfo?.name || merchantInfo?.business_name || 'COMPANY, INC.' },
				supportedNetworks: applePaySupportedNetworks,
				supportedCountries: [countryCode],
			};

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

			// Prepare checkout request payload
			const checkoutPayload = {
				entityId: entityId,
				amount: Number(order.amount).toFixed(2),
				currency: currCode,
				paymentType, // Debit (immediate payment)
				integrity, // Required for widget security
				merchantTransactionId: order.trans_id.toString(), // Convert ObjectId to string
			};

			// Ensure API key doesn't already have "Bearer" prefix
			// const cleanApiKey = apiKey.startsWith('Bearer ') ? apiKey.substring(7) : apiKey;
			const cleanApiKey = apiKey;

			const response = await axios.post(`${baseUrl}v1/checkouts`, checkoutPayload, {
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
					type: Type.nonseamless,
					steps: Steps.createOrder,
					evaluateResponse: (responseData) => {
						const resultCode = responseData?.result?.code;
						// Success pattern for checkout creation: 000.200.100
						if (resultCode === '000.200.100') {
							return {
								customStatusCode: StepStatus.success,
							};
						} else {
							return {
								customStatusCode: StepStatus.failed,
							};
						}
					},
				},
			});

			const checkoutData = response.data;
			// Check if checkout creation was successful
			const resultCode = checkoutData?.result?.code;

			// For checkout creation, expect 000.200.100 (successfully created checkout)
			if (resultCode !== '000.200.100') {
				// Persist acquirer-wise failure classification (additive — status flow unchanged).
				try {
					await Order.updateOne(
						{ _id: order._id },
						{
							failure_reason: normalizeFailure({
								...classifyHyperpayFailure(checkoutData?.result, FAILURE_STEPS.CREATE_ORDER),
								raw: {
									code: checkoutData?.result?.code || null,
									description: checkoutData?.result?.description || null,
								},
							}),
						}
					);
				} catch (_dbErr) {
					console.error('Failed to persist HyperPay createOrder failure_reason to DB:', _dbErr);
				}
				return {
					success: false,
					message: checkoutData.result?.description || `Failed to create HyperPay checkout: ${resultCode}`,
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

			if (!checkoutData.id || !checkoutData.integrity) {
				// Acquirer said success but the response is unusable — classify as OUR_END
				// (no acquirer error body to attribute the failure to).
				try {
					await Order.updateOne(
						{ _id: order._id },
						{
							failure_reason: normalizeFailure({
								source: FAILURE_SOURCES.OUR_END,
								code: 'INVALID_CREATE_ORDER_RESPONSE',
								message: 'Invalid response from HyperPay: missing checkout ID or integrity',
								step: FAILURE_STEPS.CREATE_ORDER,
								raw: { code: checkoutData?.result?.code || null },
							}),
						}
					);
				} catch (_dbErr) {
					console.error('Failed to persist HyperPay createOrder failure_reason to DB:', _dbErr);
				}
				return {
					success: false,
					message: 'Invalid response from HyperPay: missing checkout ID or integrity',
					acquirer_down: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Invalid HyperPay Response',
					},
				};
			}

			// Update order with checkout ID
			await Order.updateOne(
				{ _id: order._id },
				{
					acquirer_transaction_id: checkoutData.id,
					temp_order_id: checkoutData.id,
				}
			);
			const actionUrl_form = `${appUrl}/core/payment/response/${order._id}`;
			const paymentWidgetUrl = `${baseUrl}/v1/paymentWidgets.js?checkoutId=${checkoutData.id}`;
			// Return widget rendering data
			return {
				success: true,
				orderCreated: true,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'hyperpay_widget',
					// action_url: `${baseUrl}/v1/paymentWidgets.js?checkoutId=${checkoutData.id}`,
					form_fields: {
						checkoutId: checkoutData.id,
						integrity: checkoutData.integrity,
						baseUrl: baseUrl,
						// shopperResultUrl: `${appUrl}/core/payment/response/${order._id}`,
						paymentWidgetUrl,
						actionUrl_form,
						brands: brands,
						applePayOptions,
						orderId: order._id,
						merchantName: merchantInfo?.name || 'Merchant',
						customerEmail: order.customer_info?.email,
						customerGivenName: order.customer_info?.first_name,
						customerSurname: order.customer_info?.last_name,
					},
					method: 'GET',
				},
				acquirer_type: AcqName.hyperpay + '_' + Type.nonseamless,
				acquirer_transaction_id: checkoutData.id,
			};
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
	 * Checks payment status for a given HyperPay transaction.
	 * @param {string} reqId - Request ID for tracking.
	 * @param {object} order - Should include acquirer_transaction_id.
	 * @param {object} credential - Authentication details.
	 * @param {object} req - Request object containing HyperPay redirect parameters.
	 * @returns {Promise<object>} - { success, data } or { success: false, message }.
	 */
	async statusCheck(reqId, order, credential, _req) {
		try {
			// Map credentials to expected format
			const entityId = credential.entityId;
			const apiKey = credential.HYPERPAY_ACCESS_TOKEN;
			const baseUrl = credential.HYPERPAY_URL;
			const transactionId = order.acquirer_transaction_id;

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

			// Determine which endpoint to use based on transaction ID format
			// Checkout IDs contain dots and are long (e.g., "139AD8973D2F2B3A511402AB98674C54.uat01-vm-tx02")
			// Payment IDs are shorter without dots (e.g., "8ac7a4a09a3727ac019a387cdd706ab6")
			const isCheckoutId = transactionId.includes('.');

			let statusUrl;
			if (isCheckoutId) {
				// Initial checkout - use checkout endpoint
				statusUrl = `${baseUrl}v1/checkouts/${transactionId}/payment`;
			} else {
				// Already have payment ID - use payments endpoint for subsequent checks
				statusUrl = `${baseUrl}v1/payments/${transactionId}`;
			}

			const { data: resp } = await axios.get(statusUrl, {
				params: {
					entityId: entityId,
				},
				headers: {
					Authorization: `Bearer ${apiKey}`,
					'Content-Type': 'application/x-www-form-urlencoded',
				},
				metadata: {
					reqId,
					order,
					name: AcqName.hyperpay,
					type: Type.nonseamless,
					steps: Steps.statusCheck,
					evaluateResponse: (responseData) => {
						if (!responseData?.result) {
							return {
								customStatusCode: StepStatus.STATUS_FAIL,
							};
						} else if (!responseData?.id) {
							return {
								customStatusCode: StepStatus.TRANSACTION_ID_MISSING,
							};
						} else {
							const resultCode = responseData.result.code;
							// Success pattern: starts with 000.000, 000.100.1, 000.3, 000.6, or 000.400.0/000.400.1
							if (/^(000\.000\.|000\.100\.1|000\.[36]|000\.400\.[01])/.test(resultCode)) {
								return {
									customStatusCode: StepStatus.STATUS_SUCCESS,
								};
							} else {
								return {
									customStatusCode: StepStatus.STATUS_FAIL,
								};
							}
						}
					},
				},
			});

			// Log parameterErrors in detail if present
			if (resp?.result?.parameterErrors) {
				// Use project's extraLogger for structured logging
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

			// Update order with the actual transaction ID (not checkout ID)
			// This is critical because checkout sessions expire quickly in HyperPay
			if (resp.id && resp.id !== order.acquirer_transaction_id) {
				await Order.updateOne(
					{ _id: order._id },
					{
						acquirer_transaction_id: resp.id,
					}
				);
			}

			// Determine success based on result code patterns
			// Success patterns: 000.000.xxx, 000.100.1xx, 000.3xx.xxx, 000.6xx.xxx, 000.400.0xx, 000.400.1xx
			const isSuccess = /^(000\.000\.|000\.100\.1|000\.[36]|000\.400\.[01])/.test(resultCode);
			// Acquirer-wise failure classification: only for terminal rejected codes.
			// Pending codes (000.200.*) never produce failure_* fields so the generic
			// layer's clear-on-success behaviour is preserved.
			const isPending = /^000\.200\./.test(resultCode);
			let failureDetails = {};
			if (!isSuccess && !isPending) {
				failureDetails = toStatusFailureFields(classifyHyperpayFailure(resp.result));
			}
			// Build response in PayFlow standard format (matching other acquirers like Ngenius, Razorpay, etc.)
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

			if (isSuccess) {
				return {
					success: true,
					data: responseData,
				};
			} else {
				return {
					success: false,
					data: responseData,
				};
			}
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

	async refund(reqId, order, acquirer_info, refundAmount) {
		const apiKey = acquirer_info.HYPERPAY_ACCESS_TOKEN;
		const baseUrl = acquirer_info.HYPERPAY_URL;
		const entityId = acquirer_info.entityId;

		if (!order.acquirer_transaction_id || order.acquirer_transaction_id === order.temp_order_id) {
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
			refundAmount = convertRefundAmount(refundAmount, AcqName.hyperpay, Type.nonseamless);

			// Format amount to exactly 2 decimal places as required by HyperPay
			// HyperPay regex: ^[0-9]{1,12}(\.[0-9]{2})?$ (requires exactly 2 decimals if decimal present)
			const formattedAmount = Number(refundAmount).toFixed(2);

			const refundUrl = `${baseUrl}v1/payments/${order.acquirer_transaction_id}`;

			const payload = {
				entityId: entityId,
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
					type: Type.nonseamless,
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

			// Align return structure with Urbanledger refund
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
				payment_ref: resp?.referencedId || order.trans_id, // gateway refund id
				payment_id: order.trans_id,
				raw_response: resp,
				payment_gateway_response: {
					supplier_id: resp?.referencedId || '', // original payment id referenced by the refund
					sub_supplier_id: '',
					created: resp?.timestamp || '',
				},
			};
		} catch (err) {
			console.error('HyperPay: Error in refund:', err.response.data.result || err);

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
		const acquirerName = `${AcqName.hyperpay}_${Type.nonseamless}`;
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
				await extraLogger(
					'hyperpay-webhook-decrypt',
					{},
					{ reason: normalized.reason, message: 'cannotDecrypt — returning isTestWebhook=true to ACK' },
					'HYPERPAY_CANNOT_DECRYPT_WEBHOOK'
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

			// Persist status inline to mirror other acquirers
			const updateData = { status: status_code };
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
			const updatedOrder = await Order.findOneAndUpdate({ _id: order._id }, updateData, {
				new: true,
				lean: true,
			});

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
					acqName: `${AcqName.hyperpay}_${Type.nonseamless}`,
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
					acqName: `${AcqName.hyperpay}_${Type.nonseamless}`,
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

module.exports = { HyperpayNonSeamlessClient };
