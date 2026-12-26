const crypto = require('crypto');

const axios = require('axios');
const QRCode = require('qrcode');

function randomTxnId(min = 1_000_000_000, max = 100_000_000_000) {
	return crypto.randomInt(min, max);
}

function buildUpiUrl({ pa, pn, tn, tr, am, cu = 'INR', url }) {
	const params = new URLSearchParams({
		pa,
		pn,
		tn,
		tr,
		am: Number(am).toString(),
		cu,
	});
	if (url) params.append('url', url);
	return `upi://pay?${params.toString()}`;
}

function getQRData(data, transId, merchantName) {
	return new Promise((resolve, reject) => {
		QRCode.toDataURL(data, (err, url) => {
			if (err) return reject(new Error(err));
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

async function sendClickEvent(eventData) {
	try {
		await axios.post('/api/clickevent', { data: JSON.stringify(eventData) });
	} catch (error) {
		console.error(error);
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

async function generateQRCode(qr_name, qr_code, order) {
	try {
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

		const qr_result = await getQRData(upi_data, order.trans_id, qr_code);

		const eventData = {
			order_id: order.trans_id,
			event: 'Generate QR',
			event_data: {},
			event_req: upi_data,
			event_response: qr_result,
		};

		sendClickEvent(eventData);

		return {
			status: true,
			form: qr_result,
			upi_data: upi_data_direct,
		};
	} catch {
		return { status: false };
	}
}

module.exports = {
	prepareQrView,
	generateQRCode,
	// exporting helpers if you need tests
	randomTxnId,
	buildUpiUrl,
	getQRData,
	sendClickEvent,
};
