const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

class RazorpayQRClient extends IAcquirerClient {

	/**
	 * Create a single-use UPI QR Code via Razorpay’s QR-Codes API.
	 * Docs: POST /v1/payments/qr_codes :contentReference[oaicite:0]{index=0}
	 */
	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const amount = Number(order.amount) * 100;
			const qrPayload = {
				type: 'upi_qr',
				usage: 'single_use',
				fixed_amount: true,
				payment_amount: amount,
				description: order.trans_id,
			};

			const QR_CREATE_URL = 'https://api.razorpay.com/v1/payments/qr_codes';
			const authHeader = 'Basic ' + Buffer.from(`${credential.MID}:${credential.PASSWORD}`).toString('base64');

			const response = await axios.post(QR_CREATE_URL, qrPayload, {
				headers: {
					Authorization: authHeader,
					'Content-Type': 'application/json',
				},
				metadata: { reqId, order, name: AcqName.razorpay, type: Type.qr, steps: Steps.createOrder },
			});

			const qr = response.data;
			if (qr.id && qr.image_url) {
				// persist QR-code id for later status polls
				await Order.updateOne({ _id: order._id }, { acquirer_transaction_id: qr.id });

				return {
					success: true,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'post_form',
						// flag to trigger QR branch in EJS
						isQRFlow: true,
						qrImageUrl: qr.image_url,
						qrId: qr.id,
						orderId: order._id.toString(),
						pg_cancel_url: order.pg_cancel_url, // or however you store it
						success_url: order.success_url,
						fail_url: order.fail_url,
					},
				};
			} else {
				const failure = {
					source: FAILURE_SOURCES.ACQUIRER,
					code: qr?.status,
					message: 'Failed to create QR code',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				// Persist failure classification directly — some createOrder callers
				// do not persist the flat failure_* fields from the return object.
				try {
					await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failure) });
				} catch (_dbErr) {
					console.error('Failed to persist Razorpay QR createOrder failure_reason to DB:', _dbErr);
				}
				return {
					success: false,
					message: 'Failed to create QR code',
					acquirer_down: false,
					...toStatusFailureFields(failure),
				};
			}
		} catch (err) {
			const msg = err.response?.data?.error?.description || err.message || 'Unknown QR error';
			const down = err.isAxiosError && !err.response;
			const rpError = err.response?.data?.error;
			const failure = {
				source: rpError ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: rpError?.code,
				message: rpError?.description || msg,
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			// Persist failure classification directly — some createOrder callers
			// do not persist the flat failure_* fields from the return object.
			try {
				await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failure) });
			} catch (_dbErr) {
				console.error('Failed to persist Razorpay QR createOrder failure_reason to DB:', _dbErr);
			}
			return { success: false, message: msg, acquirer_down: down, ...toStatusFailureFields(failure) };
		}
	}

	/**
	 * Poll payments for a QR Code: GET /v1/payments/qr_codes/:id/payments :contentReference[oaicite:1]{index=1}
	 */
	async statusCheck(reqId, order, credential) {
		const qrId = order.acquirer_transaction_id;
		if (!qrId) {
			return { success: false, message: 'QR Code ID not found', acquirer_down: false };
		}

		const STATUS_URL = `https://api.razorpay.com/v1/payments/qr_codes/${qrId}/payments?count=1&skip=0`;
		const authHeader = 'Basic ' + Buffer.from(`${credential.MID}:${credential.PASSWORD}`).toString('base64');

		try {
			const { data } = await axios.get(STATUS_URL, {
				headers: { Authorization: authHeader },
				metadata: { reqId, order, name: AcqName.razorpay, type: Type.qr, steps: Steps.statusCheck },
			});

			if (data?.items?.length) {
				const p = data.items[0];
				const paid = p.status === 'captured';
				// update internal order status if captured
				if (paid) {
					await Order.updateOne(
						{ _id: order._id },
						{ status: 'CAPTURED', payment_method_details: { type: p.method, upi: { vpa: p.vpa } } }
					);
				}
				const isFailedPayment = p.status === 'failed';
				return {
					success: true,
					data: {
						status: paid,
						status_code: p.status,
						url: `${appUrl}/core/payment/response/${order._id}`, // redirect on success
						...(isFailedPayment && {
							...toStatusFailureFields({
								source: this.mapRazorpayErrorSource(p.error_source),
								code: p.error_reason || p.error_code,
								message: p.error_description || 'Razorpay QR payment failed',
								step: String(p.error_step || '').includes('authentication')
									? FAILURE_STEPS.THREE_DS
									: FAILURE_STEPS.AUTHORIZATION,
							}),
						}),
					},
				};
			}

			return { success: false, data: { status: false, status_code: 'PENDING' } };
		} catch (err) {
			const down = err.isAxiosError && !err.response;
			const msg = err.response?.data || err.message;
			return { success: false, message: msg, acquirer_down: down };
		}
	}

	mapRazorpayErrorSource(errorSource) {
		// Razorpay error_source: 'customer' is a user-side decline; 'gateway',
		// 'issuer_bank', 'bank' and anything else are acquirer-side failures.
		return errorSource === 'customer' ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER;
	}
}

module.exports = { RazorpayQRClient };
