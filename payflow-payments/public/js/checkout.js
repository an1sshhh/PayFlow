// DEVELOPMENT MODE - Set to false for production
const DEV_MODE = false; // Toggle this to enable/disable dev features

// Test card data for development
const TEST_CARD_DATA = {
	// cardNumber: '4532015112830366', // Valid Visa test card
	cardExpiry: '12 / 29',
	cardCvv: '123',
	cardHolder: 'John Doe',
};

// Crypto utilities for client-side encryption

// Safely get payment data from JSON script block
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

document.addEventListener('DOMContentLoaded', () => {
	// Get payment data safely
	const { acquirer: acquirerData, order: orderData, merchant: merchantData } = getPaymentData();

	// Development helper function to pre-fill form
	const fillTestData = () => {
		if (!DEV_MODE) return;

		cardNumberInput.value = TEST_CARD_DATA.cardNumber.replace(/(.{4})/g, '$1 ').trim();
		cardExpiryInput.value = TEST_CARD_DATA.cardExpiry;
		cardCvvInput.value = TEST_CARD_DATA.cardCvv;
		cardHolderInput.value = TEST_CARD_DATA.cardHolder;

		// Update card icon
		const cardType = detectCardType(TEST_CARD_DATA.cardNumber);
		updateCardIcon(cardType);
	};

	// Development helper to submit form directly
	const submitTestForm = async () => {
		if (!DEV_MODE) return;

		fillTestData();

		// Wait a bit for form to update
		setTimeout(() => {
			cardForm.dispatchEvent(new Event('submit'));
		}, 100);
	};
	// Tab switching logic
	const tabs = document.querySelectorAll('.payment-method-tab');
	const paymentContents = document.querySelectorAll('.payment-content');

	tabs.forEach((tab) => {
		tab.addEventListener('click', () => {
			// Deactivate all tabs and content
			tabs.forEach((t) => t.classList.remove('active'));
			paymentContents.forEach((c) => c.classList.remove('active'));

			// Activate clicked tab and corresponding content
			tab.classList.add('active');
			document.getElementById(`${tab.dataset.tab}-payment`).classList.add('active');
		});
	});

	// Card form validation
	const cardForm = document.getElementById('card-form');
	const cardNumberInput = document.getElementById('card-number');
	const cardExpiryInput = document.getElementById('card-expiry');
	const cardCvvInput = document.getElementById('card-cvv');
	const cardHolderInput = document.getElementById('card-holder');

	const showError = (input, message) => {
		const errorDiv = document.getElementById(`${input.id}-error`);
		errorDiv.classList.add('invalid');
		if (errorDiv) {
			errorDiv.textContent = message;
		}
	};

	const clearError = (input) => {
		const errorDiv = document.getElementById(`${input.id}-error`);
		errorDiv.classList.remove('invalid');
		if (errorDiv) {
			errorDiv.textContent = '';
		}
	};

	// Luhn algorithm check
	const luhnCheck = (val) => {
		let sum = 0;
		let shouldDouble = false;
		for (let i = val.length - 1; i >= 0; i--) {
			let digit = parseInt(val.charAt(i));

			if (shouldDouble) {
				if ((digit *= 2) > 9) digit -= 9;
			}

			sum += digit;
			shouldDouble = !shouldDouble;
		}
		return sum % 10 === 0;
	};

	const validateCardNumber = () => {
		const cardNumber = cardNumberInput.value.replace(/\s/g, '');
		if (!/^\d{13,19}$/.test(cardNumber) || !luhnCheck(cardNumber)) {
			showError(cardNumberInput, 'Enter a valid card number.');
			return false;
		}
		clearError(cardNumberInput);
		return true;
	};

	const validateExpiry = () => {
		const [month, year] = cardExpiryInput.value.split(' / ');
		if (!month || !year || month < 1 || month > 12 || year.length !== 2) {
			showError(cardExpiryInput, 'Enter a valid expiry date (MM / YY).');
			return false;
		}
		const expiryDate = new Date(`20${year}`, month, 0); // Use last day of month for comparison
		if (expiryDate < new Date()) {
			showError(cardExpiryInput, 'Card has expired.');
			return false;
		}
		clearError(cardExpiryInput);
		return true;
	};

	const validateCvv = () => {
		if (!/^\d{3,4}$/.test(cardCvvInput.value)) {
			showError(cardCvvInput, 'Enter a valid CVV.');
			return false;
		}
		clearError(cardCvvInput);
		return true;
	};

	const validateHolder = () => {
		if (cardHolderInput.value.trim().length < 2) {
			showError(cardHolderInput, 'Enter the name on the card.');
			return false;
		}
		clearError(cardHolderInput);
		return true;
	};

	// Card type detection with more accurate patterns
	const detectCardType = (number) => {
		const patterns = {
			// Visa: starts with 4, length 13-19
			visa: /^4\d{0,18}$/,

			// Mastercard:
			// - 5[1-5] (traditional range)
			// - 2[2-7] (new 2017 range: 222100-272099)
			mastercard: /^(5[1-5]\d{0,14}|2(22[1-9]|2[3-9]\d|[3-6]\d{2}|7[0-1]\d|720)\d{0,12})$/,

			// American Express: starts with 34 or 37, length 15
			amex: /^3[47]\d{0,13}$/,

			// Diners Club: 30[0-5], 36, 38, length 14
			diners: /^(30[0-5]\d{0,11}|3[68]\d{0,12})$/,

			// JCB: 35, 2131, 1800, length 15-19
			jcb: /^(35\d{0,17}|2131\d{0,11}|1800\d{0,11})$/,

			// UnionPay: 62, length 16-19
			unionpay: /^62\d{0,17}$/,
		};

		// Remove spaces and check length first
		const cleanNumber = number.replace(/\s/g, '');

		// Don't detect if too short (less than 4 digits)
		if (cleanNumber.length < 4) {
			return null;
		}

		// Check patterns in order of specificity
		for (const [type, pattern] of Object.entries(patterns)) {
			if (pattern.test(cleanNumber)) {
				return type;
			}
		}
		return null;
	};

	const updateCardIcon = (cardType) => {
		const cardIcon = document.querySelector('.card-icon');
		if (!cardIcon) return;

		// Remove all card type classes
		cardIcon.classList.remove('visa', 'mastercard', 'amex', 'discover', 'diners', 'jcb', 'unionpay', 'show');

		if (cardType) {
			cardIcon.classList.add(cardType, 'show');
		}
	};

	// Prevent copy and paste on all card input fields
	const preventCopyPaste = (input) => {
		input.addEventListener('copy', (e) => e.preventDefault());
		input.addEventListener('cut', (e) => e.preventDefault());
		input.addEventListener('paste', (e) => e.preventDefault());
	};

	if (cardNumberInput) preventCopyPaste(cardNumberInput);
	if (cardExpiryInput) preventCopyPaste(cardExpiryInput);
	if (cardCvvInput) preventCopyPaste(cardCvvInput);
	if (cardHolderInput) preventCopyPaste(cardHolderInput);

	// Add real-time validation on blur
	cardNumberInput.addEventListener('blur', () => DEV_MODE || validateCardNumber());
	cardExpiryInput.addEventListener('blur', () => DEV_MODE || validateExpiry());
	cardCvvInput.addEventListener('blur', () => DEV_MODE || validateCvv());
	cardHolderInput.addEventListener('blur', () => DEV_MODE || validateHolder());

	// Format card number with spaces
	cardNumberInput.addEventListener('input', (e) => {
		const value = e.target.value.replace(/[^\d]/g, '');
		const formattedValue = value.replace(/(.{4})/g, '$1 ').trim();
		e.target.value = formattedValue;
		// Detect and show card type
		const cardType = detectCardType(value);
		updateCardIcon(cardType);
	});

	// Format expiry date with " / "
	cardExpiryInput.addEventListener('input', (e) => {
		let value = e.target.value.replace(/[^\d]/g, '');
		if (value.length > 2) {
			value = `${value.slice(0, 2)} / ${value.slice(2)}`;
		}
		e.target.value = value;
	});

	// Helper functions to reduce cognitive complexity of submit handler
	const validateForm = () => {
		if (DEV_MODE) {
			return true;
		}

		const isCardNumberValid = validateCardNumber();
		const isExpiryValid = validateExpiry();
		const isCvvValid = validateCvv();
		const isHolderValid = validateHolder();
		return isCardNumberValid && isExpiryValid && isCvvValid && isHolderValid;
	};

	const getPaymentMethodExtras = (payType, cardNumber) => {
		switch (payType) {
			case 'CARD':
			case 'NO_CARD': {
				return {
					cardNumber,
					cardExpiry: cardExpiryInput.value,
					cardCvv: cardCvvInput.value,
					cardHolder: cardHolderInput.value.trim(),
					cardType: 'CC',
					payment_method_details: {
						type: payType,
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
			}
			case 'UPI': {
				const vpa = document.getElementById('upi-id-input').value;
				return {
					payment_method_details: {
						type: 'UPI',
						upi: { vpa },
					},
				};
			}
			case 'NETBANKING': {
				const bank = document.getElementById('netbank-select').value;
				return {
					payment_method_details: {
						type: 'NETBANKING',
						bank_code: bank,
					},
				};
			}
			case 'WL': {
				const provider = document.getElementById('wallet-select').value;
				const mobile = document.getElementById('wallet-mobile-input').value;
				return {
					payment_method_details: {
						type: 'WL',
						provider,
						mobile_no: mobile,
					},
				};
			}
			default:
				return {};
		}
	};

	const sendAdobeAnalytics = async () => {
		try {
			// Adobe customer analytics
			const adobeCustomerInfo = {
				firstName: cardHolderInput.value.trim().split(' ')[0] || '',
				lastName: cardHolderInput.value.trim().split(' ')[1] || '',
				email: orderData.email || '',
				phone: orderData.phone || '',
				referenceID: orderData.merchant_order_token || '',
				price: orderData.amount || '',
				adobe_pay_type: 'card',
				session_expire: false,
			};

			const adobeEncryptedData = await cryptoUtils.encryptJSON(adobeCustomerInfo, { aud: CheckoutCrypto.AUD.ADOBE_PAY_NOW, tid: String(adobeCustomerInfo.referenceID || '') });

			fetch('/api/adobe/payNowAdobe', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ encrypted_data: adobeEncryptedData }),
			})
				.then((res) => {
					if (!res.ok) {
						throw new Error(`Adobe analytics error: ${res.status} ${res.statusText}`);
					}
					return res.json();
				})
				.then((data) => {
					window.adobeDataLayer = window.adobeDataLayer || [];
					window.adobeDataLayer.push(data);
				})
				.catch((err) => {
					console.error('Adobe analytics error:', err);
				});

			// Adobe page load analytics
			const adobePageLoadInfo = {
				referenceID: orderData.merchant_order_token || '',
				price: orderData.amount || '',
				totalDiscount: orderData.totalDiscount || 0,
				discountAppliedCount: orderData.discountAppliedCount || 0,
				hotelTaxes: orderData.hotelTaxes || 0,
				transactionId: orderData._id || '',
				email: orderData.email || '',
				phone: orderData.phone || '',
				firstName: orderData.firstName || '',
				lastName: orderData.lastName || '',
				adobe_pay_type: 'card',
				session_expire: false,
			};

			const adobePageLoadEncrypted = await cryptoUtils.encryptJSON(adobePageLoadInfo, { aud: CheckoutCrypto.AUD.ADOBE_PAGE_LOAD, tid: String(adobePageLoadInfo.referenceID || '') });
			const res = await fetch('/api/adobe/page_load', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ encrypted_data: adobePageLoadEncrypted }),
			});

			if (res.ok) {
				const data = await res.json();
				window.adobeDataLayer = window.adobeDataLayer || [];
				window.adobeDataLayer.push(data);
			} else {
				console.error('Adobe page load analytics error:', res.statusText);
			}
		} catch (error) {
			console.error('Adobe analytics error:', error);
		}
	};

	const toggleLoader = (showLoader) => {
		const checkoutContainer = document.getElementById('checkout-container');
		const loaderContainer = document.getElementById('loader-container');

		if (showLoader) {
			checkoutContainer.classList.add('hidden');
			loaderContainer.classList.remove('hidden');
		} else {
			checkoutContainer.classList.remove('hidden');
			loaderContainer.classList.add('hidden');
		}
	};

	const handlePaymentResponse = async (response) => {
		if (response.ok) {
			const responseData = await response.json();

			if (responseData.data.action_url) {
				// If the acquirer requires 3DS, open the challenge URL in an
				// iframe overlay so the user never leaves this page.
				if (responseData.data.is3DS) {
					open3DSIframe(responseData.data.action_url, responseData.data.callbackUrl || responseData.data.action_url);
					return;
				}
				window.location.href = responseData.data.action_url;
				return;
			} else {
				alert(responseData.data.message || 'Payment processing failed.');
				toggleLoader(false);
			}
		} else {
			throw new Error(`HTTP error! status: ${response.status}`);
		}
	};

	/**
	 * Opens the 3DS ACS URL inside a full-screen iframe overlay.
	 *
	 * Flow:
	 *  1. ACS page loads in the iframe — user completes bank authentication.
	 *  2. ACS redirects to callbackUrl (/core/payment/response/:id?iframe=1).
	 *  3. Server processes payment and responds with a relay page that calls
	 *     window.parent.postMessage({ type:'3ds-complete', url: finalUrl }).
	 *  4. This listener catches the message, removes the overlay, and navigates
	 *     the TOP window to the final success/fail URL — not the iframe.
	 *
	 * @param {string} acsUrl      - The 3DS redirect URL from the acquirer.
	 * @param {string} callbackUrl - shopperResultUrl with ?iframe=1.
	 */
	const open3DSIframe = (acsUrl, callbackUrl) => {
		// ── Build overlay DOM ──────────────────────────────────────────────────
		const overlay = document.createElement('div');
		overlay.id = 'threeds-overlay';
		overlay.style.cssText =
			'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,0.55);display:flex;align-items:center;justify-content:center;';

		const card = document.createElement('div');
		card.style.cssText =
			'background:#fff;border-radius:12px;box-shadow:0 8px 32px rgba(0,0,0,0.18);width:min(520px,96vw);overflow:hidden;display:flex;flex-direction:column;';

		const header = document.createElement('div');
		header.style.cssText = 'background:#1a1a2e;padding:14px 20px;display:flex;align-items:center;gap:10px;';
		header.innerHTML =
			'<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="#fff"><path d="M18 10h-1V7A5 5 0 0 0 7 7v3H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2zM9 7a3 3 0 0 1 6 0v3H9V7zm9 13H6v-8h12v8zm-6-2a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"/></svg>' +
			'<span style="color:#fff;font-size:14px;font-weight:600;">3D Secure Authentication</span>';

		const loadingDiv = document.createElement('div');
		loadingDiv.style.cssText =
			'display:flex;flex-direction:column;align-items:center;justify-content:center;padding:40px 20px;min-height:400px;';
		loadingDiv.innerHTML =
			'<style>@keyframes _3ds_spin{to{transform:rotate(360deg)}}</style>' +
			'<div style="width:44px;height:44px;border:4px solid #e5e7eb;border-top-color:#1a1a2e;border-radius:50%;animation:_3ds_spin 0.75s linear infinite;margin-bottom:14px;"></div>' +
			'<p style="color:#6b7280;font-size:13px;margin:0;">Loading secure authentication…</p>';

		const iframe = document.createElement('iframe');
		iframe.id = 'threeds-frame';
		iframe.title = '3D Secure Authentication';
		// No sandbox — ACS pages need unrestricted iframe access
		iframe.style.cssText = 'width:100%;height:480px;border:none;display:none;';

		const footer = document.createElement('div');
		footer.style.cssText = 'border-top:1px solid #f3f4f6;padding:10px 20px;';
		footer.innerHTML =
			'<span style="font-size:11px;color:#9ca3af;">Secured by 3D Secure — your card details are protected</span>';

		card.appendChild(header);
		card.appendChild(loadingDiv);
		card.appendChild(iframe);
		card.appendChild(footer);
		overlay.appendChild(card);
		document.body.appendChild(overlay);

		let done = false;
		let loadCount = 0;

		// ── Close overlay and navigate TOP window to final URL ─────────────────
		const finish = (url) => {
			if (done) return;
			done = true;
			const el = document.getElementById('threeds-overlay');
			if (el) el.remove();
			window.top.location.href = url || callbackUrl;
		};

		// ── PRIMARY: postMessage from the relay page ───────────────────────────
		// The controller renders a tiny script that sends { type:'3ds-complete', url }
		// when ?iframe=1 is present. This is the reliable cross-origin completion signal.
		window.addEventListener('message', function onMsg(evt) {
			if (!evt.data) return;
			if (evt.data.type === '3ds-complete') {
				window.removeEventListener('message', onMsg);
				finish(evt.data.url || callbackUrl);
			}
		});

		// ── FALLBACK: same-origin navigation detection via load event ──────────
		iframe.addEventListener('load', function () {
			loadCount++;
			if (loadCount === 1) {
				// ACS page rendered — show it, hide spinner
				loadingDiv.style.display = 'none';
				iframe.style.display = 'block';
				// Show manual escape after 90 s
				setTimeout(function () {
					if (!done) {
						footer.innerHTML =
							'<span style="font-size:11px;color:#6b7280;">Taking too long? ' +
							'<a href="' +
							callbackUrl +
							'" target="_top" style="color:#1a1a2e;">Click here to continue</a></span>';
					}
				}, 90000);
				return;
			}
			// loadCount >= 2: ACS has finished and navigated.
			// postMessage should already handle this, but check as a safety net.
			try {
				var href = iframe.contentWindow.location.href;
				if (href && href !== 'about:blank' && href.indexOf('/core/payment/response/') !== -1) {
					setTimeout(function () {
						if (!done) finish(callbackUrl);
					}, 300);
				}
			} catch (_) {
				// Cross-origin: the relay postMessage will handle it
			}
		});

		// ── Set src after attaching listeners ──────────────────────────────────
		iframe.src = acsUrl;
	};

	cardForm.addEventListener('submit', async (e) => {
		e.preventDefault();

		if (!validateForm()) {
			return;
		}

		try {
			const cardNumber = cardNumberInput.value.replace(/\s/g, '');
			const activeTab = document.querySelector('.payment-method-tab.active');
			const payType = activeTab?.dataset.payType || 'CARD';

			// Create payload object
			const payloadData = {
				order: orderData,
				merchant: merchantData,
				acquirer: acquirerData,
				payType,
				saveCard: false,
				...getPaymentMethodExtras(payType, cardNumber),
			};

			// Encrypt the payload
			const encryptedPayload = await cryptoUtils.encryptJSON(payloadData, { aud: CheckoutCrypto.AUD.PAYMENT_SEAMLESS, tid: String(orderData._id) });
			const finalPayload = { payload: encryptedPayload };

			// Show loader and send analytics
			toggleLoader(true);
			await sendAdobeAnalytics();

			// Send payment request
			const response = await fetch(`/api/payment/seamless/${orderData._id}`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(finalPayload),
			});

			await handlePaymentResponse(response);
		} catch (error) {
			console.error('Payment processing error:', error);
			alert('Error processing payment. Please try again.');
			toggleLoader(false);
		}
	});

	// Development mode helpers
	if (DEV_MODE) {
		// Make functions globally available for console
		window.fillTestData = fillTestData;
		window.submitTestForm = submitTestForm;

		// Add keyboard shortcut for quick testing
		document.addEventListener('keydown', (e) => {
			if (e.ctrlKey && e.shiftKey && e.key === 'T') {
				e.preventDefault();
				submitTestForm();
			}
		});

		// Auto-fill on page load for convenience
		setTimeout(fillTestData, 500);
	}
});
