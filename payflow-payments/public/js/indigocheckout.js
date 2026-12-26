// Crypto utilities for client-side encryption
class CryptoUtils {
	constructor(encryptionKey) {
		this.ENCRYPTION_KEY = encryptionKey;
		this.IV_LENGTH = 16; // AES block size
	}

	hexToArrayBuffer(hex) {
		const bytes = new Uint8Array(hex.length / 2);
		for (let i = 0; i < hex.length; i += 2) {
			bytes[i / 2] = parseInt(hex.substr(i, 2), 16);
		}
		return bytes.buffer;
	}

	arrayBufferToBase64(buffer) {
		const bytes = new Uint8Array(buffer);
		let binary = '';
		for (let i = 0; i < bytes.byteLength; i++) {
			binary += String.fromCharCode(bytes[i]);
		}
		return btoa(binary);
	}

	async encrypt(text) {
		try {
			const iv = crypto.getRandomValues(new Uint8Array(this.IV_LENGTH));
			const key = await crypto.subtle.importKey(
				'raw',
				this.hexToArrayBuffer(this.ENCRYPTION_KEY),
				{ name: 'AES-CBC' },
				false,
				['encrypt']
			);

			const encodedText = new TextEncoder().encode(text);
			const encryptedBuffer = await crypto.subtle.encrypt({ name: 'AES-CBC', iv: iv }, key, encodedText);

			const ivBase64 = this.arrayBufferToBase64(iv);
			const encryptedBase64 = this.arrayBufferToBase64(encryptedBuffer);

			return `${ivBase64}:${encryptedBase64}`;
		} catch (error) {
			console.error('Encryption error:', error);
			throw error;
		}
	}

	async encryptJSON(jsonObject) {
		const jsonString = JSON.stringify(jsonObject);
		return await this.encrypt(jsonString);
	}
}

function selectNetBank(bankName, bankcode, bankImgPath) {
	document.getElementById('netbanking_code').value = bankcode;
	if (bankcode) {
		document.getElementById('submit').disabled = false;
		let btn = document.getElementById('submit_nb_btn_a');
		btn.classList.remove('disable');
		btn.disabled = false;
	}
}

function performSearch() {
	document.getElementById('submit').disabled = true;
	let btn = document.getElementById('submit_nb_btn_a');
	btn.classList.add('disable');
	btn.disabled = true;

	let searchInput = document.getElementById('searchInput').value.toLowerCase();
	let totalbanks = document.getElementById('totalbanks').value;

	for (let i = 0; i < totalbanks; i++) {
		let bankName = document
			.getElementById('banktiles' + i)
			.querySelector('.bank-name')
			.innerText.toLowerCase();

		if (bankName.includes(searchInput)) {
			document.getElementById('submit').disabled = false;
			btn.classList.remove('disable');
			btn.disabled = false;

			if (searchInput === '' && document.getElementById('netbanking_code').value === '') {
				document.getElementById('submit').disabled = true;
				btn.classList.add('disable');
				btn.disabled = true;
			}

			document.getElementById('banktiles' + i).style.display = 'block';
		} else {
			document.getElementById('banktiles' + i).style.display = 'none';

			if (searchInput === '' && document.getElementById('netbanking_code').value) {
				document.getElementById('submit').disabled = false;
				btn.classList.remove('disable');
				btn.disabled = false;
			}
		}
	}
}

function selectWallet(walletid, walletCode) {
	let curbtns = document.getElementById('wallet_' + walletid);
	curbtns.value = walletid;
	curbtns.classList.add('active_wallet');

	document.getElementById('wallet_code').value = walletCode;
	if (walletCode) {
		let btn = document.getElementById('submit_wallet_btn_a');
		btn.classList.remove('disable');
	}
}

function checkUPIValue() {
	let upiid = document.getElementById('upi_id').value;
	if (upiid) {
		document.getElementById('error_upi').style.display = 'none';
	}

	let upiid_mob = document.getElementById('upi_mob_id').value;
	if (upiid_mob) {
		document.getElementById('error_upi_mob').style.display = 'none';
	}
}

function hidePay() {
	document.getElementById('mobilepay').style.display = 'none';
}

function shownetBankPay() {
	let mobilepay = document.getElementById('mobilepay');
	mobilepay.disabled = false;
	mobilepay.classList.remove('disable');
	mobilepay.style.display = 'block';
	document.getElementById('paytype_mob').value = 'NETBANKING';
	if (document.getElementById('Error_message_nb_mob') !== null) {
		document.getElementById('Error_message_nb_mob').innerHTML = '';
	}
	if (document.getElementById('Error_message_walt_mob') !== null) {
		document.getElementById('Error_message_walt_mob').innerHTML = '';
	}
}

function redirect(url) {
	window.location.replace(url);
}

function shownetUPIPay() {
	let mobilepay = document.getElementById('mobilepay');
	mobilepay.disabled = false;
	mobilepay.classList.remove('disable');
	mobilepay.style.display = 'none';
	document.getElementById('paytype_mob').value = 'UPI';
	if (document.getElementById('Error_message_nb_mob') !== null) {
		document.getElementById('Error_message_nb_mob').innerHTML = '';
	}
	if (document.getElementById('Error_message_walt_mob') !== null) {
		document.getElementById('Error_message_walt_mob').innerHTML = '';
	}
}

function shownetWalletPay() {
	let mobilepay = document.getElementById('mobilepay');
	mobilepay.disabled = false;
	mobilepay.classList.remove('disable');
	mobilepay.style.display = 'block';
	document.getElementById('paytype_mob').value = 'WALLETS';
	if (document.getElementById('Error_message_nb_mob') !== null) {
		document.getElementById('Error_message_nb_mob').innerHTML = '';
	}
	if (document.getElementById('Error_message_walt_mob') !== null) {
		document.getElementById('Error_message_walt_mob').innerHTML = '';
	}
}

function updateSelect() {
	let mobilepay = document.getElementById('mobilepay');
	mobilepay.classList.remove('disable');
	let radios = document.getElementsByName('banks');
	let selectedValue = '';
	for (const radio of radios) {
		if (radio.checked) {
			selectedValue = radio.value;
			break;
		}
	}
	document.getElementById('netbanking_code_mob').value = selectedValue;
	let selectElement = document.getElementById('selectOption');
	selectElement.value = selectedValue;
}

function handleOptionChange(selectElement) {
	let mobilepay = document.getElementById('mobilepay');
	mobilepay.disabled = false;
	mobilepay.classList.remove('disable');
	mobilepay.style.display = 'none';
	let selectedValue = selectElement.value;
	document.getElementById('netbanking_code_mob').value = selectedValue;
	if (selectedValue == 'default') {
		mobilepay.style.display = 'none';
	} else {
		mobilepay.style.display = 'block';
		let x = document.getElementById('error_net_mob');
		x.style.display = 'none';
		selectElement = document.getElementById('selectOption');
		let selectedOption = selectElement.options[selectElement.selectedIndex].value; //AXIS
		document.getElementById('netbanking_code_mob').value = selectedOption;
		let radioElement = document.getElementById(selectedOption); // input of axis
		radioElement.checked = true;
		document.querySelectorAll('.bank').forEach((label) => {
			label.classList.remove('active');
		});
		radioElement.closest('label').classList.add('active');
	}
}

function handleWalletOptionChange(selectElement) {
	let mobilepay = document.getElementById('mobilepay');
	mobilepay.disabled = false;
	mobilepay.classList.remove('disable');
	mobilepay.style.display = 'none';
	let selectedValue = selectElement.value;
	document.getElementById('wallet_code_mob').value = selectedValue;
	if (selectedValue == 'default') {
		mobilepay.style.display = 'none';
	} else {
		mobilepay.style.display = 'block';
		let x = document.getElementById('error_wallet_mob');
		x.style.display = 'none';
	}
}

function verifyVAP(orderid, trans_id, key, api_key, ord_url) {
	let upiid = document.getElementById('upi_id').value;
	let verifyBtn = document.getElementById('verifyvpa');
	verifyBtn.textContent = 'Please wait...';
	verifyBtn.disabled = true;
	let data = {
		upi_id: upiid,
		api_key: api_key,
		ord_url: ord_url,
	};
	let myPassword = key;
	let encrypted_data = CryptoUtils.encrypt(JSON.stringify(data), myPassword);
	fetch('/api/payment/upi/verifyvpa', {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: 'encrypted_data=' + encodeURIComponent(encrypted_data),
	})
		.then((response) => response.json())
		.then((resp) => {
			const eventData = {
				order_id: trans_id,
				event: 'Verify UPI',
				event_data: '',
				event_req: data,
				event_response: resp,
			};
			clickevent_call(eventData);
			if (resp.data.status == 'VALID') {
				let x = document.getElementById('error_upi');
				x.style.display = 'none';
				document.getElementById('tickimg').style.display = 'block';
			} else {
				let x = document.getElementById('error_upi');
				x.style.display = 'block';
				document.getElementById('tickimg').style.display = 'none';
				verifyBtn.textContent = 'Verify & Pay';
				verifyBtn.disabled = false;
			}
		})
		.catch((error) => {
			console.error('Error:', error);
			const eventData = {
				order_id: trans_id,
				event: 'Verify UPI',
				event_data: '',
				event_req: data,
				event_response: error,
			};
			clickevent_call(eventData);
		});
}

function verifyVAP_MOB(orderid, trans_id, key, api_key, ord_url) {
	document.getElementById('paytype_mob').value = 'UPI';
	let upiid = document.getElementById('upi_mob_id').value;
	let verifyBtnMob = document.getElementById('verifyvpa_mob');
	verifyBtnMob.textContent = 'Please wait...';
	verifyBtnMob.disabled = true;
	let data = {
		upi_id: upiid,
		api_key: api_key,
		ord_url: ord_url,
	};
	let myPassword = key;
	let encrypted_data = CryptoUtils.encrypt(JSON.stringify(data), myPassword);
	let event_data = data;
	fetch('/api/payment/upi/verifyvpa', {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: 'encrypted_data=' + encodeURIComponent(encrypted_data),
	})
		.then((response) => response.json())
		.then((data) => {
			const eventData = {
				order_id: trans_id,
				event: 'Verify UPI MOB',
				event_data: '',
				event_req: event_data,
				event_response: data,
			};
			clickevent_call(eventData);
			if (data.data.status == 'VALID') {
				let x = document.getElementById('error_upi_mob');
				x.style.display = 'none';
				document.getElementById('tickimg_mob').style.display = 'block';
				verifyBtnMob.textContent = 'Verified';
				verifyBtnMob.classList.add('btn-primary_verified');
				document.getElementById('mobilepay').style.display = 'block';
			} else {
				let x = document.getElementById('error_upi_mob');
				x.style.display = 'block';
				document.getElementById('tickimg_mob').style.display = 'none';
				verifyBtnMob.textContent = 'Verify';
				verifyBtnMob.disabled = false;
			}
		})
		.catch((error) => {
			console.error('Error:', error);
			const eventData = {
				order_id: trans_id,
				event: 'Verify UPI MOB',
				event_data: '',
				event_req: event_data,
				event_response: error,
			};
			clickevent_call(eventData);
		});
}

function paynowAdobeCall(customertinfo, key) {
	let encrypted_data = CryptoUtils.encrypt(JSON.stringify(customertinfo), key);
	fetch('/api/adobe/payNowAdobe', {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: 'encrypted_data=' + encodeURIComponent(encrypted_data),
	})
		.then((response) => response.json())
		.then((data) => {
			window.adobeDataLayer = window.adobeDataLayer || [];
			window.adobeDataLayer.push(data);
		})
		.catch((error) => {
			console.error('data in error::::', error);
			const errData = error.responseText ? JSON.parse(error.responseText) : '';
			if (errData.redirection_url) {
				window.location.replace(errData.redirection_url);
			} else if (errData.failed_url) {
				window.location.replace(errData.failed_url);
			}
		});
}

function page_loadCall(customertinfo, key) {
	let encrypted_data = CryptoUtils.encrypt(JSON.stringify(customertinfo), key);
	fetch('/api/adobe/page_load', {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: 'encrypted_data=' + encodeURIComponent(encrypted_data),
	})
		.then((response) => response.json())
		.then((data) => {
			window.adobeDataLayer = window.adobeDataLayer || [];
			window.adobeDataLayer.push(data);
		})
		.catch((error) => {
			const errData = error.responseText ? JSON.parse(error.responseText) : '';
			if (errData.redirection_url) {
				window.location.replace(errData.redirection_url);
			} else if (errData.failed_url) {
				window.location.replace(errData.failed_url);
			}
		});
}

// Helper functions to reduce cognitive complexity of payment functions
function getElementValue(id, fallback = '') {
	const element = document.getElementById(id);
	return element ? element.value : fallback;
}

function createCustomerInfo() {
	return {
		customerid: '',
		firstName: getElementValue('firstName'),
		lastName: getElementValue('lastName'),
		email: getElementValue('email'),
		phone: getElementValue('phone'),
		referenceID: getElementValue('reference_id'),
		price: getElementValue('price', 0),
		totalDiscount: getElementValue('total_discount', 0),
		discountAppliedCount: getElementValue('discount_applied_count', 0),
		hotelTaxes: getElementValue('hotel_taxes', 0),
		transactionId: getElementValue('transaction_id'),
		session_expire: (() => {
			const timestamp = Number(localStorage.getItem('expirationTime'));
			const date = new Date(timestamp);
			return `${date.getHours()}:${date.getMinutes()}:${date.getSeconds()}`;
		})(),
		adobe_pay_type: (() => {
			const activeTab = document.querySelector('.tablinks.active');
			if (!activeTab) return '';
			const interest = activeTab.getAttribute('data-interest');
			if (interest === 'NETBANKING') return 'NB';
			if (interest === 'WALLETS') return 'WL';
			return interest;
		})(),
	};
}

function updateSubmitButtonsLoading() {
	const submitNbBtn = document.getElementById('submit_nb_btn_a');
	const submitWalletBtn = document.getElementById('submit_wallet_btn_a');
	const submitBtn = document.getElementById('submit');

	if (submitNbBtn) submitNbBtn.textContent = 'Please wait...';
	if (submitWalletBtn) submitWalletBtn.textContent = 'Please wait...';
	if (submitBtn) submitBtn.disabled = true;
}

function resetSubmitButtons() {
	const submitNbBtn = document.getElementById('submit_nb_btn_a');
	const submitWalletBtn = document.getElementById('submit_wallet_btn_a');

	if (submitNbBtn) {
		submitNbBtn.classList.add('disable');
		submitNbBtn.disabled = true;
		submitNbBtn.textContent = 'Pay Now';
	}
	if (submitWalletBtn) {
		submitWalletBtn.classList.add('disable');
		submitWalletBtn.textContent = 'Pay Now';
	}
}

function processCardPayment(payType) {
	const cardType = document.querySelector('input[name="rdcardtype"]:checked')?.value;
	const cardType1 = cardType === 'option1' ? 'CC' : 'DC';
	const cardNumber = document.getElementById('card_number').value.replace(/ /g, '');
	const expDate = document.getElementById('exp_date').value;
	const cardCvv = document.getElementById('card_cvv').value;
	const cardHolderName = document.getElementById('card_holder_name').value;
	const savedCard = document.getElementById('saved_card').checked ? 1 : 0;

	if (!cardNumber) {
		document.getElementById('errorrow').innerHTML = 'Please enter a card number';
		return { isValid: false, data: null };
	}

	if (cardType && cardNumber && expDate && cardCvv && cardHolderName) {
		return {
			isValid: true,
			data: {
				pay_type: payType,
				card_type: cardType1,
				card_number: cardNumber,
				exp_date: expDate,
				card_cvv: cardCvv,
				card_holder_name: cardHolderName,
				saved_card_flag: savedCard,
			},
		};
	}
	return { isValid: false, data: null };
}

function processUpiWalletsPayment(payType) {
	const upiId = document.getElementById('upi_id').value;
	const walletMethod = document.querySelector('ul#wallet_method li.active_wallet')?.dataset.interest;
	const validateUpi = validateUPIForm();

	if (upiId || walletMethod) {
		return {
			isValid: validateUpi || !!walletMethod,
			data: {
				pay_type: payType,
				upi_id: upiId,
				wallet_method: walletMethod,
			},
		};
	}
	return { isValid: false, data: null };
}

function processWalletsPayment(payType) {
	const walletMethod = getElementValue('wallet_code');
	if (walletMethod) {
		return {
			isValid: true,
			data: {
				pay_type: payType,
				wallet_method: walletMethod,
			},
		};
	}
	return { isValid: false, data: null };
}

function processUpiPayment(payType) {
	const upiId = getElementValue('upi_id');
	if (upiId) {
		return {
			isValid: true,
			data: {
				pay_type: payType,
				upi_id: upiId,
			},
		};
	}
	return { isValid: false, data: null };
}

function processNetbankingPayment(payType) {
	const mopTypeNetbank = getElementValue('netbanking_code');
	if (mopTypeNetbank) {
		return {
			isValid: true,
			data: {
				pay_type: payType,
				netbank_name: mopTypeNetbank,
			},
		};
	}
	return { isValid: false, data: null };
}

function getPaymentData(payType) {
	switch (payType) {
		case 'CARDS':
			return processCardPayment(payType);
		case 'UPI_N_WALLETS':
			return processUpiWalletsPayment(payType);
		case 'WALLETS':
			return processWalletsPayment(payType);
		case 'UPI':
			return processUpiPayment(payType);
		case 'NETBANKING':
			return processNetbankingPayment(payType);
		default:
			return { isValid: false, data: null };
	}
}

function handlePaymentResponse(response, transid, eventDataCall) {
	return response.json().then((resp) => {
		clickevent_call({
			order_id: transid,
			event: 'Pay Now',
			event_data: {},
			event_req: eventDataCall,
			event_response: resp,
		});
		if (resp?.payment_link) location.href = resp.payment_link;
	});
}

function handlePaymentError(error, transid, eventDataCall) {
	const errMsg = error.responseText ? JSON.parse(error.responseText) : {};
	const msg = errMsg.message || 'Invalid Request Please try any other bank or payment method.';

	document.getElementById('Error_message_nb').innerHTML = msg;
	document.getElementById('Error_message_walt').innerHTML = msg;

	clickevent_call({
		order_id: transid,
		event: 'Pay Now',
		event_data: {},
		event_req: eventDataCall,
		event_response: error,
	});

	resetSubmitButtons();

	if (errMsg.redirection_url) window.location.replace(errMsg.redirection_url);
	if (errMsg.failed_url) window.location.replace(errMsg.failed_url);
}

function processUpiWalletsPaymentMob(payType) {
	const upiId = document.getElementById('upi_id').value;
	const walletMethod = document.querySelector('ul#wallet_method li.active_wallet')?.dataset.interest;

	if (upiId || walletMethod) {
		const validateUpi = validateUPIForm();
		return {
			isValid: validateUpi || !!walletMethod,
			data: {
				pay_type: payType,
				upi_id: upiId,
				wallet_method: walletMethod,
			},
		};
	}
	return { isValid: false, data: null };
}

function processWalletsPaymentMob(payType) {
	const walletMethod = document.getElementById('wallet_code_mob').value;
	const errorElement = document.getElementById('error_wallet_mob');

	if (walletMethod) {
		if (errorElement) errorElement.style.display = 'none';
		return {
			isValid: true,
			data: {
				pay_type: payType,
				wallet_method: walletMethod,
			},
		};
	} else {
		if (errorElement) errorElement.style.display = 'block';
		return { isValid: false, data: null };
	}
}

function processUpiPaymentMob(payType) {
	const upiId = document.getElementById('upi_mob_id').value;
	if (upiId) {
		return {
			isValid: true,
			data: {
				pay_type: payType,
				upi_id: upiId,
			},
		};
	}
	return { isValid: false, data: null };
}

function processNetbankingPaymentMob(payType) {
	const mopTypeNetbank = document.getElementById('netbanking_code_mob').value;
	const errorElement = document.getElementById('error_net_mob');

	if (mopTypeNetbank) {
		if (errorElement) errorElement.style.display = 'none';
		return {
			isValid: true,
			data: {
				pay_type: payType,
				netbank_name: mopTypeNetbank,
			},
		};
	} else {
		if (errorElement) errorElement.style.display = 'block';
		return { isValid: false, data: null };
	}
}

function getPaymentDataMob(payType) {
	switch (payType) {
		case 'CARDS':
			return processCardPayment(payType);
		case 'UPI_N_WALLETS':
			return processUpiWalletsPaymentMob(payType);
		case 'WALLETS':
			return processWalletsPaymentMob(payType);
		case 'UPI':
			return processUpiPaymentMob(payType);
		case 'NETBANKING':
			return processNetbankingPaymentMob(payType);
		default:
			return { isValid: false, data: null };
	}
}

function handlePaymentErrorMob(error, transid, eventDataCall, mobilepay) {
	console.error('error occured', error);
	const errMsg = error.responseText ? JSON.parse(error.responseText) : {};
	console.error('error err_msg mob', errMsg);

	const errorMessage = errMsg?.message
		? errMsg.message + ' Please try any other bank or payment method.'
		: 'Invalid Request Please try any other bank or payment method.';

	document.getElementById('Error_message_nb_mob').innerHTML = errorMessage;
	document.getElementById('Error_message_walt_mob').innerHTML = errorMessage;

	clickevent_call({
		order_id: transid,
		event: 'Pay Now',
		event_data: {},
		event_req: eventDataCall,
		event_response: error,
	});

	mobilepay.classList.add('disable');
	mobilepay.textContent = 'Pay Now';

	const errData = error.responseText ? JSON.parse(error.responseText) : {};
	if (errData.redirection_url) {
		window.location.replace(errData.redirection_url);
	} else if (errData.failed_url) {
		window.location.replace(errData.failed_url);
	}
}

function proceedToPayment(orderid, key, transid) {
	const customerinfo = createCustomerInfo();
	updateSubmitButtonsLoading();
	paynowAdobeCall(customerinfo, key);

	const payType = document.querySelector('.tablinks.active')?.getAttribute('data-interest');
	const paymentResult = getPaymentData(payType);

	if (paymentResult.isValid) {
		paymentResult.data.orderid = orderid;
		const encryptedData = CryptoUtils.encrypt(JSON.stringify(paymentResult.data), key);
		const eventDataCall = paymentResult.data;

		fetch('/core/payment/process/hosted/page', {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: 'encrypted_data=' + encodeURIComponent(encryptedData),
		})
			.then((response) => handlePaymentResponse(response, transid, eventDataCall))
			.catch((error) => handlePaymentError(error, transid, eventDataCall));
	}
}

function proceedToPayment_formob(orderid, key, transid) {
	const customerid = '';
	const firstName = document.getElementById('firstName').value;
	const lastName = document.getElementById('lastName').value;
	const email = document.getElementById('email').value;
	const phone = document.getElementById('phone').value;
	const customerinfo = { customerid, firstName, lastName, email, phone };

	paynowAdobeCall(customerinfo, key);

	const errorTnc = document.getElementById('error_tnc');
	if (errorTnc) errorTnc.style.display = 'none';

	const mobilepay = document.getElementById('mobilepay');
	mobilepay.disabled = true;
	mobilepay.textContent = 'Please wait...';

	const payType = document.getElementById('paytype_mob').value;
	const paymentResult = getPaymentDataMob(payType);

	if (paymentResult.isValid) {
		paymentResult.data.orderid = orderid;
		const encryptedData = CryptoUtils.encrypt(JSON.stringify(paymentResult.data), key);
		const eventDataCall = paymentResult.data;

		fetch('/core/payment/process/hosted/page', {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: 'encrypted_data=' + encodeURIComponent(encryptedData),
		})
			.then((response) => response.json())
			.then((data) => {
				const eventData = {
					order_id: transid,
					event: 'Pay Now',
					event_data: {},
					event_req: eventDataCall,
					event_response: data,
				};
				clickevent_call(eventData);
				if (data?.payment_link) {
					location.href = data.payment_link;
				}
			})
			.catch((error) => handlePaymentErrorMob(error, transid, eventDataCall, mobilepay));
	} else {
		mobilepay.textContent = 'Pay Now';
	}
}

function onchangeupi() {
	let validate = true;
	let x = document.getElementById('upi_id').value;
	let match = /^[\w.-]+@[\w.-]+$/;
	validate = match.test(x);
	if (!validate) {
		let x = document.getElementById('error_upi');
		x.style.display = 'block';
		document.getElementById('tickimg').style.display = 'none';
	} else {
		let x = document.getElementById('error_upi');
		x.style.display = 'none';
		document.getElementById('tickimg').style.display = 'block';
	}
}

function validateUPIForm() {
	let validate = true;
	let x = document.getElementById('upi_id').value;
	if (x) {
		let match = /^[\w.-]+@[\w.-]+$/;
		validate = match.test(x);
		if (!validate) {
			let x = document.getElementById('error_upi');
			x.style.display = 'block';
		} else {
			let x = document.getElementById('error_upi');
			x.style.display = 'none';
		}
		return validate;
	} else {
		let x = document.getElementById('error_upi');
		x.style.display = 'block';
		return false;
	}
}

function clickevent_call(eventdata) {
	let event_data = JSON.stringify(eventdata);
	fetch('/api/clickevent', {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: 'data=' + encodeURIComponent(event_data),
	})
		.then((response) => response.json())
		.catch((error) => {
			console.error('response in click event', error);
		});
}
