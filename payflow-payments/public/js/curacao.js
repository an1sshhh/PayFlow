// Curacao Payment Page JavaScript

// GA4: Track which card input fields have already been marked PASS
// Prevents re-firing payment_input_enter for the same field during the session
const _inputEnteredFields = {};

// =============================================================================
// DOM UTILITIES
// =============================================================================

/**
 * Returns the currently active payment method based on the selected tab.
 * Used to determine the active payment method for debugging/logging purposes.
 */
function getCurrentPaymentMethodCuracao() {
	const activeTab = document.querySelector('.active[id^="tab"]');
	const tabToMethod = {
		tabcards: 'cards',
		tabupiwallet: 'upi_wallet',
		tabbank: 'netbanking',
		tabqrcode: 'qrcode',
		tabbank_transfer: 'bank_transfer',
	};
	if (!activeTab) return '';
	return tabToMethod[activeTab.id] || 'unknown';
}

// =============================================================================
// PANEL & UI LOGIC
// =============================================================================

// Wait for page to be ready before initializing panels
function initializePanels() {
	// Only run if content is visible
	if (!document.documentElement.classList.contains('i18n-ready')) {
		setTimeout(initializePanels, 100);
		return;
	}

	const panels = [
		{ id: 'pnlcards', callback: handleCardPanel },
		{ id: 'pnlupiwallet', callback: () => swichPanel('pnlupiwallet') },
		{ id: 'pnlbank', callback: () => swichPanel('pnlbank') },
	];

	for (const panel of panels) {
		const element = document.getElementById(panel.id);
		if (element) {
			panel.callback();
			return;
		}
	}
}

function handleCardPanel() {
	const rdcardtype1 = document.getElementById('rdcardtype1');
	toggleVisibility(['selectCreditCard'], rdcardtype1);
	toggleVisibility(['selectDebitCard'], !rdcardtype1);
}

function swichPanel(type, trans_id, isUserClick) {
	hideAllPanels();
	deactivateAllTabs();
	let tab = getTabForType(type);
	let event_type = getEventTypeForType(type);
	handlePanelSpecificLogic(type);
	if (trans_id !== undefined) {
		logClickEvent(trans_id, event_type);
		// GA4: Custom event — payment_method_selected (only on user click, not page load)
		if (isUserClick) {
			const panelToMethod = {
				pnlcards: 'cards',
				pnlupiwallet: 'upi_wallet',
				pnlbank: 'netbanking',
				pnlqrcode: 'qrcode',
				pnlbank_transfer: 'bank_transfer',
			};
			GA4.trackPaymentMethodSelected({ payment_method: panelToMethod[type] || 'unknown' });
		}
	}
	activateTabAndPanel(tab, type);
}

function toggleVisibility(elementIds, isVisible) {
	elementIds.forEach((id) => {
		const element = document.getElementById(id);
		if (element) {
			element.style.display = isVisible ? 'block' : 'none';
		}
	});
}

function hideAllPanels() {
	const panels = ['pnlupiwallet', 'pnlcards', 'pnlbank', 'pnlqrcode', 'pnlbank_transfer'];
	panels.forEach((panel) => {
		const el = document.getElementById(panel);
		if (el) el.style.display = 'none';
	});
}

function deactivateAllTabs() {
	const tabs = ['tabupiwallet', 'tabcards', 'tabbank', 'tabqrcode', 'tabbank_transfer'];
	tabs.forEach((tab) => {
		const el = document.getElementById(tab);
		if (el) el.classList.remove('active');
	});
}

function getTabForType(type) {
	const tabMapping = {
		pnlupiwallet: 'tabupiwallet',
		pnlcards: 'tabcards',
		pnlbank: 'tabbank',
		pnlqrcode: 'tabqrcode',
		pnlbank_transfer: 'tabbank_transfer',
	};
	return tabMapping[type] || '';
}

function getEventTypeForType(type) {
	const eventTypeMapping = {
		pnlupiwallet: 'Click UPI and Wallet',
		pnlcards: 'Click CARDS',
		pnlbank: 'Click Netbanking',
		pnlqrcode: 'Click QR Code',
		pnlbank_transfer: 'Click Bank Transfer',
	};
	return eventTypeMapping[type] || '';
}

function handlePanelSpecificLogic(type) {
	const inhouseFlag = document.getElementById('inhouse_flag')?.value === 'true';
	const generateQrFlag = document.getElementById('generate_qr_flag')?.value === 'true';
	const bankTransferFlag = document.getElementById('bank_transfer_flag')?.value === 'true';
	const panelActions = {
		pnlupiwallet: () => handleUpiWalletPanel(inhouseFlag, generateQrFlag),
		pnlcards: () => handleCardsPanel(),
		pnlbank: () => handleBankPanel(inhouseFlag, generateQrFlag),
		pnlqrcode: () => handleQrCodePanel(generateQrFlag),
		pnlbank_transfer: () => handleBankTransferPanel(bankTransferFlag),
	};
	if (panelActions[type]) panelActions[type]();
}

function handleUpiWalletPanel(inhouseFlag, generateQrFlag) {
	if (inhouseFlag) {
		showElements(['utr_confirm', 'query_submit']);
		hideElements(['submit']);
	} else {
		hideElements(['utr_confirm', 'query_submit']);
		showElements(['submit']);
	}
}

function handleCardsPanel() {
	hideElements(['utr_confirm', 'query_submit']);
	showElements(['submit']);
}

function handleBankPanel(inhouseFlag, generateQrFlag) {
	if (inhouseFlag || generateQrFlag) {
		hideElements(['utr_confirm', 'query_submit']);
		showElements(['submit']);
	}
}

function handleQrCodePanel(generateQrFlag) {
	if (generateQrFlag) {
		showElements(['utr_confirm', 'query_submit']);
		hideElements(['submit']);
	} else {
		hideElements(['utr_confirm', 'query_submit']);
		showElements(['submit']);
	}
}

function handleBankTransferPanel(bankTransferFlag) {
	if (bankTransferFlag) {
		showElements(['utr_confirm', 'query_submit']);
		hideElements(['submit']);
	} else {
		hideElements(['utr_confirm', 'query_submit']);
		showElements(['submit']);
	}
}

function logClickEvent(trans_id, event_type) {
	const eventData = {
		order_id: trans_id,
		event: event_type,
		event_data: '',
		event_req: {},
		event_response: {},
	};
	clickevent_call(eventData);
}

function activateTabAndPanel(tab, type) {
	const tabEl = document.getElementById(tab);
	if (tabEl) tabEl.classList.add('active');
	const typeEl = document.getElementById(type);
	if (typeEl) typeEl.style.display = 'block';
}

function showElements(elementIds) {
	elementIds.forEach((id) => {
		const el = document.getElementById(id);
		if (el) el.style.display = 'block';
	});
}

function hideElements(elementIds) {
	elementIds.forEach((id) => {
		const el = document.getElementById(id);
		if (el) el.style.display = 'none';
	});
}

function toggleDropdown(elementId) {
	const element = document.getElementById(elementId);
	if (element) {
		element.style.display = element.style.display === 'block' ? 'none' : 'block';
	}
}

function toggleText() {
	toggleDropdown('optiondropdown');
}
function togglecredit() {
	toggleDropdown('optiondropdowncredit');
}
function toggledebit() {
	toggleDropdown('optiondropdowndebit');
}

function selectNetBank(bankName, bankcode, bankImgPath) {
	document.getElementById('netbanking_ul').value = bankName;
	document.getElementById('netbanking_code').value = bankcode;
	document.getElementById('test').innerHTML = `<img src="${bankImgPath}" alt="img" id="bankImg">`;
	const option = document.getElementById('optiondropdown');
	option.style.display = option.style.display === 'block' ? 'none' : 'block';
}

function selectcard(cardname) {
	document.getElementById('cardtype').value = cardname;
	const option = document.getElementById('optiondropdowncredit');
	option.style.display = option.style.display === 'block' ? 'none' : 'block';
}

function selectdebitcard(cardname) {
	document.getElementById('debitcardtype').value = cardname;
	const option = document.getElementById('optiondropdowndebit');
	option.style.display = option.style.display === 'block' ? 'none' : 'block';
}

function selectWallet(walletid, walletCode) {
	let btns = document.getElementsByClassName('wallet_options');
	for (const btn of btns) btn.classList.remove('active_wallet');
	let curbtns = document.getElementById('wallet_' + walletid);
	curbtns.value = walletid;
	curbtns.classList.add('active_wallet');
}

function onchangeupi() {
	let x = document.getElementById('upi_id').value;
	let match = /^[\w.-]+@[\w.-]+$/;
	let validate = match.test(x);
	let errorUpi = document.getElementById('error_upi');
	let tickimg = document.getElementById('tickimg');
	if (!validate) {
		errorUpi.style.display = 'block';
		tickimg.style.display = 'none';
	} else {
		errorUpi.style.display = 'none';
		tickimg.style.display = 'block';
	}
}
function onchangemobno() {
	let x = document.getElementById('mob_no').value;
	let match = /(996)?[6-9]\d{11}/;
	let validate = match.test(x);
	let errorMobno = document.getElementById('error_mobno');
	let tickimg = document.getElementById('tickimg');
	if (!validate) {
		errorMobno.style.display = 'block';
		tickimg.style.display = 'none';
	} else {
		errorMobno.style.display = 'none';
		tickimg.style.display = 'block';
	}
}

function validateUPIForm() {
	let x = document.getElementById('upi_id').value;
	let errorUpi = document.getElementById('error_upi');
	if (x) {
		let match = /^[\w.-]+@[\w.-]+$/;
		let validate = match.test(x);
		errorUpi.style.display = validate ? 'none' : 'block';
		return validate;
	} else {
		errorUpi.style.display = 'block';
		return false;
	}
}

function checkCardNumber() {
	let ccNum = document.getElementById('cardNumber').value.split(' ').join('');
	let visaRegEx = /^(?:4\d{12}(?:\d{3})?)$/;
	let mastercardRegEx = /^(?:5[1-5]\d{14})$/;
	let amexpRegEx = /^(?:3[47]\d{13})$/;
	let discovRegEx = /^(?:6(?:011|5\d\d)\d{12})$/;
	let diners_clubRegEx = /^3(?:0[0-5]|[68]\d)\d{11}$/;
	let isValid = false;
	let cardiconcc = document.getElementById('cardiconcc');
	if (visaRegEx.test(ccNum)) {
		isValid = true;
		cardiconcc.src = '/images/png/cards-icons/visa.png';
	} else if (mastercardRegEx.test(ccNum)) {
		isValid = true;
		cardiconcc.src = '/images/png/cards-icons/mastercard.png';
	} else if (amexpRegEx.test(ccNum)) {
		isValid = true;
		cardiconcc.src = '/images/png/cards-icons/american-express.png';
		document.getElementById('cardNumber').maxLength = 18;
		document.getElementById('cardCode').maxLength = 4;
	} else if (diners_clubRegEx.test(ccNum)) {
		isValid = true;
		cardiconcc.src = '/images/png/cards-icons/diners_club_card.png';
		document.getElementById('cardNumber').maxLength = 17;
		document.getElementById('cardCode').maxLength = 3;
	} else if (discovRegEx.test(ccNum)) {
		isValid = true;
	}
	if (isValid) {
		document.getElementById('cardNumber').style.color = '#027eb6';
		document.getElementById('valid_card').value = 'true';
		return true;
	} else if (ccNum == '') {
		document.getElementById('cardNumber').style.color = '#000';
		document.getElementById('submit').disabled = false;
		document.getElementById('valid_card').value = 'true';
	} else {
		document.getElementById('cardNumber').style.color = '#ff0000';
		document.getElementById('submit').disabled = false;
		document.getElementById('valid_card').value = 'false';
		let card_num = document.getElementById('num_lable');
		let labelText = card_num.textContent || card_num.innerText;
		document.getElementById('errorrowcard').innerHTML =
			labelText == 'Número de Tarjeta' ? 'Número de Tarjeta no Válido' : 'Invalid card Number';
		return false;
	}
}

function checkCardType(key) {
	let ccNum = document.getElementById('cardNumber').value.trim();
	document.getElementById('cardNumber').value = ccNum;
	let cardiconcc = document.getElementById('cardiconcc');
	if (ccNum.startsWith('4')) {
		cardiconcc.src = '/img/visa.png';
		document.getElementById('cardNumber').maxLength = 19;
		document.getElementById('cardCode').maxLength = 3;
		document.getElementById('card_flag').value = 'visa';
	} else if (/^(5[1-5]\d{14}|2[2-7]\d{12})$/.test(ccNum)) {
		cardiconcc.src = '/img/mastercard.png';
		document.getElementById('cardNumber').maxLength = 19;
		document.getElementById('cardCode').maxLength = 3;
		document.getElementById('card_flag').value = 'mastercard';
	} else if (/^3[47]/.test(ccNum)) {
		cardiconcc.src = '/img/american-express.png';
		document.getElementById('cardNumber').maxLength = 18;
		document.getElementById('cardCode').maxLength = 4;
		document.getElementById('card_flag').value = 'americanexpress';
	} else if (/^3(?:0[0-5]|[68]\d)\d{11}$/.test(ccNum)) {
		document.getElementById('cardNumber').maxLength = 17;
		document.getElementById('cardCode').maxLength = 3;
		document.getElementById('card_flag').value = 'dinersclubcard';
		cardiconcc.src = '/img/diners_club_card.png';
	} else {
		cardiconcc.src = '';
	}
	if (ccNum.length == 9) {
		const regex = /(\d)\s+(?=\d)/g;
		const subst = '$1';
		let bin_no = ccNum.replace(regex, subst);
		const myPassword = key;
		const encrypted_data = CryptoJS.AES.encrypt(JSON.stringify(bin_no), myPassword);
		fetch('/api/payment/binlist', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ encrypted_data: encrypted_data.toString() }),
		})
			.then((response) => response.json())
			.then((data) => {
				document.getElementById('cardinfo').style.display = 'flex';
				let typeText = document.getElementById('card_type');
				let txtLang = typeText.textContent || typeText.innerText;
				if (txtLang == 'TIPO:') {
					if (data.type == 'credit') data.type = 'crédito';
					if (data.type == 'debit') data.type = 'débito';
					if (data.brand == 'Traditional') data.brand = 'tradicional';
				}
				document.getElementById('type').innerHTML = data.type.toUpperCase();
				document.getElementById('brand').innerHTML = data.brand.toUpperCase();
				document.getElementById('bank').innerHTML = data.bank.toUpperCase();
			});
	}
	return true;
}

function addSlash(e) {
	let isMonthEntered1 = e.target.value;
	if (e.key >= 0 && e.key <= 9 && isMonthEntered1) {
		e.target.value = e.target.value + ' / ';
	}
}

function removeSlash(e) {
	const monthAndSlashRegex = /^\d{2} \/ $/;
	let isMonthAndSlashEntered = monthAndSlashRegex.exec(e.target.value);
	if (isMonthAndSlashEntered && e.key === 'Backspace') {
		e.target.value = e.target.value.slice(0, -3);
	}
}

function validateCardNumber(e) {
	document.getElementById('errorrowcard').innerHTML = '';
}

function validateName(e) {
	document.getElementById('errorrowholdername').innerHTML = '';
	let regex = /^[A-Za-z_ ']+( [A-Za-z']+)*$/;
	let str = String.fromCharCode(!e.charCode ? e.which : e.charCode);
	if (regex.test(str)) return true;
	e.preventDefault();
	return false;
}

function validateExpDate(e) {
	document.getElementById('errorrowexpiry').innerHTML = '';
	let regex = /^\/?\d+$/;
	let str = String.fromCharCode(!e.charCode ? e.which : e.charCode);
	if (regex.test(str)) return true;
	e.preventDefault();
	return false;
}

function filterFunction() {
	let input = document.getElementById('netbanking_ul');
	let filter = input.value.toUpperCase();
	const div = document.getElementById('optiondropdown');
	let a = div.getElementsByTagName('li');
	let img = document.getElementById('bankImg');
	for (const li of a) {
		const txtValue = li.textContent || li.innerText;
		if (txtValue.toUpperCase().indexOf(filter) > -1) {
			li.style.display = '';
			img.style.display = 'none';
		} else {
			li.style.display = 'none';
			img.style.display = 'none';
		}
	}
}

// Expiry date validation and formatting
document.addEventListener('DOMContentLoaded', function () {
	const expDateInput = document.getElementById('exp_date');
	if (expDateInput) {
		expDateInput.addEventListener('keyup', function (e) {
			if (e.key !== 'Backspace') {
				if (this.value.length === 2) {
					if (parseInt(this.value) >= 1 && parseInt(this.value) <= 12) {
						this.value = this.value + '/';
					} else {
						this.value = '';
					}
				}
			}
		});
	}
	const cardNumberInput = document.getElementById('cardNumber');
	if (cardNumberInput) {
		cardNumberInput.addEventListener('input', function () {
			this.value = this.value.replace(/\W/gi, '').replace(/(.{4})/g, '$1 ');
		});
	}
	const rdcardtype1 = document.getElementById('rdcardtype1');
	const rdcardtype2 = document.getElementById('rdcardtype2');
	[rdcardtype1, rdcardtype2].forEach(function (el) {
		if (el) {
			el.addEventListener('change', function () {
				// GA4: track which card sub-type the user selected
				var cardSubType = this.id === 'rdcardtype1' ? 'credit_card' : 'debit_card';
				GA4.trackPaymentMethodSelected({ payment_method: cardSubType });

				document.getElementById('cardNumber').value = '';
				document.getElementById('exp_date').value = '';
				document.getElementById('cardCode').value = '';
				document.getElementById('card_holder_name').value = '';
				document.getElementById('cardiconcc').src = '';
				document.getElementById('address').value = '';
				document.getElementById('city').value = '';
				document.getElementById('state').value = '';
				document.getElementById('zip_code').value = '';
				document.getElementById('errorrowcard').innerHTML = '';
				document.getElementById('errorrowexpiry').innerHTML = '';
				document.getElementById('errorrowcvv').innerHTML = '';
				document.getElementById('errorrowholdername').innerHTML = '';
				document.getElementById('error_expdate').style.display = 'none';
				document.getElementById('errorrowaddress').innerHTML = '';
				document.getElementById('errorrowcity').innerHTML = '';
				document.getElementById('errorrowstate').innerHTML = '';
				document.getElementById('errorrowzipcode').innerHTML = '';
				clearError();
			});
		}
	});
	if (expDateInput) {
		expDateInput.addEventListener('blur', function () {
			let input = this.value;
			let [month, year] = input.split('/').map(Number);
			if (!month || !year || month < 1 || month > 12) {
				this.value = '';
				return;
			}
			year = year < 100 ? 2000 + year : year;
			function isValidDate(month, year) {
				if (month === 2) {
					let isLeapYear = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
					return isLeapYear || input !== '29/02';
				}
				return true;
			}
			function isDateGreaterThanToday(month, year) {
				let inputDate = new Date(year, month - 1);
				let today = new Date();
				today.setHours(0, 0, 0, 0);
				return inputDate > today;
			}
			if (!isValidDate(month, year) || !isDateGreaterThanToday(month, year)) {
				this.value = '';
			} else {
				clearError();
			}
			function clearError() {
				let errorElement = document.getElementById('error_expdate');
				errorElement.style.display = 'none';
				errorElement.innerHTML = '';
				document.getElementById('exp_year_flag').value = 'false';
			}
		});
	}

	// GA4: Track per-field input completion — fire payment_input_enter with 'PASS'
	// for each card field when the user has entered a value and the field has no error.
	function _trackInputEnter(fieldId, paramKey) {
		var el = document.getElementById(fieldId);
		if (!el || _inputEnteredFields[paramKey]) return;
		var val = el.value.trim();
		if (fieldId === 'exp_date') {
			// Also validate expiry (curacao's blur handler already checks validity)
			var parts = val.split('/');
			var month = parseInt(parts[0]);
			var year = parseInt(parts[1] ? (parts[1].length === 2 ? 2000 + parseInt(parts[1]) : parseInt(parts[1])) : 0);
			if (!month || !year || month < 1 || month > 12) return;
			var d = new Date(year, month - 1);
			var today = new Date();
			today.setHours(0, 0, 0, 0);
			if (d <= today) return;
		}
		_inputEnteredFields[paramKey] = true;
		if (typeof GA4 !== 'undefined' && typeof GA4.trackPaymentInputEnter === 'function') {
			var params = {};
			params[paramKey] = 'PASS';
			GA4.trackPaymentInputEnter(params);
		}
	}

	['cardNumber', 'exp_date', 'cardCode', 'card_holder_name'].forEach(function (fieldId) {
		var el = document.getElementById(fieldId);
		if (el) {
			el.addEventListener('blur', function () {
				var paramKey = fieldId === 'cardNumber' ? 'card_number' : fieldId;
				_trackInputEnter(fieldId, paramKey);
			});
		}
	});
});

function proceedToQuery(orderid, key, trans_id) {
	let utrNumber = document.getElementById('utr_number').value;
	if (!utrNumber) {
		document.getElementById('utr_result').style.color = 'red';
		document.getElementById('utr_result').textContent = 'Please enter UTR Number';
		return;
	}
	let data = { utrid: utrNumber, orderid: orderid };
	document.getElementById('loaderview').style.display = 'block';
	let myPassword = key;
	let encrypted_data = CryptoJS.AES.encrypt(JSON.stringify(data), myPassword);
	fetch('/core/payment/process/query', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ encrypted_data: encrypted_data.toString() }),
	})
		.then((response) => response.json())
		.then((resp) => {
			if (resp.status) {
				const eventData = {
					order_id: trans_id,
					event: 'Pay Now',
					event_data: {},
					event_req: data,
					event_response: resp,
				};
				clickevent_call(eventData);
				location.href = resp.payment_link;
			}
		})
		.catch((error) => {
			try {
				const errData = JSON.parse(error.responseText || '{}');
				const eventData = {
					order_id: trans_id,
					event: 'Pay Now',
					event_data: {},
					event_req: data,
					event_response: errData,
				};
				clickevent_call(eventData);
				if (errData.redirection_url) {
					window.location.replace(errData.redirection_url);
				} else if (errData.failed_url) {
					window.location.replace(errData.failed_url);
				}
			} catch (e) {}
		});
}

function clickevent_call(eventdata) {
	let event_data = JSON.stringify(eventdata);
	fetch('/api/clickevent', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ data: event_data }),
	});
}

function removeErrorcvv(event) {
	document.getElementById('errorrowcvv').innerHTML = '';
}

function handlePaste(event, inputElement) {
	const pasteData = (event.clipboardData || window.clipboardData).getData('text');
	if (/\D/.test(pasteData)) {
		event.preventDefault();
		inputElement.value = '';
	}
}

function dynamicErrorMsg(lang) {
	let enError = {
		validCardNo: 'Please Enter Valid Card Number',
		validExpireDate: 'Please Enter Expiry Date',
		validCvv: 'Please Enter Valid CVV Number',
		validName: 'Please Enter Card Holder Name',
		invalidCardNo: 'Invalid card Number',
		invalidExpiryFormat: 'Invalid expiry date format',
		expiredCard: 'Card has expired',
		expiryFormat: 'Enter expiry as MM/YY',
		addressTooLong: 'Address cannot be more than 250 characters',
		addressInvalid: 'Address can only contain alphanumeric characters and some special characters like . , - _ /',
		addressRequired: 'Address is required',
		cityRequired: 'City is required',
		stateRequired: 'State is required',
		zipRequired: 'Zip code is required',
		zipTooShort: 'Zip code must be at least 5 characters',
		zipInvalid: 'Zip code can only contain numbers and letters',
		cityInvalidChars: 'City can only contain alphanumeric characters and some special characters like . , - _ /',
		cityTooLong: 'City cannot be more than 50 characters',
		stateInvalidChars: 'State can only contain alphanumeric characters and some special characters like . , - _ /',
		stateTooLong: 'State cannot be more than 50 characters',
		zipInvalidChars: 'Zip code can only contain numbers and letters',
		zipTooLong: 'Zip code cannot be more than 9 characters',
		addressValidation: 'Address can be between 5 to 250 characters',
		cityValidation: 'City can be between 2 to 50 characters',
		zipValidation: 'Zip code can be between 5 to 9 characters',
		stateValidation: 'State can be between 2 to 50 characters',
	};

	let esError = {
		validCardNo: 'Por Favor, Introduzca un Número de Tarjeta Válido',
		validExpireDate: 'Por Favor, Introduzca la Fecha de Caducidad',
		validCvv: 'Por Favor Ingrese un Número CVV Válido',
		validName: 'Por Favor Ingrese el Nombre del Titular de la Tarjeta',
		invalidCardNo: 'Número de Tarjeta no Válido',
		invalidExpiryFormat: 'Formato de fecha de vencimiento no válido',
		expiredCard: 'La tarjeta ha caducado',
		expiryFormat: 'Ingrese la fecha como MM/AA',
		addressTooLong: 'La dirección no puede tener más de 250 caracteres',
		addressInvalid:
			'La dirección solo puede contener caracteres alfanuméricos y algunos caracteres especiales como . , - _ /',
		addressRequired: 'La dirección es obligatoria',
		cityRequired: 'La ciudad es obligatoria',
		stateRequired: 'El estado es obligatorio',
		zipRequired: 'El código postal es obligatorio',
		zipTooShort: 'El código postal debe tener al menos 5 caracteres',
		zipInvalid: 'El código postal solo puede contener números y letras',
		cityInvalidChars:
			'La ciudad solo puede contener caracteres alfanuméricos y algunos caracteres especiales como . , - _ /',
		cityTooLong: 'La ciudad no puede tener más de 50 caracteres',
		stateInvalidChars:
			'El estado solo puede contener caracteres alfanuméricos y algunos caracteres especiales como . , - _ /',
		stateTooLong: 'El estado no puede tener más de 50 caracteres',
		zipInvalidChars: 'El código postal solo puede contener números y letras',
		zipTooLong: 'El código postal no puede tener más de 9 caracteres',
		addressValidation: 'La dirección puede tener entre 5 y 250 caracteres',
		cityValidation: 'La ciudad puede tener entre 2 y 50 caracteres',
		zipValidation: 'El código postal puede tener entre 5 y 9 caracteres',
		stateValidation: 'El estado puede tener entre 2 y 50 caracteres',
	};

	return lang == 'es' ? esError : enError;
}

function clearError(elementId) {
	if (elementId) {
		document.getElementById(elementId).innerText = '';
	} else {
		document.getElementById('errorrowcard').innerHTML = '';
		document.getElementById('errorrowexpiry').innerHTML = '';
		document.getElementById('errorrowcvv').innerHTML = '';
		document.getElementById('errorrowholdername').innerHTML = '';
		document.getElementById('error_expdate').innerHTML = '';
		document.getElementById('errorrowaddress').innerHTML = '';
		document.getElementById('errorrowcity').innerHTML = '';
		document.getElementById('errorrowstate').innerHTML = '';
		document.getElementById('errorrowzipcode').innerHTML = '';
	}
}

// Helper functions to reduce cognitive complexity of sendPaymentDataToAnet
function toggleSubmitButton(disabled) {
	const submitBtn = document.getElementById('submit');
	submitBtn.disabled = disabled;
	if (disabled) {
		submitBtn.classList.add('button-disabled');
	} else {
		submitBtn.classList.remove('button-disabled');
	}
}

function getFormValues() {
	return {
		card_number: document.getElementById('cardNumber').value.replace(/ /g, ''),
		exp_date: document.getElementById('exp_date').value,
		card_holder_name: document.getElementById('card_holder_name').value,
		cardCode: document.getElementById('cardCode').value,
		address: document.getElementById('address').value,
		city: document.getElementById('city').value,
		state: document.getElementById('state').value,
		zip_code: document.getElementById('zip_code').value,
	};
}

function validateRequiredFields(formValues, dynamicError) {
	const fields = [
		{ value: formValues.card_number, errorId: 'errorrowcard', message: dynamicError.validCardNo },
		{ value: formValues.exp_date, errorId: 'errorrowexpiry', message: dynamicError.validExpireDate, showInline: true },
		{ value: formValues.cardCode, errorId: 'errorrowcvv', message: dynamicError.validCvv },
		{ value: formValues.card_holder_name, errorId: 'errorrowholdername', message: dynamicError.validName },
		{ value: formValues.address, errorId: 'errorrowaddress', message: dynamicError.addressRequired },
		{ value: formValues.city, errorId: 'errorrowcity', message: dynamicError.cityRequired },
		{ value: formValues.state, errorId: 'errorrowstate', message: dynamicError.stateRequired },
		{ value: formValues.zip_code, errorId: 'errorrowzipcode', message: dynamicError.zipRequired },
	];

	let hasErrors = false;

	fields.forEach((field) => {
		if (field.value === '') {
			document.getElementById(field.errorId).innerHTML = field.message;
			if (field.showInline) {
				document.getElementById(field.errorId).style.display = 'inline';
			}
			hasErrors = true;
		}
	});

	if (hasErrors) {
		toggleSubmitButton(false);
		return false;
	}
	return true;
}

function validateFieldLengths(formValues, dynamicError) {
	const rawCardNumber = document.getElementById('cardNumber').value.replace(/\s+/g, '');

	if (rawCardNumber.length > 16) {
		alert('Card number is too long. Please enter a valid card number.');
		toggleSubmitButton(false);
		return false;
	}

	const validations = [
		{
			value: formValues.address,
			min: 5,
			max: 250,
			errorId: 'errorrowaddress',
			message: dynamicError.addressValidation,
		},
		{ value: formValues.city, min: 2, max: 50, errorId: 'errorrowcity', message: dynamicError.cityValidation },
		{ value: formValues.state, min: 2, max: 50, errorId: 'errorrowstate', message: dynamicError.stateValidation },
		{ value: formValues.zip_code, min: 5, max: 10, errorId: 'errorrowzipcode', message: dynamicError.zipValidation },
	];

	for (const validation of validations) {
		if (validation.value.length < validation.min || validation.value.length > validation.max) {
			document.getElementById(validation.errorId).innerHTML = validation.message;
			toggleSubmitButton(false);
			return false;
		}
	}

	return true;
}

function createPaymentData(CLIENT_KEY, YOUR_API_LOGIN_ID) {
	const authData = {
		clientKey: CLIENT_KEY,
		apiLoginID: YOUR_API_LOGIN_ID,
	};

	const cardData = {
		cardNumber: document.getElementById('cardNumber').value.replace(/\s+/g, ''),
		month: document.getElementById('expMonth').value,
		year: document.getElementById('expYear').value,
		cardCode: document.getElementById('cardCode').value,
	};

	return {
		authData: authData,
		cardData: cardData,
	};
}

function sendPaymentDataToAnet(orderid, CLIENT_KEY, YOUR_API_LOGIN_ID, lang) {
	GA4.trackPaymentCheckoutClick({ outcome: 'initiated' });
	toggleSubmitButton(true);
	const dynamicError = dynamicErrorMsg(lang);
	const formValues = getFormValues();

	// Validate required fields
	if (!validateRequiredFields(formValues, dynamicError)) {
		return false;
	}

	// Validate field lengths
	if (!validateFieldLengths(formValues, dynamicError)) {
		return false;
	}

	// Create and dispatch payment data
	const secureData = createPaymentData(CLIENT_KEY, YOUR_API_LOGIN_ID);
	Accept.dispatchData(secureData, responseHandler);

	function responseHandler(response) {
		if (response.messages.resultCode === 'Error') {
			const errorMessages = response.messages.message.map((msg) => `${msg.code}: ${msg.text}`).join('\n');
			alert('Error: ' + errorMessages);
			toggleSubmitButton(false);
		} else {
			paymentFormUpdate(response.opaqueData, orderid);
		}
	}
}

function paymentFormUpdate(opaqueData, orderid) {
	let billingAddress = document.getElementById('address').value;
	let billingCity = document.getElementById('city').value;
	let billingState = document.getElementById('state').value;
	let billingZip = document.getElementById('zip_code').value;
	const payload = {
		dataDescriptor: opaqueData.dataDescriptor,
		dataValue: opaqueData.dataValue,
		billing_address: billingAddress,
		billing_city: billingCity,
		billing_state: billingState,
		billing_zip: billingZip,
	};
	document.getElementById('loaderview').style.display = 'block';
	document.getElementById('wrapper').style.display = 'none';

	fetch(`/core/payment/response/${orderid}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(payload),
	})
		.then((response) => {
			if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
			return response.json();
		})
		.then((data) => {
			if (data.success && data.url) {
				// GA4: Custom event — payment_success
				GA4.trackPaymentCheckoutClick({ outcome: 'success' });
				window.location.href = data.url;
			} else if (data.url) {
				// GA4: Custom event — payment_success
				GA4.trackPaymentCheckoutClick({ outcome: 'success' });
				window.location.href = data.url;
			} else {
				alert('Payment processed, but no redirect URL provided. Please contact support.');
			}
		})
		.catch((error) => {
			// GA4: payment_checkout_click — outcome: failed
			const statusMatch = error.message ? error.message.match(/status: (\d+)/) : null;
			const httpStatus = statusMatch ? parseInt(statusMatch[1], 10) : 0;
			GA4.trackPaymentCheckoutClick({ outcome: 'failed', http_status: httpStatus });
			alert('An error occurred while processing the payment. Please try again.');
			const submitBtn = document.getElementById('submit');
			if (submitBtn) {
				submitBtn.disabled = false;
				submitBtn.classList.remove('button-disabled');
			}
		});
	document.getElementById('cardNumber').value = '';
	document.getElementById('expMonth').value = '';
	document.getElementById('expYear').value = '';
	document.getElementById('cardCode').value = '';
	document.getElementById('exp_date').value = '';
	document.getElementById('card_holder_name').value = '';
}

function validateAddress(e) {
	const lang = getLang();
	const msg = dynamicErrorMsg(lang);
	const errorElem = document.getElementById('errorrowaddress');
	if (errorElem) errorElem.innerHTML = '';
	let value = e.target.value;
	if (value && value.length < 5) {
		if (errorElem) errorElem.innerHTML = msg.addressValidation;
		return false;
	}
	if (value.length > 250) {
		if (errorElem) errorElem.innerHTML = msg.addressTooLong;
		e.target.value = value.slice(0, 250);
		e.preventDefault();
		return false;
	}
	return true;
}

function validateCity(e) {
	const lang = getLang();
	let msg = dynamicErrorMsg(lang);
	const errorElem = document.getElementById('errorrowcity');
	errorElem.innerHTML = '';
	let value = e.target.value;
	if (value && !/^[A-Za-z\s-]*$/.test(value)) {
		errorElem.innerHTML = msg.cityInvalidChars;
		e.target.value = value.replace(/[^A-Za-z\s-]/g, '');
		e.preventDefault();
		return false;
	}
	if (value && value.length < 2) {
		errorElem.innerHTML = msg.cityValidation;
		return;
	}
	if (value.length > 50) {
		errorElem.innerHTML = msg.cityTooLong;
		e.target.value = value.slice(0, 50);
		e.preventDefault();
		return false;
	}
	return true;
}

function validateState(e) {
	const lang = getLang();
	let msg = dynamicErrorMsg(lang);
	const errorElem = document.getElementById('errorrowstate');
	if (errorElem) errorElem.innerHTML = '';
	let value = e.target.value;
	if (value && !/^[A-Za-z]*$/.test(value)) {
		errorElem.innerHTML = msg.stateInvalidChars;
		e.target.value = value.replace(/[^A-Za-z]/g, '');
		e.preventDefault();
		return false;
	}
	if (value && value.length < 2) {
		errorElem.innerHTML = msg.stateValidation;
		return;
	}
	if (value.length > 50) {
		errorElem.innerHTML = msg.stateTooLong;
		e.target.value = value.slice(0, 50);
		e.preventDefault();
		return false;
	}
	return true;
}

function validateZipCode(e) {
	const lang = getLang();
	let msg = dynamicErrorMsg(lang);
	const errorElem = document.getElementById('errorrowzipcode');
	if (errorElem) errorElem.innerHTML = '';
	let value = e.target.value;
	if (value && !/^\d*$/.test(value)) {
		errorElem.innerHTML = msg.zipInvalidChars;
		e.target.value = value.replace(/\D/g, '');
		e.preventDefault();
		return false;
	}
	if (value && value.length < 5) {
		errorElem.innerHTML = msg.zipValidation;
		return;
	}
	if (value.length > 9) {
		errorElem.innerHTML = msg.zipTooLong;
		e.target.value = value.slice(0, 9);
		e.preventDefault();
		return false;
	}
	return true;
}

function formatAndValidateExpiry(input) {
	let value = input.value.replace(/\D/g, '');
	if (value.length > 4) value = value.slice(0, 4);
	if (value.length > 2) {
		value = value.slice(0, 2) + '/' + value.slice(2);
	}
	input.value = value;
	const errorElem = document.getElementById('errorrowexpiry');
	errorElem.textContent = '';
	let lang = getLang();
	const msg = dynamicErrorMsg(lang);
	if (input.value.length === 5) {
		const [mm, yy] = input.value.split('/');
		const month = parseInt(mm, 10);
		const year = parseInt(yy, 10) + 2000;
		const now = new Date();
		const currentMonth = now.getMonth() + 1;
		const currentYear = now.getFullYear();
		if (isNaN(month) || isNaN(year) || month < 1 || month > 12) {
			errorElem.textContent = msg.invalidExpiryFormat;
		} else if (year < currentYear || (year === currentYear && month < currentMonth)) {
			errorElem.textContent = msg.expiredCard;
		}
	} else if (input.value.length > 0 && input.value.length < 5) {
		errorElem.textContent = msg.expiryFormat;
	}
}

function getLang() {
	let langDropdown = document.getElementById('tag1');
	return langDropdown ? langDropdown.value : 'en';
}
