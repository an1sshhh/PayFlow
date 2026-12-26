// index.js (Test Seamless)

const crypto = require('crypto');

const { appUrl } = require('../../../../../config.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

class TestSeamlessClient extends IAcquirerClient {

	async createTransaction() {
		// Same functionality: immediately return HOST_FORM
		return {
			status: true,
			type: 'HOST_FORM',
		};
	}

	async processTransaction(order, merchantInfo, credential) {

		const payment_type = order.payment_method_details.type;
		let data = {};

		switch (payment_type) {
			case 'NETBANKING':
				data = {
					orderAmount: Number(order.amount) * 100,
					orderCurrency: 356,
					orderNote: credential.NOTE,
					customerName: order.customer_first_name + ' ' + order.customer_last_name,
					customerEmail: order.customer_email,
					customerPhone: order.customer_mobile,
					appId: credential.PAY_ID,
					orderId: order.trans_id,
					paymentOption: 'nb',
					paymentCode: '1102',
					returnUrl: appUrl + '/core/payment/response/' + order._id,
					notifyUrl: appUrl + '/core/payment/response/' + order._id,
				};
				break;

			case 'UPI':
				data = {
					orderAmount: Number(order.amount) * 100,
					orderCurrency: 356,
					orderNote: credential.NOTE,
					customerName: order.customer_first_name + ' ' + order.customer_last_name,
					customerEmail: order.customer_email,
					customerPhone: order.customer_mobile,
					appId: credential.PAY_ID,
					orderId: order.trans_id,
					paymentOption: 'upi',
					upi_vpa: order.payment_method_details.upi.vpa,
					returnUrl: appUrl + '/core/payment/response/' + order._id,
				};
				break;

			case 'WL':
				data = {
					orderAmount: Number(order.amount) * 100,
					orderCurrency: 356,
					orderNote: credential.NOTE,
					customerName: order.customer_first_name + ' ' + order.customer_last_name,
					customerEmail: order.customer_email,
					customerPhone: order.customer_mobile,
					appId: credential.PAY_ID,
					orderId: order.trans_id,
					paymentOption: 'wallet',
					paymentMode: 'WALLET',
					returnUrl: appUrl + '/core/payment/response/' + order._id,
					notifyUrl: appUrl + '/core/payment/response/' + order._id,
					paymentCode: '',
				};
				break;

			default:
				data = {
					orderAmount: Number(order.amount) * 100,
					orderCurrency: 356,
					orderNote: credential.NOTE,
					customerName: order.customer_first_name + ' ' + order.customer_last_name,
					customerEmail: order.customer_email,
					customerPhone: order.customer_mobile,
					appId: credential.PAY_ID,
					orderId: order.trans_id,
					paymentOption: 'CARD',
					paymentMode: 'CARD',
					returnUrl: appUrl + '/core/payment/response/' + order._id,
					notifyUrl: appUrl + '/core/payment/response/' + order._id,
					paymentCode: '',
				};
				break;
		}

		try {
			return {
				status: true,
				type: 'POST_FORM',
				form: data,
				action_url: appUrl + '/core/payment/staging/' + order.trans_id,
			};
		} catch (err) {
			console.error('Error in processTransaction TestSeamlessClient', err);
			return { status: false };
		}
	}

	async statusCheck(order) {
		try {
			const resp = {
				status: true,
				payment_ref: parseInt(crypto.randomBytes(5).toString('hex'), 16).toString().slice(0, 10),
				payment_type: order.payment_method_details.type,
				raw_response: '',
			};

			return resp;
		} catch (err) {
			console.error('---error :', err);
			return { status: false, message: err.message };
		}
	}
}

module.exports = { TestSeamlessClient };
