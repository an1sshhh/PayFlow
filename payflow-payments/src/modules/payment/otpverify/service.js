const Order = require('../../../database/models/order');
const { axios } = require('../../../shared/axios/axiosLogger');

/**
 * Verifies OTP for a given order.
 * @param {Object} reqBody - The request body containing orderid, urlValue, transId, OTP, authValue.
 * @returns {Object} - Result object with status and response data.
 */
async function verifyOtpService(reqBody) {
	if (!reqBody) {
		return {
			success: false,
			statusCode: 400,
			message: 'Invalid Request',
		};
	}

	const order_details = await Order.findById(reqBody.orderid, {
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

	if (!order_details) {
		return {
			success: false,
			statusCode: 404,
			message: 'Invalid Order',
		};
	}

	const OTPurl = `${reqBody.urlValue}/confirm?quid=${reqBody.transId}&otp=${reqBody.OTP}`;
	const options = {
		method: 'GET',
		url: OTPurl,
		headers: {
			authenticate: reqBody.authValue,
			Accept: 'application/json',
			'Content-Type': 'application/json',
		},
	};

	try {
		const response = await axios(options);
		const resp = response.data;

		await Order.updateOne({ _id: reqBody.orderid }, { acquirer_transaction_id: resp.txnId });

		return {
			success: true,
			data: resp,
		};
	} catch (error) {
		return {
			success: false,
			statusCode: 502,
			message: error.message || 'OTP verification failed',
		};
	}
}

module.exports = { verifyOtpService };
