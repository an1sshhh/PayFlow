const { encryptRequest, encryptKey, decryptKey, decryptResponse, getAuthToken, callRefundApi } = require('./utils');
const config = require('../../config');
const orders = require('../../database/models/order');

const ENC_KEY = config.secretKey;
const IV = config.iv;

async function processRefund(transactionIds) {
	const results = [];

	for (const transactionId of transactionIds) {
		const result = { transactionId, status: false };
		try {
			const order = await orders.findOne({ trans_id: transactionId }, { acquirer_info: 1 });
			if (!order?.acquirer_info?.MOBILE_NO) {
				result.message = 'Order/acquirer mobile not found';
				results.push(result);
				continue;
			}

			const auth = await getAuthToken(order.acquirer_info.MOBILE_NO);
			if (!auth?.userdata) {
				result.message = 'Auth token failure';
				results.push(result);
				continue;
			}

			const encRequest = encryptRequest({ transactionId, note: 'refund' }, ENC_KEY, IV);
			const encKey = encryptKey(ENC_KEY);
			const encIV = Buffer.from(IV).toString('base64');

			const refundResp = await callRefundApi(auth, encRequest, encKey, encIV);
			if (!refundResp.status) {
				result.message = 'Refund API error';
				results.push(result);
				continue;
			}

			const { encryptedKey, encryptedIv, encryptedData } = refundResp.parse_response;
			const decKey = decryptKey(Buffer.from(encryptedKey, 'base64'));
			const decIv = Buffer.from(encryptedIv, 'base64');
			const decData = Buffer.from(encryptedData, 'base64');

			const decrypted = decryptResponse(decData, decKey, decIv);
			const parsed = JSON.parse(decrypted);

			await orders.updateOne({ trans_id: transactionId }, { status: 'REFUNDED' });

			result.status = true;
			result.response = parsed;
		} catch (err) {
			result.error = err.message;
		}
		results.push(result);
	}

	return { status: true, results };
}

module.exports = { processRefund };
