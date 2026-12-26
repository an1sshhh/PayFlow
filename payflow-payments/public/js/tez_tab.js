document.addEventListener('DOMContentLoaded', () => { //NOSONAR
	// Card number
	const cardInput = document.getElementById('card_number');
	const errorRow = document.getElementById('errorrowcard');
	if (cardInput && errorRow) {
		cardInput.addEventListener('input', () => {
			errorRow.textContent = '';
			checkCardNumber();
		});
		cardInput.addEventListener('keypress', validateCardNumber);
		cardInput.addEventListener('focusout', checkCardNumber);
	}

	// Expiry date
	const cardExpDate = document.getElementById('exp_date');
	const errorExpDate = document.getElementById('errorrowexpiry');
	if (cardExpDate && errorExpDate) {
		cardExpDate.addEventListener('input', () => {
			errorExpDate.textContent = '';
			validateExpDate();
		});
	}

	// CVV
	const cardCvv = document.getElementById('card_cvv');
	const errorCvv = document.getElementById('errorrowcvv');
	if (cardCvv && errorCvv) {
		cardCvv.addEventListener('input', () => {
			errorCvv.textContent = '';
			validateCardNumber();
		});
	}

	// Cardholder name
	const cardName = document.getElementById('card_holder_name');
	const errorCardName = document.getElementById('errorrowholdername');
	if (cardName && errorCardName) {
		cardName.addEventListener('input', () => {
			errorCardName.textContent = '';
			validateName();
		});
	}

	// Show/hide credit vs. debit sub-panel
	const pnlCards = document.getElementById('pnlcards');
	if (pnlCards) {
		const rdcardtype1 = document.getElementById('rdcardtype1');
		const selCC = document.getElementById('selectCreditCard');
		const selDC = document.getElementById('selectDebitCard');
		if (selCC && selDC) {
			if (rdcardtype1) {
				selCC.style.display = 'block';
				selDC.style.display = 'none';
			} else {
				selCC.style.display = 'none';
				selDC.style.display = 'block';
			}
		}
	}

	// Early returns for other panels
	if (document.getElementById('pnlupiwallet')) return;
	if (document.getElementById('pnlbank')) return;
});

// Crypto utilities for client-side encryption

function swichPanel(type, trans_id) { //NOSONAR
	// hide mobile input, show wallet/cards container
	const mobInput = document.getElementById('mobinput');
	const walletCards = document.getElementById('walletcards');
	if (mobInput) mobInput.style.display = 'none';
	if (walletCards) walletCards.style.display = 'block';

	// hide all panels
	['pnlupiwallet', 'pnlcards', 'pnlbank', 'pnlqrcode', 'pnlbank_transfer'].forEach((id) => {
		const el = document.getElementById(id);
		if (el) el.style.display = 'none';
	});

	// remove “active” class from all tabs
	['tabcards', 'tabbank', 'tabqrcode', 'tabbank_transfer', 'tabupiwallet'].forEach((id) => {
		const tabEl = document.getElementById(id);
		if (tabEl) tabEl.classList.remove('active');
	});

	let tab = '';
	let event_type = '';

	if (type === 'pnlcards') {
		tab = 'tabcards';
		event_type = 'Click CARDS';

		const inhouse = document.getElementById('inhouse_flag')?.value === 'true';
		const genQr = document.getElementById('generate_qr_flag')?.value === 'true';

		if (inhouse || genQr) {
			document.getElementById('utr_confirm').style.display = 'none';
			document.getElementById('query_submit').style.display = 'none';
			document.getElementById('submit').style.display = 'block';
		}
	}

	if (type === 'pnlupiwallet') {
		tab = 'tabupiwallet';
		event_type = 'Click UPI and Wallet';

		const inhouse = document.getElementById('inhouse_flag')?.value === 'true';
		const genQr = document.getElementById('generate_qr_flag')?.value === 'true';

		if (inhouse) {
			document.getElementById('utr_confirm').style.display = 'block';
			document.getElementById('query_submit').style.display = 'block';
			document.getElementById('submit').style.display = 'none';
		} else if (genQr) {
			document.getElementById('utr_confirm').style.display = 'none';
			document.getElementById('query_submit').style.display = 'none';
			document.getElementById('submit').style.display = 'block';
		} else {
			document.getElementById('utr_confirm').style.display = 'none';
			document.getElementById('query_submit').style.display = 'none';

			// replace jQuery $('#page').val() with vanilla JS
			const pageEl = document.getElementById('page');
			const page = pageEl ? pageEl.value : '';

			if (page === 'TEZJET') {
				walletCards.style.display = 'block';
				const submitBtn = document.getElementById('submit');
				if (submitBtn) submitBtn.style.display = 'none';
				mobInput.style.display = 'none';
			} else {
				const submitBtn = document.getElementById('submit');
				if (submitBtn) submitBtn.style.display = 'block';
			}
		}
	}

	if (type === 'pnlbank') {
		tab = 'tabbank';
		event_type = 'Click Netbanking';

		const inhouse = document.getElementById('inhouse_flag')?.value === 'true';
		const genQr = document.getElementById('generate_qr_flag')?.value === 'true';

		if (inhouse || genQr) {
			document.getElementById('utr_confirm').style.display = 'none';
			document.getElementById('query_submit').style.display = 'none';
			document.getElementById('submit').style.display = 'block';
		}
	}

	if (type === 'pnlqrcode') {
		tab = 'tabqrcode';
		event_type = 'Click QR Code';

		const genQr = document.getElementById('generate_qr_flag')?.value === 'true';
		if (genQr) {
			document.getElementById('utr_confirm').style.display = 'block';
			document.getElementById('query_submit').style.display = 'block';
			document.getElementById('submit').style.display = 'none';
		} else {
			document.getElementById('utr_confirm').style.display = 'none';
			document.getElementById('query_submit').style.display = 'none';
			document.getElementById('submit').style.display = 'block';
		}
	}

	if (type === 'pnlbank_transfer') {
		tab = 'tabbank_transfer';
		event_type = 'Click Bank Transfer';

		const bankTransferFlag = document.getElementById('bank_transfer_flag')?.value === 'true';
		if (bankTransferFlag) {
			document.getElementById('utr_confirm').style.display = 'block';
			document.getElementById('query_submit').style.display = 'block';
			document.getElementById('submit').style.display = 'none';
		} else {
			document.getElementById('utr_confirm').style.display = 'none';
			document.getElementById('query_submit').style.display = 'none';
			document.getElementById('submit').style.display = 'block';
		}
	}

	// fire event if trans_id provided
	if (trans_id !== undefined) {
		const eventData = {
			order_id: trans_id,
			event: event_type,
			event_data: '',
			event_req: {},
			event_response: {},
		};
		clickevent_call(eventData);
	}

	// activate the selected tab & panel
	const tabEl = document.getElementById(tab);
	const panelEl = document.getElementById(type);
	if (tabEl) tabEl.classList.add('active');
	if (panelEl) panelEl.style.display = 'block';
}

function toggleText() {
	let option = document.getElementById('optiondropdown');
	if (option.style.display === 'block') {
		option.style.display = 'none';
	} else {
		option.style.display = 'block';
	}
}

function togglecredit() {
	let option = document.getElementById('optiondropdowncredit');
	if (option.style.display === 'block') {
		option.style.display = 'none';
	} else {
		option.style.display = 'block';
	}
}

function toggledebit() {
	let option = document.getElementById('optiondropdowndebit');
	if (option.style.display === 'block') {
		option.style.display = 'none';
	} else {
		option.style.display = 'block';
	}
}

function selectNetBank(bankName, bankcode, bankImgPath) {
	document.getElementById('netbanking_ul').value = bankName;
	document.getElementById('netbanking_code').value = bankcode;
	let imgPath = `<img src="${bankImgPath}" alt="img" id="bankImg">`;
	document.getElementById('test').innerHTML = imgPath;
	let option = document.getElementById('optiondropdown');
	if (option.style.display === 'block') {
		option.style.display = 'none';
	} else {
		option.style.display = 'block';
	}
}

function selectcard(cardname) {
	document.getElementById('cardtype').value = cardname;
	let option = document.getElementById('optiondropdowncredit');
	if (option.style.display === 'block') {
		option.style.display = 'none';
	} else {
		option.style.display = 'block';
	}
}

function selectdebitcard(cardname) {
	document.getElementById('debitcardtype').value = cardname;
	let option = document.getElementById('optiondropdowndebit');
	if (option.style.display === 'block') {
		option.style.display = 'none';
	} else {
		option.style.display = 'block';
	}
}

async function proceedToPayment(orderid, key, is_points, order, merchant_info, allAcquirers, cardAcquirers) { //NOSONAR

	let data;
	let is_card = false;
	let is_upi = false;
	let is_netbank = false;

	const actipayflowLi = document.querySelector('ul#pay_method li.active');
	const pay_type = actipayflowLi && actipayflowLi.dataset.interest ? actipayflowLi.dataset.interest : is_points; //NOSONAR


	const activeWalletLi = document.querySelector('ul#wallet_method li.active_wallet');
	const wallet_method = activeWalletLi ? activeWalletLi.dataset.interest : undefined;

	// choose acquirer for wallets
	let newAcquirer = {};
	if (pay_type === 'WALLETS') {
		for (let acc of allAcquirers) {
			if (acc.identifier === wallet_method.toUpperCase()) {
				newAcquirer = {
					_id: acc.name,
					type: acc.type,
					name: acc.type,
				};
				break;
			}
		}
	}

	// choose acquirer for cards
	if (pay_type === 'CARDS') {
		newAcquirer = {
			_id: cardAcquirers.name,
			type: cardAcquirers.type,
			name: cardAcquirers.type,
		};
	}

	// validate mobile if required
	if (
		(wallet_method === 'M Bank' || wallet_method === 'M_BANK' || wallet_method === 'M_Bank') &&
		validateMobileNo() === false
	) {
		return false;
	}

	// get mobile number from DOM
	const mobNoEl = document.getElementById('mob_no');
	const mobile_no = mobNoEl ? mobNoEl.value : '';

	delete merchant_info.merchant_service_object;
	delete merchant_info.acquirers;

	// build data for UPI/wallet
	if (wallet_method) {
		if (wallet_method === 'M_BANK' && !mobile_no) {
			document.getElementById('error_mob_no').style.display = 'block';
			return false;
		}
		data = {
			order,
			merchant: merchant_info,
			acquirer: newAcquirer,
			pay_type,
			mobile_no,
			payment_method_details: {
				wallet_method,
				type: pay_type,
			},
		};
		is_upi = true;

		// build data for cards (seamless)
	} else if (pay_type === 'CARDS' && newAcquirer.type.split('.').pop() !== 'nonseamless') {
		const cardNumber = document.getElementById('card_number').value;
		const cardExpiryInput = document.getElementById('exp_date');
		const cardCvvInput = document.getElementById('card_cvv');
		const cardHolderInput = document.getElementById('card_holder_name');

		data = {
			order,
			merchant: merchant_info,
			acquirer: newAcquirer,
			pay_type,
			saveCard: false,
			cardNumber,
			cardExpiry: cardExpiryInput.value,
			cardCvv: cardCvvInput.value,
			cardHolder: cardHolderInput.value.trim(),
			cardType: 'CC',
			payment_method_details: {
				type: pay_type,
				card_details: {
					card_type: 'CC',
					mask_card_number: `**** **** **** ${cardNumber.slice(-4)}`,
					card_holder_name: cardHolderInput.value.trim(),
					card_number: cardNumber,
					exp_date: cardExpiryInput.value,
					card_cvv: cardCvvInput.value,
				},
			},
		};
		is_card = true;
		// build data for nonseamless cards
	} else if (newAcquirer.type.split('.').pop() === 'nonseamless' && pay_type === 'CARDS') {
		data = {
			order,
			merchant: merchant_info,
			acquirer: newAcquirer,
			pay_type,
			payment_method_details: { type: pay_type },
		};
		is_upi = true;
	}

	// if any payment path is active, encrypt & post
	if (is_card || is_upi || is_netbank) {
		data.orderid = orderid;
		const encryptedPayload = await cryptoUtils.encryptJSON(data, { aud: CheckoutCrypto.AUD.PAYMENT_SEAMLESS, tid: String(orderid) });

		document.getElementById('loaderview').style.display = 'block';
		document.getElementById('wrapper').style.display = 'none';

		const response = await fetch(`/api/payment/seamless/${orderid}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ payload: encryptedPayload }),
		});

		if (response.ok) {
			const responseData = await response.json();
			if (responseData.data.action_url) {
				window.location.href = responseData.data.action_url;
				return;
			}
		} else {
			throw new Error(`HTTP error! status: ${response.status}`);
		}
	} else {
		document.getElementById('loaderview').style.display = 'none';
		const errorView = document.getElementById('error_view');
		if (errorView) errorView.innerText = 'Please select payment method';
	}
}

function validateMobileNo() {
	const mobNoInput = document.getElementById('mob_no');
	const errorMessage = document.getElementById('error_mob_no');
	const mobNo = mobNoInput.value;

	// Check if the input starts with '996' and is 12 digits long
	if (mobNo.startsWith('996') && mobNo.length === 12) {
		errorMessage.style.display = 'none';
		return true;
	} else {
		errorMessage.style.display = 'block';
		return false;
	}
}

function selectWallet(walletid, walletCode) {
	let btns = document.getElementsByClassName('wallet_options');
	for (let i = 0; i < btns.length; i++) { //NOSONAR
		btns[i].classList.remove('active_wallet');
	}
	let curbtns = document.getElementById('wallet_' + walletid);
	curbtns.value = walletid;
	curbtns.classList.add('active_wallet');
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
function onchangemobno() {
	let validate = true;
	let x = document.getElementById('mob_no').value;
	let match = /(996)?[6-9][0-9]{11}/; //NOSONAR
	validate = match.test(x);
	if (!validate) {
		let x = document.getElementById('error_mobno');
		x.style.display = 'block';
		document.getElementById('tickimg').style.display = 'none';
	} else {
		let x = document.getElementById('error_mobno');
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


function checkCardNumber() {
	// Clear previous error and reset color
	const errorRow = document.getElementById('errorrowcard');
	const cardInput = document.getElementById('card_number');
	const submitBtn = document.getElementById('submit');
	errorRow.innerHTML = '';
	cardInput.style.color = '#027eb6';

	// Use a normalized copy for validation only
	const raw = cardInput.value.replace(/\s+/g, '');

	// Card‐type regexes (unchanged)
	const visaRegEx = /^(?:4\d{12}(?:\d{3})?)$/;
	const mastercardRegEx = /^(?:5[1-5]\d{14})$/;
	const amexpRegEx = /^(?:3[47]\d{13})$/;
	const discovRegEx = /^(?:6(?:011|5\d{2})\d{12})$/;
	const mirCardsRegEx = /^(?:22[0-4]{2}\d{12})$/;
	const dinnerCardsRegEx = /^(?:3[068]\d{14})$/;
	const jcbCardsRegEx = /^(?:35\d{14,17})$/;
	const voyagerRegEx = /^(?:8699\d{12})$/;
	const chinaunionpayRegEx = /^(?:62\d{14,17})$/;
	const rupayRegEx = /^(?:60\d{14}|6521\d{12}|6522\d{12})$/;

	let isValid =
		visaRegEx.test(raw) ||
		mastercardRegEx.test(raw) ||
		amexpRegEx.test(raw) ||
		discovRegEx.test(raw) ||
		mirCardsRegEx.test(raw) ||
		dinnerCardsRegEx.test(raw) ||
		jcbCardsRegEx.test(raw) ||
		voyagerRegEx.test(raw) ||
		chinaunionpayRegEx.test(raw) ||
		rupayRegEx.test(raw);

	// Write back a **formatted** value (groups of 4), not the raw digits
	cardInput.value = raw.replace(/(\d{4})(?=\d)/g, '$1 ').trim();

	if (isValid) {
		cardInput.style.color = '#000';
	} else {
		cardInput.style.color = raw === '' ? '#000' : '#ff0000';
		if (submitBtn) submitBtn.disabled = false;
		errorRow.innerHTML = 'Please enter a valid card number';
		return false;
	}
}

function checkCardType(key) {
	const cardInput = document.getElementById('card_number');
	let ccNum = cardInput.value.trim();
	const ccNumRaw = ccNum.replace(/\D/g, '');

	// Basic BIN‐based icon & maxlength
	if (/^4/.test(ccNumRaw)) { //NOSONAR
		document.getElementById('cardiconcc').src = '/images/png/cards-icons/Visa.png';
		cardInput.maxLength = 19;
	} else if (
		/^(5[1-5][0-9]{14}|2(22[1-9][0-9]{12}|2[3-9][0-9]{13}|[3-6][0-9]{14}|7[0-1][0-9]{13}|720[0-9]{12}))$/.test(ccNumRaw) //NOSONAR
	) {
		document.getElementById('cardiconcc').src = '/images/png/cards-icons/mastercard_PNG7.png';
		cardInput.maxLength = 19;
	} else if (/^3[47]/.test(ccNumRaw)) {
		document.getElementById('cardiconcc').src = '/images/png/cards-icons/AmericanExpress.png';
		cardInput.maxLength = 18;
	} else {
		document.getElementById('cardiconcc').src = '';
	}

	// When user has typed 9 digits, call BIN‐lookup
	if (ccNumRaw.length === 9) {
		// strip spaces just in case
		const bin_no = ccNumRaw.replace(/(\d)\s+(?=\d)/g, '$1');
		const encrypted_data = CryptoJS.AES.encrypt(JSON.stringify(bin_no), key).toString();

		fetch('/api/payment/binlist', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ encrypted_data }),
		})
			.then((res) => res.json())
			.then((data) => {
				const infoBox = document.getElementById('cardinfo');
				if (infoBox) infoBox.style.display = 'flex';
				const typeEl = document.getElementById('type');
				const brandEl = document.getElementById('brand');
				const bankEl = document.getElementById('bank');
				if (typeEl) typeEl.innerHTML = data.type.toUpperCase();
				if (brandEl) brandEl.innerHTML = data.brand.toUpperCase();
				if (bankEl) bankEl.innerHTML = data.bank.toUpperCase();
			})
			.catch((err) => console.error('Error:', err));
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
	monthAndSlashRegex = '/^\d\d \/ $/'; //NOSONAR
	let isMonthAndSlashEntered = monthAndSlashRegex.match(e.target.value);
	if (isMonthAndSlashEntered && e.key === 'Backspace') {
		e.target.value = e.target.value.slice(0, -3);
	}
}

function validateCardNumber(e) {
	document.getElementById('errorrowcvv').innerHTML = '';
	let regex = new RegExp('^[0-9_ ]*$'); //NOSONAR
	let str = String.fromCharCode(!e.charCode ? e.which : e.charCode);
	if (regex.test(str)) {
		return true;
	}

	e.preventDefault();
	return false;
}

function validateName(e) {
	document.getElementById('errorrowholdername').innerHTML = '';
	let regex = new RegExp("^[A-Za-z_ ']+( [A-Za-z']+)*$"); //NOSONAR
	let str = String.fromCharCode(!e.charCode ? e.which : e.charCode);
	if (regex.test(str)) {
		return true;
	}

	e.preventDefault();
	return false;
}

function validateExpDate(e) {
	document.getElementById('errorrowexpiry').innerHTML = '';

	let regex = new RegExp('^[/]?[0-9]+$'); //NOSONAR
	let str = String.fromCharCode(!e.charCode ? e.which : e.charCode);
	if (regex.test(str)) {
		return true;
	}

	e.preventDefault();
	return false;
}

function filterFunction() {
	let input, filter, a, i, img;
	input = document.getElementById('netbanking_ul');
	filter = input.value.toUpperCase();
	let div = document.getElementById('optiondropdown');
	a = div.getElementsByTagName('li');
	img = document.getElementById('bankImg');
	for (i = 0; i < a.length; i++) {
		let txtValue = a[i].textContent || a[i].innerText;
		if (txtValue.toUpperCase().indexOf(filter) > -1) {
			a[i].style.display = '';
			img.style.display = 'none';
		} else {
			a[i].style.display = 'none';
			img.style.display = 'none';
		}
	}
}

// Expiry date validation
document.addEventListener('DOMContentLoaded', () => {
	// helper to check single-digit
	function hasOneDigit(val) { //NOSONAR
		return String(Math.abs(val)).charAt(0) == val; //NOSONAR
	}
	// helper to compare expiry vs today (matches original logic)
	function isDateGreaterThanToday(b) {
		const dS = b.split('/');
		const d1 = new Date(dS[1], +dS[0] - 1);
		const today = new Date();
		return !(d1 > today || d1.getTime() === today.getTime());
	}


	// Expiry date keyup: auto-slash after valid month
	const expDateEl = document.getElementById('exp_date');
	if (expDateEl) {
		expDateEl.addEventListener('keyup', (e) => {
			if (e.keyCode !== 8) { //NOSONAR
				const v = expDateEl.value;
				if (v.length === 2) {
					const m = parseInt(v, 10);
					if (m >= 1 && m <= 12) {
						expDateEl.value = v + '/';
					} else {
						expDateEl.value = '';
					}
				}
			}
		});
	}

	// Card number formatting on keypress & change
	const cardNumEl = document.getElementById('card_number');
	if (cardNumEl) {
		cardNumEl.addEventListener('input', () => {
			const raw = cardNumEl.value.replace(/\D/g, '');
			cardNumEl.value = raw.replace(/(\d{4})(?=\d)/g, '$1 ').trim();
		});
	}

	// Clear card number when card type radios change
	document.querySelectorAll('#rdcardtype1, #rdcardtype2').forEach((radio) =>
		['keypress', 'change'].forEach((evt) =>
			radio.addEventListener(evt, () => {
				if (cardNumEl) cardNumEl.value = '';
			})
		)
	);

	// Expiry date focusout: validate vs today
	if (expDateEl) {
		expDateEl.addEventListener('focusout', () => {
			const parts = expDateEl.value.split('/');
			const input_date = parts[0] + '/20' + parts[1];
			const errEl = document.getElementById('error_expdate');
			if (isDateGreaterThanToday(input_date)) {
				if (errEl) {
					errEl.style.display = 'block';
					errEl.style.color = '#e71a1a';
				}
				expDateEl.value = '';
			} else {
				if (errEl) errEl.style.display = 'none'; //NOSONAR
			}
		});
	}
});

function proceedToQuery(orderid, key, trans_id) {
	const utrInput = document.getElementById('utr_number');
	const utrResult = document.getElementById('utr_result');

	// Validate UTR input
	if (!utrInput || utrInput.value === '' || utrInput.value === null) {
		if (utrResult) {
			utrResult.style.color = 'red';
			utrResult.textContent = 'Please enter UTR Number';
		}
		return;
	}

	// Prepare data
	const data = { utrid: utrInput.value };
	data.orderid = orderid;

	// Show loading
	const loader = document.getElementById('loaderview');
	if (loader) loader.style.display = 'block';

	// Encrypt payload
	const encrypted_data = CryptoJS.AES.encrypt(JSON.stringify(data), key).toString();

	// Send as form-encoded POST
	fetch('/core/payment/process/query', {
		method: 'POST',
		headers: {
			'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
		},
		body: new URLSearchParams({ encrypted_data }),
	})
		.then((response) => {
			if (!response.ok) {
				return response.text().then((text) => Promise.reject({ responseText: text })); //NOSONAR
			}
			return response.json();
		})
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
				window.location.href = resp.payment_link;
			}
		})
		.catch((error) => {
			let errData = {};
			if (error.responseText) {
				try {
					errData = JSON.parse(error.responseText);
				} catch {}
			}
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
		});
}

function clickevent_call(eventdata) {
	const event_data = JSON.stringify(eventdata);

	fetch('/api/clickevent', {
		method: 'POST',
		headers: {
			'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
		},
		body: new URLSearchParams({ data: event_data }),
	})
		.then((response) => {
			if (!response.ok) {
				// jQuery would have called error() for non-2xx statuses
			}
			// otherwise do nothing (mimics empty success callback)
		})
		.catch((error) => {
			console.error('response in click event', error);
		});
}

async function submitOTP(event, trans_id, key, orderid, ordercreated) { //NOSONAR
	event.preventDefault();

	const otpInput = document.getElementById('tezjetotp');
	const authInput = document.getElementById('tezjetotp_auth');
	const urlInput = document.getElementById('tezjetotp_url');
	const loaderview = document.getElementById('loaderview');
	const wrapper = document.getElementById('wrapper');
	const wrongOTPEl = document.getElementById('wrongOTP');
	const submitOtpBtn = document.getElementById('submit_OTP');

	const otpValue = otpInput ? otpInput.value : '';
	const authValue = authInput ? authInput.value : '';
	const urlValue = urlInput ? urlInput.value : '';

	if (!otpValue) {
		if (wrongOTPEl) wrongOTPEl.innerHTML = 'Please Enter Valid OTP';
		return;
	}

	// show loader
	if (loaderview) {
		loaderview.style.display = 'block';
		wrapper.style.display = 'none';
	}

	// prepare & encrypt payload
	const otpData = {
		OTP: otpValue,
		transId: trans_id,
		orderid: orderid,
		authValue: authValue,
		urlValue: urlValue,
	};
	const encrypted_data = CryptoJS.AES.encrypt(JSON.stringify(otpData), key).toString();

	try {
		// send as form-encoded POST
		const response = await fetch('/api/OtpVerify', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
			},
			body: new URLSearchParams({ encrypted_data }),
		});

		const resp = await response.json();

		if (resp.status === true && resp.message) {
			if (wrongOTPEl) wrongOTPEl.innerHTML = resp.message;
			if (loaderview) loaderview.style.display = 'none';

			if (resp.url) {
				if (submitOtpBtn) submitOtpBtn.disabled = true;
				if (loaderview) loaderview.style.display = 'block';
				window.location.href = '/core/payment/response/' + orderid;
				return;
			}
		} else {
			window.location.href = '/core/payment/response/' + orderid;
			return;
		}
	} catch (error) {
		if (loaderview) loaderview.style.display = 'none';
		console.error('response in verify OTP data error', error);
		if (wrongOTPEl) wrongOTPEl.innerHTML = 'Please Enter Valid OTP';
	}
}

function checkPayment(orderid, key, is_points, transid) {
	const errCard = document.getElementById('errorrowcard').innerHTML;
	const errExpiry = document.getElementById('errorrowexpiry').innerHTML;
	const errCvv = document.getElementById('errorrowcvv').innerHTML;
	const errHolder = document.getElementById('errorrowholdername').innerHTML;

	if (errCard || errExpiry || errCvv || errHolder) {
		if (errCard) alert(errCard);
		if (errExpiry) alert(errExpiry);
		if (errCvv) alert(errCvv);
		if (errHolder) alert(errHolder);
	} else {
		proceedToPayment(orderid, key, is_points, transid);
	}
}
