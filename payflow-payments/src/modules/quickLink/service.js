// services/qr.service.js
const crypto = require('crypto');
const { URLSearchParams } = require('url');

const moment = require('moment-timezone');
const QRCode = require('qrcode');

const config = require('../../config.js');
const Merchant = require('../../database/models/merchant');
const Order = require('../../database/models/order'); // Adjust the path as necessary
const PaymentLinkOrder = require('../../database/models/paymentLinkOrder');
const PaymentLinks = require('../../database/models/paymentLinks');
const { default: axios } = require('../../shared/axios/axiosLogger.js');
const { logType } = require('../../shared/loggers/types.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const BASE_URL = process.env.APP_URL || 'http://localhost:8000';
const CLICK_EVENT_ENDPOINT = process.env.CLICK_EVENT_URL || `${BASE_URL}/api/clickevent`;
const TIMEZONE = 'Asia/Kolkata';
const StepStatus = require('../../types/stepStatus.js');

function randomTxnId(min = 1_000_000_000, max = 100_000_000_000) {
	return typeof crypto.randomInt === 'function'
		? crypto.randomInt(min, max)
		: Math.floor((crypto.randomBytes(4).readUInt32BE(0) / 0xffffffff) * (max - min) + min);
}

function buildUpiUrl({ pa, pn, tn, tr, am, cu = 'INR', url }) {
	const param = new URLSearchParams({
		pa,
		pn,
		tn,
		tr,
		am: Number(am).toString(),
		cu,
	});
	if (url) param.append('url', url);
	return `upi://pay?${param.toString()}`;
}

function getQRData(data, transId, merchantName) {
	return new Promise((resolve, reject) => {
		QRCode.toDataURL(data, (err, url) => {
			if (err) return reject(err instanceof Error ? err : new Error(err));
			resolve({
				src: url,
				data,
				query: '',
				id: transId,
				merchant: merchantName,
			});
		});
	});
}

async function sendClickEvent(eventData, order, reqId) {
	if (!CLICK_EVENT_ENDPOINT) {
		return; // Skip if endpoint not configured
	}

	try {
		if (order && reqId) {
			await extraLogger(
				reqId,
				order,
				{
					message: 'Sending click event',
					endpoint: CLICK_EVENT_ENDPOINT,
					event: eventData.event,
					orderId: eventData.order_id,
				},
				'QuickLink_Send_Click_Event',
				logType.info
			);
		}

		await axios.post(CLICK_EVENT_ENDPOINT, { data: JSON.stringify(eventData) });

		if (order && reqId) {
			await extraLogger(
				reqId,
				order,
				{
					message: 'Click event sent successfully',
					event: eventData.event,
					orderId: eventData.order_id,
				},
				'QuickLink_Send_Click_Event',
				logType.info
			);
		}
	} catch (error) {
		if (order && reqId) {
			await extraLogger(
				reqId,
				order,
				{
					message: 'Failed to send click event',
					error: error.message,
					stack: error.stack,
					orderId: eventData?.order_id,
					endpoint: CLICK_EVENT_ENDPOINT,
				},
				'QuickLink_Send_Click_Event',
				logType.error
			);
		}
	}
}

async function prepareQrView(query) {
	const transId = randomTxnId();

	const upiUrl = buildUpiUrl({
		pa: query.pa,
		pn: query.pn,
		tn: `Pay to ${query.pn}`,
		tr: transId,
		am: query.am,
		cu: 'INR',
		url: `https://sit.rambope.in/myqr_resp?id=${transId}`,
	});

	return getQRData(upiUrl, transId, query.pn);
}

async function generateQRCode(qr_name, qr_code, order, reqId) {
	try {
		if (order && reqId) {
			await extraLogger(
				reqId,
				order,
				{
					message: 'Initiating QR code generation',
					qrName: qr_name,
					qrCode: qr_code,
					orderId: order?._id,
					amount: order?.amount,
					transId: order?.trans_id,
				},
				'QuickLink_Generate_QR',
				logType.info
			);
		}

		const upi_data_direct = {
			pa: qr_name,
			pn: qr_code,
			am: Number(order.amount),
			cu: 'INR',
			tn: order.trans_id,
		};

		const upi_data = buildUpiUrl({
			pa: qr_name,
			pn: qr_code,
			tn: order.trans_id,
			tr: order.trans_id,
			am: order.amount,
			cu: 'INR',
		});

		if (order && reqId) {
			await extraLogger(
				reqId,
				order,
				{
					message: 'UPI data prepared',
					upiUrl: upi_data,
					upiData: upi_data_direct,
				},
				'QuickLink_Generate_QR',
				logType.info
			);
		}

		const qr_result = await getQRData(upi_data, order.trans_id, qr_code);

		const eventData = {
			order_id: order.trans_id,
			event: 'Generate QR',
			event_data: {},
			event_req: upi_data,
			event_response: qr_result,
		};

		sendClickEvent(eventData, order, reqId);

		if (order && reqId) {
			await extraLogger(
				reqId,
				order,
				{
					message: 'QR code generated successfully',
					orderId: order._id,
					transId: order.trans_id,
					qrGenerated: true,
				},
				'QuickLink_Generate_QR',
				logType.info
			);
		}

		return {
			status: true,
			form: qr_result,
			upi_data: upi_data_direct,
		};
	} catch (error) {
		if (order && reqId) {
			await extraLogger(
				reqId,
				order,
				{
					message: 'Error generating QR code',
					error: error?.message || 'Unknown error',
					stack: error?.stack,
					orderId: order?._id,
					transId: order?.trans_id,
				},
				'QuickLink_Generate_QR',
				logType.error
			);
		}
		return { status: false };
	}
}

async function getUtrPendingOrderService(orderId, reqId) {
	try {
		const link_data = await Order.findById(orderId);

		if (!link_data) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Order not found',
				data: null,
			};
		}

		if (reqId) {
			await extraLogger(
				reqId,
				link_data,
				{
					message: 'UTR pending order fetched successfully',
					orderId,
					orderStatus: link_data.status,
					transId: link_data.trans_id,
					amount: link_data.amount,
				},
				'QuickLink_UTR_Pending',
				logType.info
			);
		}

		return {
			success: true,
			statusCode: HttpStatus.OK,
			message: 'UTR pending order fetched successfully',
			data: link_data,
		};
	} catch (error) {
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: 'Error fetching UTR pending order',
			data: { error: error.message },
		};
	}
}

// New quick link functions
async function getQuickLinkService(linkId, _reqId) {
	try {
		const link_data = await PaymentLinks.findById(linkId);

		if (!link_data) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Payment link not found',
				data: null,
			};
		}

		// No order context yet, so we can't use extraLogger here
		return {
			success: true,
			statusCode: HttpStatus.OK,
			message: 'Payment link fetched successfully',
			data: link_data,
		};
	} catch (error) {
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: 'Error fetching payment link',
			data: { error: error.message },
		};
	}
}

async function submitQuickLinkService(linkId, body, _reqId) {
	try {
		const link_data = await PaymentLinks.findById(linkId, {
			terminal: 1,
			status: 1,
			merchant: 1,
			note: 1,
			description: 1,
		});

		if (!link_data) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Payment link not found',
				data: null,
			};
		}

		if (link_data.status !== true) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Invalid or expired payment link',
				data: null,
			};
		}

		link_data.note = body.note;

		// Create payment link order
		const link_order = {
			payment_link_id: linkId,
			email: body.email,
			mobile: body.phone,
			first_name: body.first_name,
			last_name: body.last_name,
			amount: body.amount,
			note: body.note,
		};

		const temp_order_data = await new PaymentLinkOrder(link_order).save();

		// Get merchant data
		const merchant_data = await Merchant.findById(link_data.merchant, {
			password: 1,
			mid: 1,
			basecurrency: 1,
		});

		if (!merchant_data) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Merchant not found',
				data: null,
			};
		}
		// Ensure we have a valid base URL - validate it starts with http:// or https://
		let baseUrl = config.appUrl || BASE_URL;

		// Prepare payment intent data
		const data = JSON.stringify({
			curr_code: merchant_data.basecurrency,
			amount: temp_order_data.amount * 100,
			desc: link_data.description,
			merchant_order_token: temp_order_data._id,
			customer_email: temp_order_data.email,
			customer_mobile: temp_order_data.mobile,
			customer_first_name: temp_order_data.first_name,
			customer_last_name: temp_order_data.last_name,
			ord_title: 'deposit',
			ord_image: '',
			success_url: baseUrl + '/core/quick/link/confirmation/' + temp_order_data._id,
			fail_url: baseUrl + '/core/quick/link/confirmation/' + temp_order_data._id,
			pg_cancel_url: baseUrl + '/core/quick/link/confirmation/' + temp_order_data._id,
			api_key: link_data.terminal,
			quick_payment_link: temp_order_data.payment_link_id,
		});

		const reqconfig = {
			method: 'post',
			url: baseUrl + '/api/payment/intents',
			headers: {
				mid: merchant_data.mid,
				password: merchant_data.password,
				'Content-Type': 'application/json',
			},
			metadata: {
				order: temp_order_data,
				reqId: _reqId,
				name: 'QuickLink_Payment_Intent_Creation',
				type: 'API',
				steps: StepStatus.INTENT_INITIATED,
				evaluateResponse: (responseData) => {
					// Evaluate response and return custom status
					if (responseData?.status) {
						return { customStatusCode: 'INTENT_CREATED_SUCCESS' };
					} else {
						return { customStatusCode: 'INTENT_CREATED_FAILED' };
					}
				},
			},
			data: data,
		};

		try {
			const response = await axios(reqconfig);

			if (response?.data?.status) {
				return {
					success: true,
					statusCode: HttpStatus.OK,
					message: 'Payment intent created successfully',
					data: {
						redirect_url: response.data.ref_link,
					},
				};
			} else {
				return {
					success: false,
					statusCode: HttpStatus.BAD_REQUEST,
					message: 'Payment intent creation failed',
					data: response.data,
				};
			}
		} catch (error) {
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Error creating payment intent',
				data: { error: error.message },
			};
		}
	} catch (error) {
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: 'Error processing payment link submission',
			data: { error: error.message },
		};
	}
}

async function confirmQuickLinkService(linkOrderId, reqId) {
	try {
		const link_data = await PaymentLinkOrder.findById(linkOrderId, {});
		const order_info = await Order.findOne({
			merchant_order_token: linkOrderId,
		});

		if (!order_info) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Order not found',
				data: null,
			};
		}

		if (reqId) {
			await extraLogger(
				reqId,
				order_info,
				{
					message: 'Order found for payment link',
					orderId: order_info._id,
					orderStatus: order_info.status,
					amount: order_info.amount,
					transId: order_info.trans_id,
				},
				'QuickLink_Confirm',
				logType.info
			);
		}

		// Format the createdAt date
		order_info.createdAt = new Date(moment(order_info.createdAt).tz(TIMEZONE));

		// Mask sensitive data
		if (link_data) {
			const originalEmail = link_data.email;
			const originalMobile = link_data.mobile;

			link_data.email = await maskEmail(link_data.email);
			link_data.mobile = await maskPhone(link_data.mobile.toString(), '*', '2');

			if (reqId) {
				await extraLogger(
					reqId,
					order_info,
					{
						message: 'Sensitive data masked',
						emailMasked: `${originalEmail} -> ${link_data.email}`,
						mobileMasked: `${originalMobile} -> ${link_data.mobile}`,
					},
					'QuickLink_Confirm',
					logType.info
				);
			}
		}

		if (reqId) {
			await extraLogger(
				reqId,
				order_info,
				{
					message: 'Payment link confirmation completed successfully',
					orderId: order_info._id,
					orderStatus: order_info.status,
				},
				'QuickLink_Confirm',
				logType.info
			);
		}

		return {
			success: true,
			statusCode: HttpStatus.OK,
			message: 'Payment link confirmation fetched successfully',
			data: {
				order_info: order_info,
				link_data: link_data,
			},
		};
	} catch (error) {
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: 'Error confirming payment link',
			data: { error: error.message },
		};
	}
}

// Helper functions for masking
async function maskEmail(email) {
	try {
		const [name, domain] = email.split('@');
		const { length: len } = name;
		const maskedName = name[0] + '***' + name[len - 1];
		const maskedEmail = maskedName + '@' + domain;
		return maskedEmail;
	} catch (error) {
		return email;
	}
}

async function maskPhone(str, mask, n) {
	try {
		// Default to 2 if n is not provided or if it's the string 'number'
		const num = n === 'number' || !n ? 2 : parseInt(n, 10);
		return ('' + str).slice(0, -num).replace(/./g, mask) + ('' + str).slice(-num);
	} catch (error) {
		return str;
	}
}

module.exports = {
	prepareQrView,
	generateQRCode,
	randomTxnId,
	buildUpiUrl,
	getQRData,
	sendClickEvent,
	getUtrPendingOrderService,
	getQuickLinkService,
	submitQuickLinkService,
	confirmQuickLinkService,
};
