const crypto = require('crypto');

const request = require('request');

const REFUND_URL = 'https://tanya-live.cogentmind.tech/v1/upicollection/transaction/refund';

const public_key = '';

const private_key = '';

const passphrase = '1asgun4v3x';

function getAuthToken(mobileNo) {
	const options = {
		method: 'GET',
		url: `https://secure.ismartpay.co.in/api/generate/token/${mobileNo}`,
		headers: { 'Content-Type': 'application/json' },
	};

	return new Promise((resolve) =>
		request(options, (error, response) => {
			if (error) return resolve({});
			try {
				resolve(JSON.parse(response.body));
			} catch {
				resolve({});
			}
		})
	);
}

function callRefundApi(auth, encryptedData, encryptedKey, encryptedIv) {
	const options = {
		method: 'POST',
		url: REFUND_URL,
		headers: {
			Authorization: auth.userdata.accesstoken,
			'user-id': auth.userdata['user-id'],
			'end-user-ip': '127.0.0.1',
			'end-user-lat': '28.5355',
			'end-user-long': '77.3910',
			'Content-Type': 'application/json',
		},
		body: JSON.stringify({ encryptedKey, encryptedIv, encryptedData }),
	};

	return new Promise((resolve) =>
		request(options, (error, response) => {
			if (error) return resolve({ status: false });
			try {
				const parse_response = JSON.parse(response.body);
				if (parse_response.statuscode === 'ERR') return resolve({ status: false });
				resolve({ status: true, parse_response });
			} catch {
				resolve({ status: false });
			}
		})
	);
}

function encryptRequest(val, key, iv) {
	const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);  //NOSONAR
	let encrypted = cipher.update(JSON.stringify(val), 'utf8', 'base64');
	encrypted += cipher.final('base64');
	return encrypted;
}

function encryptKey(data) {
	const pubKey = crypto.createPublicKey(public_key);
	return crypto
		.publicEncrypt({ key: pubKey, padding: crypto.constants.RSA_PKCS1_PADDING }, Buffer.from(data))
		.toString('base64');
}

function decryptKey(data) {
	return crypto
		.privateDecrypt({ key: private_key, passphrase, padding: crypto.constants.RSA_PKCS1_PADDING }, Buffer.from(data))
		.toString();
}

function decryptResponse(encrypted, key, iv) {
	const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
	let decrypted = decipher.update(encrypted, 'base64', 'utf8');
	decrypted += decipher.final('utf8');
	return decrypted;
}

module.exports = {
	getAuthToken,
	callRefundApi,
	encryptRequest,
	encryptKey,
	decryptKey,
	decryptResponse,
};
