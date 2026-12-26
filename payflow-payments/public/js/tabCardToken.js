async function saveCard(payflowPublicRsa, mid, password, refId, custId, tokenExp, url, orderId) { //NOSONAR
	try {
		// Use JSEncrypt for RSA encryption
		let cardNumber = document.getElementById('cardNumber').value.replace(/\s+/g, ''); // Remove spaces
		let cardName = document.getElementById('cardName').value;
		let expDate = document.getElementById('expDate').value;
		let cvv = document.getElementById('cvv').value;

		if (!cardNumber || !cardName || !expDate || !cvv) {
			alert('Please fill in all fields.');
			return;
		}
		// Validate card number length
		if (cardNumber.length < 16 || cardNumber.length > 19) {
			const errorElem = document.getElementById('cardNumberError');
			errorElem.textContent = 'Card number must be between 16 and 19 digits.';
			return;
		}
		// Validate card number using Luhn's algorithm
		const cardNumberValidation = isValidCardNumber(cardNumber);
		if (!cardNumberValidation.valid) {
			const errorElem = document.getElementById('cardNumberError');
			errorElem.textContent = cardNumberValidation.message;
			return;
		} else {
			const errorElem = document.getElementById('cardNumberError');
			errorElem.textContent = ''; // Clear error if valid
		}

		if (document.getElementById('expiryError').textContent) {
			return;
		}

		if (document.getElementById('cvvError').textContent) {
			return;
		}

		let formattedPayFlowPublicRsa = await fomattedRsaKeys(payflowPublicRsa, 'public');

		if (!formattedPayFlowPublicRsa.status) {
			alert('Error in formattedClientPublicRsa: ' + formattedPayFlowPublicRsa.message);
			return;
		}

		let formattedPayFlowPublicRsaKey = formattedPayFlowPublicRsa.key;

		let cardDetails = cardName + ' | ' + cardNumber + ' | ' + expDate;

		if (tokenExp && tokenExp == 'undefined') {
			tokenExp = null;
		}

		let cardReq = {
			ref_id: refId,
			cust_id: custId,
			card_details: cardDetails,
			token_exp: tokenExp,
			order_id: orderId,
			cvv: cvv,
			saveCardHtml: true
		};

		let encReq = await encryptWithPublicKey(formattedPayFlowPublicRsaKey, JSON.stringify(cardReq));

		await callSaveCardTokenAPI(encReq, mid, password, url);

	} catch (err) {
		console.error('Error in saveCard function:', err);
		alert('An unexpected error occurred. Please try again later.');
		return;
	}

}

async function fomattedRsaKeys(key, type) {
	try {
		if (type == 'public') {
			const publicKey = key
				.replace(/-----BEGIN PUBLIC KEY-----/, '')
				.replace(/-----END PUBLIC KEY-----/, '')
				.replace(/\s+/g, '');

			// Split into 64-character lines
			const formattedBody = publicKey.match(/.{1,64}/g).join('\n');

			// Reconstruct the full key
			let formattedPublicKey = `-----BEGIN PUBLIC KEY-----\n${formattedBody}\n-----END PUBLIC KEY-----`;
			return {
				status: true,
				key: formattedPublicKey,
			};
		}

		if (type == 'private') {
			const privateKey = key
				.replace(/-----BEGIN RSA PRIVATE KEY-----/, '')
				.replace(/-----END RSA PRIVATE KEY-----/, '')
				.replace(/\s+/g, '');

			// Split into 64-character lines
			const formattedBody = privateKey.match(/.{1,64}/g).join('\n');

			// Reconstruct the full key
			let formattedPrivateKey = `-----BEGIN RSA PRIVATE KEY-----\n${formattedBody}\n-----END RSA PRIVATE KEY-----`;
			return {
				status: true,
				key: formattedPrivateKey,
			};
		}
	} catch (err) {
		console.error('Error in fomattedRsaKeys', err);
		return {
			status: false,
			message: 'Error in fomattedRsaKeys: ' + err.message,
		};
	}
}

async function callSaveCardTokenAPI(enc_req, mid, password, url) {
	const apiUrl = url + '/api/saveCardToken';

	const headers = {
		'Content-Type': 'application/json',
		mid: mid,
		password: password,
	};

	const payload = {
		encReq: enc_req,
	};

	try {
		// Show loader
		const loader = document.getElementById('loaderview');
		if (loader) {
			loader.style.display = 'flex';
		}

		const response = await fetch(apiUrl, {
			method: 'POST',
			headers: headers,
			body: JSON.stringify(payload),
		});

		const result = await response.json();

		if (response.ok) {
			if (result?.createPayment?.data?.action_url) {
				window.location.href = result.createPayment.data.action_url;
				return;
			} else {
				// Hide loader on success without redirect
				if (loader) {
					loader.style.display = 'none';
				}
				alert('Card saved successfully!');
			}
		} else {
			// Hide loader on error
			if (loader) {
				loader.style.display = 'none';
			}
			let message = 'Failed to save card: ' + (result?.message || 'Unknown error');
			alert(message);
		}
	} catch (error) {
		console.error('Error calling saveCardToken API:', error);
		
		// Hide loader on error
		const loader = document.getElementById('loaderview');
		if (loader) {
			loader.style.display = 'none';
		}
		alert('An error occurred while saving the card.');
	}
}

function isNumber(evt) {
	const errorElem = document.getElementById('cardNumberError');
	errorElem.textContent = ''; // Clear error if valid
	const charCode = evt.which ? evt.which : evt.keyCode;
	// Allow numbers only (48-57 are 0–9), and allow backspace (8)
	return ((charCode >= 48 && charCode <= 57) || charCode === 8);
}

function validateCardName(input) {
	const errorElem = document.getElementById('cardNameError');
	// Convert to uppercase while typing
	input.value = input.value.toUpperCase();
	// Allow only letters and spaces
	let value = input.value;
	if (!/^[A-Z\s]*$/.test(value)) {
		input.value = value.replace(/[^A-Z\s]/g, '');
		errorElem.textContent = 'Only letters and spaces allowed';
	} else if (value.length < 2 || value.length > 26) {
		input.value = value.slice(0, 26);
		errorElem.textContent = 'Card name must be between 2 and 26 characters.';
	} else {
		errorElem.textContent = '';
	}
}

function formatAndValidateExpiry(input) {
	let value = input.value.replace(/\D/g, '');
	if (value.length > 4) value = value.slice(0, 4);

	// Auto-insert slash after MM
	if (value.length > 2) {
		value = value.slice(0, 2) + '/' + value.slice(2);
	}
	input.value = value;

	const errorElem = document.getElementById('expiryError');
	errorElem.textContent = '';

	// Validation
	if (value.length === 5) {
		const [mm, yy] = value.split('/');
		const month = parseInt(mm, 10);
		const year = parseInt(yy, 10) + 2000; // YY to YYYY

		const now = new Date();
		const currentMonth = now.getMonth() + 1;
		const currentYear = now.getFullYear();

		if (isNaN(month) || isNaN(year) || month < 1 || month > 12) {
			errorElem.textContent = 'Invalid expiry date format';
		} else if (year < currentYear || (year === currentYear && month < currentMonth)) {
			errorElem.textContent = 'Card has expired';
		}
	} else if (value.length > 0 && value.length < 5) {
		errorElem.textContent = 'Enter expiry as MM/YY';
	}
}

function validateCVV(input) {
	const errorElem = document.getElementById('cvvError');
	
	// Remove non-numeric characters
	let value = input.value.replace(/\D/g, '');
	
	// Limit to 4 digits (some cards like Amex use 4 digits)
	if (value.length > 4) {
		value = value.slice(0, 4);
	}
	
	input.value = value;
	
	// Clear error initially
	errorElem.textContent = '';
	
	// Validate CVV length
	if (value.length > 0 && value.length < 3) {
		errorElem.textContent = 'CVV must be 3 or 4 digits';
	} else if (value.length === 0) {
		errorElem.textContent = 'CVV is required';
	}
}

function isValidCardNumber(cardNumber) {
	// Remove spaces
	cardNumber = cardNumber.replace(/\s+/g, '');
	// Check length
	if (cardNumber.length < 16 || cardNumber.length > 19) {
		return { valid: false, message: 'Card number must be between 16 and 19 digits.' };
	}
	// Luhn's Algorithm
	let sum = 0;
	let shouldDouble = false;
	for (let i = cardNumber.length - 1; i >= 0; i--) {
		let digit = parseInt(cardNumber[i]);
		if (shouldDouble) {
			digit *= 2;
			if (digit > 9) digit -= 9;
		}
		sum += digit;
		shouldDouble = !shouldDouble;
	}
	if (sum % 10 !== 0) {
		return { valid: false, message: 'Invalid card number.' };
	}
	return { valid: true };
}

async function encryptWithPublicKey(publicKeyPem, data) {
	const encoder = new TextEncoder();
	const keyData = publicKeyPem
		.replace(/-----BEGIN PUBLIC KEY-----/, '')
		.replace(/-----END PUBLIC KEY-----/, '')
		.replace(/\n/g, '');
	const binaryDer = atob(keyData);
	const binaryDerBuffer = new Uint8Array([...binaryDer].map((char) => char.charCodeAt(0)));

	const publicKey = await window.crypto.subtle.importKey(
		'spki',
		binaryDerBuffer.buffer,
		{
			name: 'RSA-OAEP',
			hash: 'SHA-256',
		},
		false,
		['encrypt']
	);

	const encrypted = await window.crypto.subtle.encrypt(
		{
			name: 'RSA-OAEP',
		},
		publicKey,
		encoder.encode(data)
	);

	return btoa(String.fromCharCode(...new Uint8Array(encrypted)));
}
