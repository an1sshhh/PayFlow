const crypto = require('crypto');
const { URLSearchParams } = require('url');

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const {
	FAILURE_SOURCES,
	FAILURE_STEPS,
	normalizeFailure,
	toStatusFailureFields,
} = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// Juspay terminal payment failure statuses (refund statuses are handled separately).
const JUSPAY_FAILURE_STATUSES = ['AUTHENTICATION_FAILED', 'AUTHORIZATION_FAILED', 'JUSPAY_DECLINED', 'NOT_FOUND'];

/**
 * Resolves the Juspay `Authorization` header value. Prefers the pre-built
 * `AUTH_HEADER` credential; when it is not configured, falls back to Basic
 * auth derived from `API_KEY` (Juspay expects the key as the username with an
 * empty password).
 * @param {object} credential - Juspay credential object (or `order.acquirer_info`)
 * @returns {string} Authorization header value
 */
function buildAuthHeader(credential = {}) {
	if (credential.AUTH_HEADER) return credential.AUTH_HEADER;
	return 'Basic ' + Buffer.from(`${credential.API_KEY}:`).toString('base64');
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * Juspay order status. Juspay carries bank codes on
 * `payment_gateway_response` (`bank_error_code` is often an ISO 8583 code, so
 * the shared classifier can backfill a description) and its own codes at the
 * root (`error_code` / `error_message`). Step is '3DS' for
 * AUTHENTICATION_FAILED, otherwise 'AUTHORIZATION'; customer-cancelled or
 * aborted payments map to USER.
 * @param {object} statusResponse - Juspay order status payload (root-level fields)
 * @param {object} [pgResponse] - Resolved `payment_gateway_response` (overrides the root one)
 * @returns {{ source: string, code: string|null, message: string|null, step: string }}
 */
function classifyJuspayFailure(statusResponse = {}, pgResponse) {
	const pg = pgResponse || statusResponse.payment_gateway_response || {};
	const status = statusResponse.status || null;
	const code =
		pg.bank_error_code || statusResponse.bank_error_code || statusResponse.error_code || pg.resp_code || null;
	let message =
		pg.bank_error_message ||
		statusResponse.bank_error_message ||
		statusResponse.error_message ||
		pg.resp_message ||
		null;
	if (status === 'NOT_FOUND') {
		return {
			source: FAILURE_SOURCES.OUR_END,
			code: code || 'NOT_FOUND',
			message: message || 'Order not found at Juspay',
			step: FAILURE_STEPS.CREATE_ORDER,
		};
	}
	if (!code && !message) {
		message = `Payment failed at Juspay with status ${status || 'UNKNOWN'}`;
	}
	const isUserCancelled = /cancel|abort/i.test(message || '');
	return {
		source: isUserCancelled ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step: status === 'AUTHENTICATION_FAILED' ? FAILURE_STEPS.THREE_DS : FAILURE_STEPS.AUTHORIZATION,
	};
}

class JuspaySeamlessClient extends IAcquirerClient {
	async createOrder(reqId, order, merchnatInfo, credential) {
		try {
			let card_list = [];
			let nbPaymentMethods = [];
			let walletPaymentMethods = [];
			let cardPaymentMethods = [];
			let upiPaymentMethods = [];
			let customer_response = {};

			if (order.additional_info?.is_loggedin) {
				try {
					customer_response = await getCustomerToken(order, credential);
				} catch (err) {
					if (err.response?.data?.error_info?.code === 'RESOURCE_NOT_FOUND') {
						customer_response = await _createCustomerToken(order, credential);
					} else {
						throw err;
					}
				}

				try {
					const saved_card_list_response = await _getSavedCardList(order, customer_response, credential);
					if (Array.isArray(saved_card_list_response?.cards) && saved_card_list_response.cards.length > 0) {
						card_list = saved_card_list_response.cards;
					}
				} catch (err) {
					console.error('Error fetching saved card list:', err);
				}
			}

			const paymentMethods = await getPaymentMethods(order, credential);
			const methodsArray = Array.isArray(paymentMethods?.payment_methods) ? paymentMethods.payment_methods : [];
			const filteredMethods = methodsArray.filter((method) => method?.supported_reference_ids?.includes('htl'));

			nbPaymentMethods = filteredMethods.filter((m) => m.payment_method_type === 'NB');
			walletPaymentMethods = filteredMethods.filter((m) => m.payment_method_type === 'WALLET');
			cardPaymentMethods = filteredMethods.filter((m) => m.payment_method_type === 'CARD');
			upiPaymentMethods = filteredMethods.filter((m) => m.payment_method_type === 'UPI');

			const order_resp = await _createOrderOnJuspay(order, credential, customer_response);

			await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: order_resp.juspay.client_auth_token });

			order_resp.cardslist = card_list;
			order_resp.NBPaymentMethods = nbPaymentMethods;
			order_resp.WALLETPaymentMethods = walletPaymentMethods;
			order_resp.CARDPaymentMethods = cardPaymentMethods;
			order_resp.UPIPaymentMethods = upiPaymentMethods;
			order_resp.customerId = customer_response.id || '';

			const formFields = {
				...order_resp.juspay,
				cardslist: order_resp.cardslist,
				NBPaymentMethods: order_resp.NBPaymentMethods,
				WALLETMethods: order_resp.WALLETPaymentMethods,
				CARDMethods: order_resp.CARDPaymentMethods,
				UPIMethods: order_resp.UPIPaymentMethods,
				customerId: order_resp.customerId,
				return_url: `${appUrl}/core/payment/response/${order._id}`,
			};

			return {
				success: true,
				render_data: formFields,
			};
		} catch (err) {
			const failure = {
				source: err.response?.data ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: err.response?.data?.error_code,
				message: err.response?.data?.error_message || err.message || 'Unknown error with Juspay',
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			// Persist failure classification directly — some createOrder callers
			// do not persist the flat failure_* fields from the return object.
			try {
				await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failure) });
			} catch (_dbErr) {
				console.error('Failed to persist Juspay createOrder failure_reason to DB:', _dbErr);
			}
			return {
				success: false,
				message: err.message || 'Unknown error with Juspay',
				acquirer_down: !err.response,
				...toStatusFailureFields(failure),
			};
		}
	}

	async processTransaction(order, merchantInfo, credential) {
		try {
			const payment_type = order.payment_method_details.type;
			const data = {
				order_id: order.trans_id,
				merchant_id: credential.MERCHANT_ID,
				redirect_after_payment: true,
				format: 'json',
			};

			switch (payment_type) {
				case 'UPI':
					data.payment_method_type = 'UPI';
					data.payment_method = 'UPI';
					data.txn_type = 'UPI_COLLECT';
					data.upi_vpa = order.payment_method_details.upi.vpa;
					break;
				case 'NETBANKING':
					data.payment_method_type = 'NB';
					data.payment_method = merchantInfo.services.banks.methods[order.payment_method_details.bank_code].mopcode;
					break;
				case 'WL':
					data.payment_method_type = 'WALLET';
					data.payment_method = order.payment_method_details.provider;
					break;
				default:
					data.payment_method_type = 'CARD';
					data.payment_method = 'CARD';
					break;
			}

			const trans_resp = await doTransaction(order, credential, data);

			if (trans_resp && trans_resp.error_code !== 'invalid_request_error') {
				return {
					success: true,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'direct_redirect',
						action_url: trans_resp.payment.authentication.url,
						form_fields: {},
						method: 'GET',
					},
				};
			} else {
				return {
					success: false,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'direct_redirect',
						action_url: `/core/capture/${order._id}?retry=true`,
						form_fields: {},
						method: 'GET',
					},
				};
			}
		} catch (err) {
			return {
				success: false,
				message: err.message || 'Unknown error in Juspay processTransaction',
				acquirer_down: !err.response,
			};
		}
	}

	async statusCheck(order, merchantDetails) {
		try {
			const authHeader = buildAuthHeader(order.acquirer_info);

			const url = `${order.acquirer_info.STATUS_URL}orders/${order.trans_id}`;

			const { data: lpresponse } = await axios.get(url, {
				headers: {
					version: '2023-06-30',
					Authorization: authHeader,
				},
			});

			let refund_data = [];
			let final_status = lpresponse.status;

			if (Array.isArray(lpresponse.refunds) && lpresponse.refunds.length > 0) {
				for (const obj of lpresponse.refunds) {
					refund_data.push({
						status: obj.status,
						refund_type: obj.refund_type,
						refund_source: obj.refund_source,
						error_message: obj.error_message,
						created: obj.created,
						amount: obj.amount,
						unique_request_id: obj.unique_request_id,
					});
				}

				const pendingObjects = refund_data.filter((o) => o.status === 'PENDING');
				const successObjects = refund_data.filter((o) => o.status === 'SUCCESS');
				const failedObjects = refund_data.filter((o) => o.status === 'FAILURE');

				if (pendingObjects.length > 0) final_status = 'REFUND_PENDING';
				else if (failedObjects.length > 0) final_status = 'REFUND_FAILED';
				else if (successObjects.length > 0) final_status = 'SUCCESS';
			}

			return {
				status: true,
				status_code: final_status,
				payment_ref: lpresponse.id,
				payment_id: lpresponse.order_id,
				payment_gateway_response: {
					supplier_id: lpresponse.payment_gateway_response?.epg_txn_id || '',
					sub_supplier_id: lpresponse.id,
					created: lpresponse.payment_gateway_response?.created || '',
				},
				raw_response: lpresponse,
				// Emit flat failure_* fields only on terminal payment failures so the
				// generic persistence layer can write (and clear) failure_reason.
				...(JUSPAY_FAILURE_STATUSES.includes(final_status) && {
					...toStatusFailureFields(classifyJuspayFailure(lpresponse)),
				}),
			};
		} catch (err) {
			console.error('Error in Juspay statusCheck:', err);
			return {
				success: false,
				message: err.message || 'Unknown error in statusCheck',
			};
		}
	}

	async generateQRCode(order, qr_code, credential) {
		try {
			const upi_datatxn = await _getUpiIntent(order, credential);

			if (upi_datatxn.payment?.sdk_params) {
				const sdk = upi_datatxn.payment.sdk_params;
				const upi_data_direct = {
					tr: sdk.tr || '',
					tid: sdk.tid || '',
					pa: sdk.merchant_vpa || '',
					pn: sdk.merchant_name || '',
					am: Number(order.amount).toFixed(2),
					cu: order.curr_code,
					tn: order.trans_id,
					mcc: sdk.mcc || '',
				};

				let base_url = 'upi://pay';
				const params = [];
				for (const [key, rawValue] of Object.entries(upi_data_direct)) {
					if (rawValue !== '' && rawValue !== undefined) {
						params.push(`${key}=${encodeURIComponent(rawValue)}`);
					}
				}
				const upi_data = `${base_url}?${params.join('&')}`;

				const qr_result = await _getQRDate(upi_data, order.trans_id, qr_code);

				return {
					status: true,
					form: qr_result,
					upi_data: upi_data_direct,
				};
			} else {
				return { status: false };
			}
		} catch (e) {
			console.error('Error generateQRCode:', e);
			return { status: false };
		}
	}

	async refund(order, refundAmount) {
		try {
			const amount = refundAmount / 100;
			const unique_request_id = `INDIG${crypto.randomBytes(6).toString('hex')}`;
			const authHeader = buildAuthHeader(order.acquirer_info);
			const url = `${order.acquirer_info.ORDER_URL}orders/${order.trans_id}/refunds`;
			const params = new URLSearchParams({
				unique_request_id,
				amount,
			});

			const { data: refundResult } = await axios.post(url, params.toString(), {
				headers: {
					version: '2023-06-30',
					'Content-Type': 'application/x-www-form-urlencoded',
					'x-merchantid': order.acquirer_info.MERCHANT_ID,
					Authorization: authHeader,
				},
			});

			if (refundResult.status === 'ERROR') {
				return {
					status: false,
					message: refundResult.error_message,
				};
			}

			const responses = (refundResult.refunds || []).sort((a, b) => new Date(b.created) - new Date(a.created));
			const latestResponse = responses[0] || {};
			const pending_refunds = responses.filter((ref) => ref.status === 'PENDING');

			if (pending_refunds.length > 0) {
				const ord_resp_data = await this.statusCheck(order, '');
				const refund_data = [];
				for (const obj of ord_resp_data.raw_response.refunds || []) {
					refund_data.push({
						status: obj.status,
						refund_type: obj.refund_type,
						refund_source: obj.refund_source,
						error_message: obj.error_message,
						created: obj.created,
						amount: obj.amount,
						unique_request_id: obj.unique_request_id,
					});
				}

				const pendingObjects = refund_data.filter((o) => o.status === 'PENDING');
				const failObjects = refund_data.filter((o) => o.status === 'FAILED' || o.status === 'FAILURE');

				let final_status = '';
				if (pendingObjects.length > 0) final_status = 'REFUND_PENDING';
				else if (failObjects.length > 0) final_status = 'REFUND_FAILED';
				else final_status = 'SUCCESS';

				return {
					status: true,
					status_code: final_status,
					unique_request_id: latestResponse.unique_request_id,
					payment_ref: refundResult.id,
					payment_id: refundResult.txn_id,
					payment_gateway_response: {
						supplier_id: refundResult.payment_gateway_response.epg_txn_id,
						sub_supplier_id: refundResult.id,
						created: refundResult.payment_gateway_response.created,
					},
					refund_details: refund_data,
					raw_response: ord_resp_data,
				};
			} else {
				return {
					status: true,
					status_code: refundResult.status,
					payment_ref: refundResult.id,
					payment_id: refundResult.txn_id,
					raw_response: refundResult,
				};
			}
		} catch (err) {
			console.error('Error in Juspay refund:', err);
			return { status: false };
		}
	}

	async payoutTransaction(order, merchant_info) {
		try {
			console.log('Initiating Juspay payout for order:', order && order._id);
			const credential =
				order.acquirer_info ||
				(merchant_info &&
					merchant_info.payout_acquirers &&
					merchant_info.payout_acquirers[0] &&
					merchant_info.payout_acquirers[0].credential) ||
				{};

			// // Basic credential guard
			// if (!credential || !credential.API_KEY) {
			// 	return { status: 'FAILURE', message: 'Missing Juspay credentials' };
			// }

			// Build a minimal payout payload following Juspay docs (mocked)
			const incoming = order.body || order.requestBody || order.payload || order.raw_body || order;
			const payload = {
				merchant_id: credential.MERCHANT_ID || incoming.x_merchantid || '',
				orderId: incoming.orderId || incoming.order_id || order.trans_id || order._id,
				amount: Number(incoming.amount || order.amount) || 0,
				currency: (incoming.currency || order.curr_code || 'INR').toUpperCase(),
				fulfillments: Array.isArray(incoming.fulfillments) ? incoming.fulfillments : [],
				customerId: incoming.customerId || incoming.customer_id || order.customer_id || order.customerId || '',
				customerPhone: incoming.customerPhone || incoming.customer_phone || order.customer_mobile || '',
				customerEmail: incoming.customerEmail || incoming.customer_email || order.customer_email || '',
			};

			// Live call (commented) - enable when ready with credentials and testing
			// const url = `${credential.ORDER_URL}payouts`;
			// const resp = await axios.post(url, payload, {
			// 	headers: { 'Content-Type': 'application/json', 'x-merchantid': credential.MERCHANT_ID },
			// 	auth: { username: credential.API_KEY, password: '' },
			// 	timeout: 20000,
			// });
			// return resp.data;

			// build mock response matching the shape you provided
			const now = new Date();
			const fulfilment = payload.fulfillments[0] || {};
			const beneficiaryDetails = fulfilment.beneficiaryDetails?.details || {};

			return {
				type: incoming.type || 'FULFILL_ONLY',
				status: 'READY_FOR_FULFILLMENT',
				payments: [],
				orderId: payload.orderId,
				fulfillments: [
					{
						updatedBy: 'DEFAULT',
						updatedAt: _isoString(now),
						type: 'ORDER',
						statusUpdatedAt: _isoString(now),
						status: 'CREATED',
						id: `f_${now.getTime()}_${Math.floor(Math.random() * 9000) + 1000}`,
						fulfillmentMethodList: [],
						createdAt: _isoString(now),
						beneficiaryDetails: {
							details: {
								name: beneficiaryDetails.name || '',
								ifsc: beneficiaryDetails.ifsc || beneficiaryDetails.IFSC || '',
								account: _maskAccount(beneficiaryDetails.account || beneficiaryDetails.account_number || ''),
							},
							type: fulfilment.beneficiaryDetails?.type || 'ACCOUNT_IFSC',
						},
						amount: payload.amount,
						additionalInfo: {
							remark: fulfilment.additionalInfo?.remark || '',
						},
					},
				],
				customerId: payload.customerId,
				amount: payload.amount,
			};
		} catch (err) {
			console.error('Juspay payoutTransaction error:', err);
			return { status: 'ERROR', message: err.message || 'Payout error' };
		}
	}

	async payoutTransactionStatus(order, merchant_info) {
		try {
			console.log('Checking Juspay payout status for order:', order && order._id);
			const incoming = order.body || order.requestBody || order.payload || order.raw_body || order || {};

			// If a full Juspay-like mock payload is passed in, return it directly for testing
			if (
				(incoming && incoming.orderId && incoming.updatedAt && Array.isArray(incoming.fulfillments)) ||
				(incoming && incoming._isJuspayMock)
			) {
				return {
					status: true,
					status_code: incoming.status || '',
					orderId: incoming.orderId || incoming.order_id || '',
					raw_response: incoming,
				};
			}

			const credential =
				order.acquirer_info ||
				(merchant_info &&
					merchant_info.payout_acquirers &&
					merchant_info.payout_acquirers[0] &&
					merchant_info.payout_acquirers[0].credential) ||
				{};
			// if (!credential || !credential.API_KEY) {
			// 	return { status: 'FAILURE', message: 'Missing Juspay credentials' };
			// }
			const orderId = incoming.orderId || incoming.order_id || order.trans_id || order._id || '';
			if (!orderId) return { status: 'FAILURE', message: 'Missing orderId' };

			// build URL using merchant ORDER_URL and expand query
			const expand = 'fulfillment,payment,refund';
			const url = `${credential.ORDER_URL}orders/${orderId}?expand=${encodeURIComponent(expand)}`;

			const headers = {
				'Content-Type': 'application/json',
				'x-merchantid': credential.MERCHANT_ID,
				Authorization: buildAuthHeader(credential),
			};

			// optional routing id header
			const routing = incoming.routingId || incoming.x_routing_id || incoming['x-routing-id'] || incoming.xRoutingId;
			if (routing) headers['x-routing-id'] = routing;

			// const { data } = await axios.get(url, { headers, timeout: 20000 });

			// return a normalized wrapper similar to other methods
			return {
				status: true,
				status_code: '',
				orderId: orderId,
				raw_response: {
					updatedAt: '2023-12-27T09:45:38Z',
					type: 'FULFILL_ONLY',
					status: 'FULFILLMENTS_SCHEDULED',
					refunds: [],
					payments: [],
					orderId: '1703670338',
					fulfillments: [
						{
							updatedBy: 'DEFAULT',
							updatedAt: '2023-12-27T09:45:38Z',
							type: 'ORDER',
							transactions: [
								{
									updatedAt: '2023-12-27T09:45:38Z',
									transactionRef: '3d9fc265e12488f999c92e7b40589d',
									timeStamp: '2023-12-27T09:45:38Z',
									status: 'INITIATED',
									fulfillmentMethod: 'DUMMY_IMPS',
									createdAt: '2023-12-27T09:45:38Z',
									amount: 1,
								},
							],
							statusUpdatedAt: '2023-12-27T09:45:38Z',
							status: 'PENDING',
							merchantCustomerId: 'cth_59Yibs1JauYP6WJP',
							id: 'f46f9b8d843416e8c746c3e306a5f4-f1',
							fulfillmentMethodList: ['DUMMY_IMPS'],
							createdAt: '2023-12-27T09:45:38Z',
							beneficiaryDetails: {
								details: {
									name: 'Aditya Kadrolkar',
									ifsc: 'YESB0000262',
									account: '026291800001191',
								},
								type: 'ACCOUNT_IFSC',
							},
							amount: 1,
							additionalInfo: {
								remark: 'Payout Transaction',
							},
						},
					],
					customerId: 'cth_59Yibs1JauYP6WJP',
					createdAt: '2023-12-27T09:45:38Z',
					amount: 1,
				},
			};
		} catch (err) {
			console.error('Error in payoutTransactionStatus:', err);
			return { status: 'ERROR', message: err.message || 'Status check error' };
		}
	}
}

// Helper functions

function _isoString(d) {
	return d.toISOString();
}

function _maskAccount(acc) {
	if (!acc) return '';
	const s = String(acc);
	if (s.length <= 8) return s;
	return s.slice(0, 4) + 'X'.repeat(s.length - 8) + s.slice(-4);
}

async function getCustomerToken(order, credential) {
	const auth = buildAuthHeader(credential);
	const url = `${credential.ORDER_URL}customers/${order.customer_email}`;

	const { data } = await axios.get(url, {
		headers: {
			'x-merchantid': credential.MERCHANT_ID,
			'Content-Type': 'application/x-www-form-urlencoded',
			Authorization: auth,
		},
	});

	return data;
}

async function _createCustomerToken(order, credential) {
	const auth = buildAuthHeader(credential);

	const url = `${credential.ORDER_URL}customers`;
	const params = new URLSearchParams({
		object_reference_id: order.customer_email,
		mobile_number: order.customer_mobile,
		email_address: order.customer_email,
		first_name: order.customer_first_name,
		last_name: order.customer_last_name,
		mobile_country_code: '91',
	});

	const { data } = await axios.post(url, params.toString(), {
		headers: {
			'x-merchantid': credential.MERCHANT_ID,
			'Content-Type': 'application/x-www-form-urlencoded',
			Authorization: auth,
		},
	});

	return data;
}

async function _getSavedCardList(order, token, credential) {
	const auth = buildAuthHeader(credential);

	const url = `${credential.ORDER_URL}cards?customer_id=${token.id}`;

	const { data } = await axios.get(url, {
		headers: {
			your_api_key: credential.API_KEY,
			Authorization: auth,
		},
	});

	return data;
}

async function getPaymentMethods(order, credential) {
	const auth = buildAuthHeader(credential);

	const url = `${credential.ORDER_URL}merchants/${credential.MERCHANT_ID}/paymentmethods?options.add_supported_reference_ids=true`;

	const { data } = await axios.get(url, {
		headers: {
			your_api_key: credential.API_KEY,
			Authorization: auth,
		},
	});

	return data;
}

async function _createOrderOnJuspay(order, credential, customer_response) {
	const auth = buildAuthHeader(credential);

	const url = `${credential.ORDER_URL}orders`;
	const params = new URLSearchParams({
		order_id: order.trans_id,
		amount: Number(order.amount),
		currency: order.curr_code.toUpperCase(),
		customer_email: order.customer_email,
		customer_phone: order.customer_mobile,
		customer_id: customer_response.id,
		return_url: `${appUrl}/core/payment/response/${order._id}`,
		description: 'Booking',
		'metadata.JUSPAY:gateway_reference_id': credential.GATEWAY_REFERENCE_CODE,
		'options.get_client_auth_token': true,
	});

	const { data } = await axios.post(url, params.toString(), {
		headers: {
			version: '2023-06-30',
			'Content-Type': 'application/x-www-form-urlencoded',
			'x-merchantid': credential.MERCHANT_ID,
			Authorization: auth,
		},
	});

	return data;
}

async function doTransaction(order, credential, data) {
	const url = `${credential.ORDER_URL}txns`;
	const params = new URLSearchParams(data);

	const { data: responseData } = await axios.post(url, params.toString(), {
		headers: {
			'Content-Type': 'application/x-www-form-urlencoded',
		},
	});

	return responseData;
}

function _getQRDate(data, trans_id, merchant_name) {
	return Promise.resolve({
		src: null,
		data,
		query: '',
		id: trans_id,
		merchant: merchant_name,
	});
}

async function _getUpiIntent(order, credential) {
	const url = `${credential.ORDER_URL}txns`;
	const params = new URLSearchParams({
		merchant_id: credential.MERCHANT_ID,
		order_id: order.trans_id,
		payment_method_type: 'UPI',
		payment_method: 'UPI',
		txn_type: 'UPI_PAY',
		redirect_after_payment: 'true',
		format: 'json',
		sdk_params: 'true',
	});

	const { data } = await axios.post(url, params.toString(), {
		headers: {
			'Content-Type': 'application/x-www-form-urlencoded',
		},
	});

	return data;
}

// Top-level wrappers for fallback requires that expect function exports
async function payoutTransaction(order, merchant_info) {
	return new JuspaySeamlessClient().payoutTransaction(order, merchant_info);
}

async function payoutTransactionStatus(order, merchant_info) {
	return new JuspaySeamlessClient().payoutTransactionStatus(order, merchant_info);
}

module.exports = { JuspaySeamlessClient, payoutTransaction, payoutTransactionStatus };
