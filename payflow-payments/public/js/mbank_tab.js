document.addEventListener('DOMContentLoaded', function () {
	const cardInput = document.getElementById('card_number');
	const errorRow = document.getElementById('errorrowcard');

	if (cardInput) {
		cardInput.addEventListener('input', function () {
			errorRow.innerHTML = '';
			checkCardNumber();
		});
	}

	cardInput.addEventListener('keypress', validateCardNumber);
	cardInput.addEventListener('focusout', checkCardNumber);

	const cardExpDate = document.getElementById('exp_date');
	const errorExpdate = document.getElementById('errorrowexpiry');

	cardExpDate.addEventListener('input', function () {
		errorExpdate.innerHTML = '';
		validateExpDate();
	});

	const cardCvv = document.getElementById('card_cvv');
	const errorCvv = document.getElementById('errorrowcvv');

	cardCvv.addEventListener('input', function () {
		errorCvv.innerHTML = '';
		validateCardNumber();
	});

	const cardName = document.getElementById('card_holder_name');
	const errorCardName = document.getElementById('errorrowholdername');

	cardName.addEventListener('input', function () {
		errorCardName.innerHTML = '';
		validateName();
	});

	let check = document.getElementById('pnlcards');
	if (check) {
		let rdcardtype1 = document.getElementById('rdcardtype1');
		if (!rdcardtype1) {
			rdcardtype1 = false;
		}
		if (rdcardtype1) {
			document.getElementById('selectCreditCard').style.display = 'block';
			document.getElementById('selectDebitCard').style.display = 'none';
		} else {
			document.getElementById('selectCreditCard').style.display = 'none';
			document.getElementById('selectDebitCard').style.display = 'block';
		}
	}
	check = document.getElementById('pnlupiwallet');
	if (check) {
		return;
	}
	check = document.getElementById('pnlbank');
	if (check) {
		return;
	}
});

// Crypto utilities for client-side encryption

function swichPanel(type, trans_id) { //NOSONAR
	document.getElementById('mobinput').style.display = 'none';
	document.getElementById('walletcards').style.display = 'block';
	let tab = '';
	if (document.getElementById('pnlupiwallet')) {
		document.getElementById('pnlupiwallet').style.display = 'none';
	}
	if (document.getElementById('pnlcards')) {
		document.getElementById('pnlcards').style.display = 'none';
	}
	if (document.getElementById('pnlbank')) {
		document.getElementById('pnlbank').style.display = 'none';
	}
	if (document.getElementById('pnlqrcode')) {
		document.getElementById('pnlqrcode').style.display = 'none';
	}

	if (document.getElementById('pnlbank_transfer')) {
		document.getElementById('pnlbank_transfer').style.display = 'none';
	}

	if (document.getElementById('tabcards')) {
		document.getElementById('tabcards').classList.remove('active');
	}
	if (document.getElementById('tabbank')) {
		document.getElementById('tabbank').classList.remove('active');
	}
	if (document.getElementById('tabqrcode')) {
		document.getElementById('tabqrcode').classList.remove('active');
	}

	if (document.getElementById('tabbank_transfer')) {
		document.getElementById('tabbank_transfer').classList.remove('active');
	}
	if (document.getElementById('tabupiwallet')) {
		document.getElementById('tabupiwallet').classList.remove('active');
	}
	let event_type = '';
	if (type == 'pnlcards') {
		tab = 'tabcards';
		event_type = 'Click CARDS';
		if (
			document.getElementById('inhouse_flag').value == 'true' ||
			document.getElementById('generate_qr_flag').value == 'true'
		) {
			document.getElementById('utr_confirm').style.display = 'none';
			document.getElementById('query_submit').style.display = 'none';
			document.getElementById('submit').style.display = 'block';
		}
	}
	if (type == 'pnlupiwallet') {
		tab = 'tabupiwallet';
		event_type = 'Click UPI and Wallet';
		if (document.getElementById('inhouse_flag').value == 'true') {
			document.getElementById('utr_confirm').style.display = 'block';
			document.getElementById('query_submit').style.display = 'block';
			if (document.getElementById('submit')) {
				document.getElementById('submit').style.display = 'none';
			}
		} else if (document.getElementById('generate_qr_flag').value == 'true') {
			document.getElementById('utr_confirm').style.display = 'none';
			document.getElementById('query_submit').style.display = 'none';
			if (document.getElementById('submit')) {
				document.getElementById('submit').style.display = 'block';
			}
		} else {
			document.getElementById('utr_confirm').style.display = 'none';
			document.getElementById('query_submit').style.display = 'none';
			const page = $('#page').val();
			if (page == 'WALLET_CARDS') {
				document.getElementById('walletcards').style.display = 'block';
				if (document.getElementById('submit')) {
					document.getElementById('submit').style.display = 'none';
				}
				document.getElementById('mobinput').style.display = 'none';
			} else {
				if (document.getElementById('submit')) { //NOSONAR
					document.getElementById('submit').style.display = 'block';
				}
			}
		}
	}

	if (type == 'pnlbank') {
		tab = 'tabbank';
		event_type = 'Click Netbanking';
		if ((document.getElementById('inhouse_flag').value == 'true') || (document.getElementById('generate_qr_flag').value == 'true')) {
			document.getElementById('utr_confirm').style.display = 'none';
			document.getElementById('query_submit').style.display = 'none';
			document.getElementById('submit').style.display = 'block';
		}
	}

	if (type == 'pnlqrcode') {
		tab = 'tabqrcode';
		event_type = 'Click QR Code';
		if (document.getElementById('generate_qr_flag').value == 'true') {
			document.getElementById('utr_confirm').style.display = 'block';
			document.getElementById('query_submit').style.display = 'block';
			document.getElementById('submit').style.display = 'none';
		} else {
			document.getElementById('utr_confirm').style.display = 'none';
			document.getElementById('query_submit').style.display = 'none';
			document.getElementById('submit').style.display = 'block';
		}
	}

	if (type == 'pnlbank_transfer') {
		tab = 'tabbank_transfer';
		event_type = 'Click Bank Transfer';
		if (document.getElementById('bank_transfer_flag').value == 'true') {
			document.getElementById('utr_confirm').style.display = 'block';
			document.getElementById('query_submit').style.display = 'block';
			document.getElementById('submit').style.display = 'none';
		} else {
			document.getElementById('utr_confirm').style.display = 'none';
			document.getElementById('query_submit').style.display = 'none';
			document.getElementById('submit').style.display = 'block';
		}
	}
	if (trans_id != undefined) {
		const eventData = {
			order_id: trans_id,
			event: event_type,
			event_data: '',
			event_req: {},
			event_response: {},
		};
		clickevent_call(eventData);
	}

	if (document.getElementById(tab)) {
		document.getElementById(tab).classList.add('active');
	}
	if (document.getElementById(type)) {
		document.getElementById(type).style.display = 'block';
	}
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

async function proceedToPayment(orderid, key, is_points, transid, order, merchant_info, acquirer) { //NOSONAR

	let data;
	let is_card = false,
		is_upi = false,
		is_netbank = false;
	let pay_type = $('ul#pay_method').find('li.active').data('interest')
		? $('ul#pay_method').find('li.active').data('interest')
		: is_points;
	let wallet_method = $('ul#wallet_method').find('li.active_wallet').data('interest');
	if ((wallet_method == 'M Bank' || wallet_method == 'M_BANK') && validateMobileNo() == false) { //NOSONAR
		return false; 
	}
	const mobile_no = document.getElementById('mob_no').value;

	if (wallet_method) {
		if (wallet_method == 'M_BANK') {
			if (mobile_no == undefined || mobile_no == '') {
				document.getElementById('error_mob_no').style.display = 'block';
				return false;
			}
		}
		data = {
			order: order,
			merchant: merchant_info,
			acquirer: acquirer,
			pay_type: pay_type,
			mobile_no: mobile_no,
			payment_method_details: {
				wallet_method: wallet_method,
				type: pay_type,
			},
		};
		is_upi = true;
	} else {
		is_upi = false; //NOSONAR
	}

	if (is_card == true || is_upi == true || is_netbank == true) { //NOSONAR
		data.orderid = orderid;
		// Encrypt the entire payload as a single encrypted string
		const encryptedPayload = await cryptoUtils.encryptJSON(data, { aud: CheckoutCrypto.AUD.PAYMENT_SEAMLESS, tid: String(orderid) });

		// Final payload to send to server
		const finalPayload = {
			payload: encryptedPayload,
		};
		document.getElementById('loaderview').style.display = 'block';
	
		const response = await fetch(`/api/payment/seamless/${orderid}`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
			},
			body: JSON.stringify(finalPayload),
		});

		if (response.ok) {
			const responseData = await response.json();

			// Redirect to action_url if present
			if (responseData.data.action_url) {
				window.location.href = responseData.data.action_url;
				return;
			}
		} else {
			throw new Error(`HTTP error! status: ${response.status}`);
		}
	} else {
		document.getElementById('loaderview').style.display = 'none';
		document.getElementById('error_view').innerText = 'Please select payment method';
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
	document.getElementById('errorrowcard').innerHTML = '';
	document.getElementById('card_number').style.color = '#027eb6';
	let ccNum = document.getElementById('card_number').value;
	document.getElementById('card_number').value = ccNum.trim();
	ccNum = ccNum.trim().split(' ').join('');

	let visaRegEx = /^(?:4\d{12}(?:\d{3})?)$/;
	let mastercardRegEx = /^(?:5[1-5]\d{14})$/;
	let amexpRegEx = /^(?:3[47]\d{13})$/;
	let discovRegEx = /^(?:6(?:011|5\d{2})\d{12})$/;
	let mirCardsRegEx = /^(?:22[0-4]{2}\d{12})$/;
	let dinnerCardsRegEx = /^(?:3[068]\d{14})$/;
	let jcbCardsRegEx = /^(?:35\d{14,17})$/;
	let voyagerRegEx = /^(?:8699\d{12})$/;
	let chinaunionpayRegEx = /^(?:62\d{14,17})$/;
	let rupayRegEx = /^(?:60\d{14}|6521\d{12}|6522\d{12})$/;

	let isValid = false;

	if (visaRegEx.test(ccNum)) {
		isValid = true;
		$('#cardiconcc').attr('src', '/img/visa.jpg');
		$('#card_number').rules('add', {
			pattern: '\d{4} \d{4} \d{4} \d{4}', //NOSONAR
		});
	} else if (mastercardRegEx.test(ccNum)) {
		isValid = true;
		$('#cardiconcc').attr('src', '/img/mastercard_PNG7.png');
		$('#card_number').rules('add', {
			pattern: '\d{4} \d{4} \d{4} \d{4}', //NOSONAR
		});
	} else if (amexpRegEx.test(ccNum)) {
		isValid = true;
		$('#cardiconcc').attr('src', '/img/american-express-trans.png');
	} else if (discovRegEx.test(ccNum)) {
		isValid = true;
	} else if (mirCardsRegEx.test(ccNum)) {
		isValid = true;
	} else if (dinnerCardsRegEx.test(ccNum)) {
		isValid = true;
	} else if (jcbCardsRegEx.test(ccNum)) {
		isValid = true;
	} else if (voyagerRegEx.test(ccNum)) {
		isValid = true;
	} else if (chinaunionpayRegEx.test(ccNum)) {
		isValid = true;
	} else if (rupayRegEx.test(ccNum)) {
		isValid = true;
	}

	if (isValid) {
		document.getElementById('card_number').style.color = '#000';
	} else {
		if (ccNum === '') {
			document.getElementById('card_number').style.color = '#000';
			$('#submit').attr('disabled', false);
			document.getElementById('errorrowcard').innerHTML = 'Please enter a valid card number';
		} else {
			document.getElementById('card_number').style.color = '#ff0000';
			$('#submit').attr('disabled', false);
			document.getElementById('errorrowcard').innerHTML = 'Please enter a valid card number';
		}
		return false;
	}
}

function checkCardType(key) {
	let ccNum = document.getElementById('card_number').value;
	document.getElementById('card_number').value = ccNum.trim();
	ccNum = ccNum.trim();
	let re = new RegExp('^4'); //NOSONAR
	let amax = new RegExp('^3[47]'); //NOSONAR
	if (ccNum.match(re) != null) {
		$('#cardiconcc').attr('src', '/img/visa.jpg');
		document.getElementById('card_number').maxLength = '19';
	} else if (
		/^(5[1-5][0-9]{14}|2(22[1-9][0-9]{12}|2[3-9][0-9]{13}|[3-6][0-9]{14}|7[0-1][0-9]{13}|720[0-9]{12}))$/.test(ccNum) //NOSONAR
	) {
		$('#cardiconcc').attr('src', '/img/mastercard_PNG7.png');
		document.getElementById('card_number').maxLength = '19';
	} else if (ccNum.match(amax) != null) {
		$('#cardiconcc').attr('src', '/img/american-express-trans.png');
		document.getElementById('card_number').maxLength = '18';
	} else {
		$('#cardiconcc').attr('src', '');
	}

	if (ccNum.length == 9) {
		const regex = /(\d)\s+(?=\d)/g;
		const subst = '$1';
		let bin_no = ccNum;

		bin_no = bin_no.replace(regex, subst);

		let myPassword = key;
		let encrypted_data = CryptoJS.AES.encrypt(JSON.stringify(bin_no), myPassword);
		$.ajax({
			url: '/api/payment/binlist',
			type: 'POST',
			data: {
				encrypted_data: '' + encrypted_data + '',
			},

			success: function (data) {
				let x = document.getElementById('cardinfo');
				x.style.display = 'flex';

				document.getElementById('type').innerHTML = data.type.toUpperCase();
				document.getElementById('brand').innerHTML = data.brand.toUpperCase();
				document.getElementById('bank').innerHTML = data.bank.toUpperCase();
			},
			error: function (error) {
				console.error('Error:', errData);
			},
		});
	}

	return true;
}

function addSlash(e) { //NOSONAR
	let isMonthEntered1 = e.target.value;
	if (e.key >= 0 && e.key <= 9 && isMonthEntered1) {
		e.target.value = e.target.value + ' / ';
	}
}

function removeSlash(e) {
	let monthAndSlashRegex = '/^\d\d \/ $/'; //NOSONAR
	let isMonthAndSlashEntered = monthAndSlashRegex.match(e.target.value); //NOSONAR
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
$(document).ready(function () {

	$('#exp_date').keyup(function (e) {
		if (e.keyCode != 8) {
			if ($(this).val().length == 2) {
				if ($(this).val() >= 1 && $(this).val() <= 12) {
					$(this).val($(this).val() + '/');
				} else {
					$(this).val('');
				}
			}
		}
	});

	$('#card_number').on('keypress change', function () {
		$(this).val(function (index, value) {
			return value.replace(/\W/gi, '').replace(/(.{4})/g, '$1 ');
		});
	});

	$('#rdcardtype1,#rdcardtype2').on('keypress change', function () {
		$('#card_number').val('');
	});

	function hasOneDigit(val) { //NOSONAR
		return String(Math.abs(val)).charAt(0) == val; //NOSONAR
	}

	$('#exp_date').focusout(function () {
		let input_date = $(this).val().split('/')[0] + '/' + '20' + $(this).val().split('/')[1];

		if (isDateGreaterThanToday(input_date) == true) { //NOSONAR
			let x = document.getElementById('error_expdate');
			x.style.display = 'block';
			x.style.color = '#e71a1a';
			$(this).val('');
		} else {
			let x = document.getElementById('error_expdate');
			x.style.display = 'none';
		}

		function isDateGreaterThanToday(b) {
			let dS = b.split('/');
			let d1 = new Date(dS[1], +dS[0] - 1);
			let today = new Date();
			if (d1 > today || d1 == today) { //NOSONAR
				return false;
			} else { //NOSONAR
				return true;
			}
		}
	});
});

function proceedToQuery(orderid, key, trans_id) {
	let encrypted_data;
	if ($('#utr_number').val() == '' || $('#utr_number').val() == null) {
		document.getElementById('utr_result').style.color = 'red';
		document.getElementById('utr_result').textContent = 'Please enter UTR Number';
		return;
	}
	let data = {
		utrid: $('#utr_number').val(),
	};

	document.getElementById('loaderview').style.display = 'block';
	let myPassword = key;
	data.orderid = orderid;
	encrypted_data = CryptoJS.AES.encrypt(JSON.stringify(data), myPassword);
	$.ajax({
		url: '/core/payment/process/query',
		type: 'POST',
		data: {
			encrypted_data: '' + encrypted_data + '',
		},

		success: function (resp) {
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
		},
		error: function (error) {
			const errData = JSON.parse(error.responseText);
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
		},
	});
}
function clickevent_call(eventdata) {
	let event_data = JSON.stringify(eventdata);
	$.ajax({
		url: '/api/clickevent',
		type: 'POST',
		data: { data: event_data },

		success: function (response) { //NOSONAR
		},
		error: function (error) {
			console.error('response in click event', error);
		},
	});
}
async function submitOTP(event, trans_id, key, orderid, ordercreated) {
	event.preventDefault();
	let myPassword = key;
	let encrypted_data;
	let otpValue = document.getElementById('walletotp').value;
	let authValue = document.getElementById('walletotp_auth').value;
	let urlValue = document.getElementById('walletotp_url').value;
	if (otpValue != undefined && otpValue != '') {
		document.getElementById('loaderview').style.display = 'block';

		let otpData = {
			OTP: otpValue,
			transId: trans_id,
			orderid: orderid,
			authValue: authValue,
			urlValue: urlValue,
		};
		encrypted_data = CryptoJS.AES.encrypt(JSON.stringify(otpData), myPassword);
		document.getElementById('loaderview').style.display = 'block';
		$.ajax({
			url: '/api/OtpVerify',
			type: 'POST',
			data: {
				encrypted_data: '' + encrypted_data + '',
			},
			success: function (response) {
				
				if (response.status == true && response.message) { //NOSONAR
					wrongOTP.innerHTML = response.message;

					document.getElementById('loaderview').style.display = 'none';

					if (response.url) {
						document.getElementById('submit_OTP').disabled = true;
						document.getElementById('loaderview').style.display = 'block';
						location.href = '/core/payment/response/' + orderid;
					}
				} else {
					location.href = '/core/payment/response/' + orderid;
				}
			},
			error: function (error) {
				document.getElementById('loaderview').style.display = 'none';

				wrongOTP.innerHTML = 'Please Enter Valid OTP';
			},
		});
	} else {
		wrongOTP.innerHTML = 'Please Enter Valid OTP';
	}
}

function checkPayment(orderid, key, is_points, transid) {
	if (
		document.getElementById('errorrowcard').innerHTML ||
		document.getElementById('errorrowexpiry').innerHTML ||
		document.getElementById('errorrowcvv').innerHTML ||
		document.getElementById('errorrowholdername').innerHTML
	) {
		let cardError = document.getElementById('errorrowcard').innerHTML;
		if (cardError) {
			alert(document.getElementById('errorrowcard').innerHTML);
		}
		if (document.getElementById('errorrowexpiry').innerHTML) {
			alert(document.getElementById('errorrowexpiry').innerHTML);
		}
		if (document.getElementById('errorrowcvv').innerHTML) {
			alert(document.getElementById('errorrowcvv').innerHTML);
		}
		if (document.getElementById('errorrowholdername').innerHTML) {
			alert(document.getElementById('errorrowholdername').innerHTML);
		}
	} else {
		proceedToPayment(orderid, key, is_points, transid);
	}
}
