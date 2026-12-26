const crypto = require('crypto');

const cookieParser = require('cookie-parser');

const Adobe = require('./adobe');
const { AUD, decryptCheckoutPayload } = require('../../shared/utils/checkoutCrypto.js');

// Function to encrypt email using SHA-256
function encryptEmail(email) {
	const hash = crypto.createHash('sha256');
	hash.update(email);
	return hash.digest('hex');
}

let user = {
	type: 'Anonymous',
	customerID: '',
};

const pageInfo = {
	pageName: 'Hotel Payment Page',
	siteSection: 'Hotel Booking Flow',
	language: 'en',
	journeyFlow: 'Hotel Booking Flow',
	projectName: 'Hotel',
	lob: 'Hotel',
};

// Payloads are checkout JWEs (see shared/utils/checkoutCrypto.js), bound to this endpoint and to the order's referenceID.
const referenceIdOf = (data) => data.referenceID;

function setUserDetails(req) {
	const cookiesObject = {};
	const cookies = cookieParser.JSONCookies(req.headers.cookie);
	const cookiesArray = cookies.split('; ');

	cookiesArray.forEach((cookie) => {
		const [key, value] = cookie.split('=');
		cookiesObject[key] = value;
	});
	const auth_token_Data = cookiesObject['auth_token'] ? cookiesObject['auth_token'] : '';
	let user_type = '',
		auth_token = '';
	if (auth_token_Data) {
		const auth_token_String = auth_token_Data === 'undefined' ? '' : JSON.parse(auth_token_Data);
		const user_type_Data = cookiesObject['role_details'] ? cookiesObject['role_details'] : '';
		const user_type_Data_String = auth_token_Data === 'undefined' ? 'Anonymous' : JSON.parse(user_type_Data);
		user_type = user_type_Data_String.roleCode ? user_type_Data_String.roleCode : '';
		auth_token = auth_token_String.token ? encryptEmail(auth_token_String.token) : '';
	} else {
		return ((user.type = 'Anonymous'), (user.customerID = ''));
	}

	return ((user.type = user_type), (user.customerID = auth_token));
}

module.exports.payNowAdobe = async function (req, res) {
	let eventInfo = {
		name: 'Pay Now',
		// position: "Review booking",
		// component: ""
	};

	let customerInfo;
	try {
		customerInfo = decryptCheckoutPayload(req.body.encrypted_data, {
			aud: AUD.ADOBE_PAY_NOW,
			tid: referenceIdOf,
			requestId: req.requestId,
		});
	} catch (err) {
		console.error('Decryption failed:', err);
		return res.status(400).send({ error: 'Invalid encrypted data' });
	}

	setUserDetails(req);

	let payment = {
		referenceID: customerInfo.referenceID,
		price: customerInfo.price,
		totalDiscount: customerInfo.totalDiscount,
		discountAppliedCount: customerInfo.discountAppliedCount,
		hotelTaxes: customerInfo.hotelTaxes ? customerInfo.hotelTaxes : '0',
		transactionId: customerInfo.transactionId,
	};
	let paymentInitiate = '1';
	let paymentMethod = customerInfo.adobe_pay_type;
	let sessionExpire = customerInfo.session_expire;
	try {
		let adobeData = {
			page: {
				pageInfo,
				payment,
				error: {},
				eventInfo,
			},
			user: {
				...user,
			},
			payment: {
				paymentInitiate: paymentInitiate,
				paymentMethod: paymentMethod,
			},
			sessionExpire: sessionExpire,
			interactionType: 'Link/ButtonClick',
			event: 'PayNow',
		};

		const commonData = await Adobe.pageInteractions(pageInfo, eventInfo, adobeData.user);

		let combined = {};
		if (commonData) {
			combined = await Adobe.deepMergeObject(commonData, adobeData);
		}

		res.send(combined);
	} catch (error) {
		console.log('adobe err:', error);

		res.send(error);
	}
};

module.exports.page_load = async function (req, res) {
	let customerInfo;
	try {
		customerInfo = decryptCheckoutPayload(req.body.encrypted_data, {
			aud: AUD.ADOBE_PAGE_LOAD,
			tid: referenceIdOf,
			requestId: req.requestId,
		});
	} catch (err) {
		console.error('Decryption failed:', err);
		return res.status(400).send({ error: 'Invalid encrypted data' });
	}

	setUserDetails(req);
	let payment = {
		referenceID: customerInfo.referenceID,
		price: customerInfo.price,
		totalDiscount: customerInfo.totalDiscount,
		discountAppliedCount: customerInfo.discountAppliedCount,
		hotelTaxes: customerInfo.hotelTaxes ? customerInfo.hotelTaxes : '0',
	};

	try {
		let adobeData = {
			page: {
				pageInfo,
				payment,
				error: {},
				// eventInfo,
			},
			user: {
				...user,
			},
			interactionType: 'Pageload Hotel',
			event: 'pageload_hotel',
		};

		const commonData = await Adobe.pageInteractions(
			pageInfo,
			// eventInfo,
			adobeData.user
		);

		let combined = {};
		if (commonData) {
			combined = await Adobe.deepMergeObject(commonData, adobeData);
		}

		res.send(combined);
	} catch (error) {
		console.log('adobe err:', error);

		res.send(error);
	}
};
