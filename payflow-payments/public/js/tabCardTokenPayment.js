const getPaymentData = () => {
	try {
		const paymentDataElement = document.getElementById('payment-data');
		if (!paymentDataElement) {
			console.warn('Payment data element not found');
			return {
				acquirer: {},
				order: {},
				merchant: {},
			};
		}

		const jsonData = paymentDataElement.textContent || paymentDataElement.innerText;
		if (!jsonData.trim()) {
			console.warn('Payment data is empty');
			return {
				acquirer: {},
				order: {},
				merchant: {},
			};
		}

		const parsedData = JSON.parse(jsonData);

		return {
			acquirer: parsedData.acquirer || {},
			order: parsedData.order || {},
			merchant: parsedData.merchant || {},
		};
	} catch (error) {
		console.error('Error parsing payment data:', error);
		return {
			acquirer: {},
			order: {},
			merchant: {},
		};
	}
};

function getCardDetails() {
	try {
		const cardDetailsElement = document.getElementById('card-details');
		if (!cardDetailsElement) {
			console.warn('Card details element not found');
			return {
				cardNumber: '',
				cardName: '',
				expDate: '',
				dec_key: '',
			};
		}
		const jsonData = cardDetailsElement.textContent || cardDetailsElement.innerText;
		if (!jsonData.trim()) {
			console.warn('Card details are empty');
			return {
				cardNumber: '',
				cardName: '',
				expDate: '',
				dec_key: '',
			};
		}
		return JSON.parse(jsonData);
	} catch (error) {
		console.error('Error parsing card details:', error);
		return {
			cardNumber: '',
			cardName: '',
			expDate: '',
			dec_key: '',
		};
	}
}

// The CVV field is rendered disabled when the saved card is charged through N-Genius's stored
// token (recaptureCsc:false), so no CVV is collected and it must not be required to submit.
function isCvvSkipped() {
	const cvvInput = document.getElementById('cvv');
	return Boolean(cvvInput && cvvInput.disabled);
}

// Usage in your main logic:

document.addEventListener('DOMContentLoaded', () => {
	// Get payment data safely
	const { acquirer: acquirerData, order: orderData, merchant: merchantData } = getPaymentData();
	const { cardNumber, cardName, expDate, dec_key } = getCardDetails();

	const btn = document.getElementById('submit');

	if (btn) {
		btn.addEventListener('click', async (event) => {
			event.preventDefault();
			btn.disabled = true;
			btn.classList.add('button-disabled');

			try {
				// Check if CVV is present
				let cvv = document.getElementById('cvv') ? document.getElementById('cvv').value : '';
				let cvvPresent = cvv;
				if (!cvvPresent) {
					const cvvInput = document.querySelector('input[type="password"], input[name="cvv"], #cvv, #cardCode');
					cvv = cvvInput ? cvvInput.value : '';
				}
				const cvvErrorElem = document.getElementById('errorrowcvv');
				if (!cvv && !isCvvSkipped()) {
					if (cvvErrorElem) {
						cvvErrorElem.textContent = 'CVV is required';
						cvvErrorElem.style.display = 'inline';
					} else {
						alert('CVV is required');
					}
					return false;
				} else if (cvvErrorElem) {
					cvvErrorElem.textContent = '';
					cvvErrorElem.style.display = 'none';
				}

				let card_type = $('input[name="rdcardtype"]:checked').val();
				let card_type1 = card_type == 'option1' ? 'CC' : 'DC';

				let data = {
					pay_type: 'CARDS',
					cardType: card_type1,
					cardNumber: cardNumber,
					cardExpiry: expDate,
					cardCvv: cvv,
					card_holder_name: cardName,
					saved_card_flag: 0,
					orderid: orderData._id,
					acquirer: acquirerData,
					merchant: merchantData,
					cardHolder: cardName,
				};
				sendPaymentToUrbanledger(data, dec_key, orderData);
				// }
			} catch (error) {
				console.error('Error processing payment:', error);
				alert('An error occurred while processing your payment. Please try again.');
			} finally {
				btn.disabled = false;
				btn.classList.remove('button-disabled');
			}
		});
	}
});

async function saveCard(payload) {
	// Check if CVV is present
	let { resp, order, cardName, cardNumber, expDate, dec_key, acquirerData, merchantData, orderData, cvv } = payload; //NOSONAR
	let cvvPresent = cvv;

	if (!cvvPresent) {
		const cvvInput = document.querySelector('input[type="password"], input[name="cvv"], #cvv, #cardCode');
		cvv = cvvInput ? cvvInput.value : '';
	}
	const cvvErrorElem = document.getElementById('errorrowcvv');
	if (!cvv && !isCvvSkipped()) {
		if (cvvErrorElem) {
			cvvErrorElem.textContent = 'CVV is required';
			cvvErrorElem.style.display = 'inline';
		} else {
			alert('CVV is required');
		}
		return false;
	} else if (cvvErrorElem) {
		cvvErrorElem.textContent = '';
		cvvErrorElem.style.display = 'none';
	}

	let card_type = $('input[name="rdcardtype"]:checked').val();
	let card_type1 = card_type == 'option1' ? 'CC' : 'DC';

	let data = {
		pay_type: 'CARDS',
		card_type: card_type1,
		// "card_name": card_name,
		cardNumber: cardNumber,
		cardExpiry: expDate,
		card_cvv: cvv,
		card_holder_name: cardName,
		saved_card_flag: 0,
		orderid: order._id,
		acquirer: acquirerData,
		merchant: merchantData,
		cardHolder: cardName,
	};
	await sendPaymentToUrbanledger(data, dec_key, order);
	// }
}

function sendPaymentDataToAnet(orderid, CLIENT_KEY, YOUR_API_LOGIN_ID, cardName, cardNumber, expDate) {
	let card_number = cardNumber;
	let exp_date = expDate;
	// Get cardCode from CVV input
	let cardCode = document.getElementById('cvv') ? document.getElementById('cvv').value : '';

	let authData = {
		clientKey: CLIENT_KEY,
		apiLoginID: YOUR_API_LOGIN_ID,
	};

	let cardData = {
		cardNumber: card_number, // Use sanitized card number
		month: exp_date.split('/')[0], // Assuming exp_date is in MM/YYYY format
		year: exp_date.split('/')[1], // Assuming exp_date is in MM/YYYY format
		cardCode: cardCode, // Use the CVV value here
	};

	let secureData = {
		authData: authData,
		cardData: cardData,
	};

	Accept.dispatchData(secureData, responseHandler);

	function responseHandler(response) {
		if (response.messages.resultCode === 'Error') {
			let errorMessages = response.messages.message.map((msg) => `${msg.code}: ${msg.text}`).join('\n');
			alert('Error: ' + errorMessages);
			document.getElementById('submit').disabled = false;
			document.getElementById('submit').classList.remove('button-disabled');
		} else {
			paymentFormUpdate(response.opaqueData, orderid);
		}
	}
}

function paymentFormUpdate(opaqueData, orderid) {
	// Prepare the data to send to the server
	const payload = {
		dataDescriptor: opaqueData.dataDescriptor,
		dataValue: opaqueData.dataValue,
	};

	// Use fetch to send the data to the server
	fetch('/core/payment/response/' + orderid, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
		},
		body: JSON.stringify(payload),
	})
		.then((response) => {
			if (!response.ok) {
				throw new Error(`HTTP error! status: ${response.status}`);
			}
			return response.json();
		})
		.then((data) => {
			//redirect to data.url
			if (data.url) {
				window.location.href = data.url;
			}

			// Handle success response
		})
		.catch((error) => {
			console.error('Failed to fetch:', error);
			alert('An error occurred while processing the payment. Please try again.');
		});
}

async function sendPaymentToUrbanledger(data, myPassword, order) {
	document.getElementById('loaderview').style.display = 'block';

	const encryptedPayload = await cryptoUtils.encryptJSON(data, { aud: CheckoutCrypto.AUD.PAYMENT_SEAMLESS, tid: String(order._id) });

	// Final payload to send to server
	const finalPayload = {
		payload: encryptedPayload,
	};

	const response = await fetch(`/api/payment/seamless/${order._id}`, {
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
}

function clickevent_call(eventdata) {
	let event_data = JSON.stringify(eventdata);
	$.ajax({
		url: '/api/clickevent',
		type: 'POST',
		data: { data: event_data },

		success: function (response) {
			// Initialize window.adobeDataLayer if not defined
		},
		error: function (error) {
			console.error('response in click event', error);
		},
	});
}
