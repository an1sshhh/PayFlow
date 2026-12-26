const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

class TelrNonSeamlessClient extends IAcquirerClient {

	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const auth = 'Basic ' + Buffer.from(credential.MID + ':' + credential.PASSWORD).toString('base64');
			const orderData = await axios.post(
				credential.ORDER_URL,
				{
					amount: Number(order.amount) * 100,
					currency: order.curr_code.toUpperCase(),
					receipt: order.trans_id,
					notes: {
						description: order.desc,
					},
				},
				{
					headers: {
						Authorization: auth,
					},
					metadata: { reqId, order, name: AcqName.telr, type: Type.nonseamless, steps: Steps.createOrder },
				}
			);
			let redirection_url = appUrl;
			if (credential.redirection_url) {
				redirection_url = credential.redirection_url;
			}
			const payment_type = order.payment_method_details.type;
			let data = {
				key_id: credential.MID,
				amount: Number(order.amount) * 100,
				order_id: orderData.data.id,
				name: order.merchant.name || 'Telr',
				description: order.desc,
				'prefill[name]': order.customer_first_name + order.customer_last_name,
				'prefill[contact]': order.customer_mobile,
				'prefill[email]': order.customer_email,
				callback_url: redirection_url + '/core/payment/response/' + order._id,
				cancel_url: redirection_url + '/core/payment/response/' + order._id,
			};
			switch (payment_type) {
				case 'NETBANKING':
					data.method = 'netbanking';
					data.MOP_TYPE = merchantInfo.services.banks.methods[order.payment_method_details.bank_code].mopcode;
					break;
				case 'UPI':
					data.method = 'upi';
					break;
				case 'WL':
					data.method = 'wallet';
					break;
				default:
					data.method = 'card';
					break;
			}
			if (payment_type == 'UPI') {
				await this.upi_vpa(order, credential);
				await this.upi_init(order, data, redirection_url);
				return {
					success: true,
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'wait_page',
						type: 'WAIT_PAGE',
					},
				};
			} else if (payment_type == 'NETBANKING') {
				const nb_res = await this.netbanking(order, data, redirection_url);
				return nb_res;
			} else if (payment_type == 'CARD') {
				const nb_res = await this.cardpayment(order, data, redirection_url);
				return nb_res;
			}
			return {
				success: true,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'post_form',
					type: 'POST_FORM',
					form: data,
					action_url: credential.PAYMENT_URL,
				},
			};
		} catch (err) {
			console.error('Error in processTransaction telr nonseamless', err);
			const message = err.response?.data?.message || err.message || 'Unknown error with Telr';
			const acquirerDown = err.isAxiosError && !err.response;

			// Telr answered with an error body → ACQUIRER; our exception / network error → OUR_END.
			const failure = {
				source: err.response?.data ? FAILURE_SOURCES.ACQUIRER : FAILURE_SOURCES.OUR_END,
				code: err.response?.data?.error?.code || err.response?.status || null,
				message: err.response?.data?.error?.message || message,
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			// Persist failure classification directly — some createOrder callers
			// do not persist the flat failure_* fields from the return object.
			try {
				await Order.updateOne({ _id: order._id }, { failure_reason: normalizeFailure(failure) });
			} catch (_dbErr) {
				console.error('Failed to persist Telr createOrder failure_reason to DB:', _dbErr);
			}

			return {
				success: false,
				message,
				acquirer_down: acquirerDown || true,
				// The generic createOrder consumer reads these top-level failure_* fields.
				...toStatusFailureFields(failure),
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					method: 'GET',
					errormsg: 'Process Transaction Failed',
				},
			};
		}
	}
	async upi_vpa(_order, _credential) { //NOSONAR
	}

	async upi_init(_order, _data, _redirection_url) { //NOSONAR
	}

	async netbanking(_order, _data, _redirection_url) { //NOSONAR
	}

	async cardpayment(_order, _data, _redirection_url) { //NOSONAR
	}
}

module.exports = { TelrNonSeamlessClient };
