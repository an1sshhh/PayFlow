// DEVELOPMENT MODE - Set to false for production
const DEV_MODE = true; // Toggle this to enable/disable dev features

// Test card data for development
const TEST_CARD_DATA = {
	cardNumber: '2303779999000408', // Valid Visa test card
	cardExpiry: '12 / 29',
	cardCvv: '123',
	cardHolder: 'Sandesh Ghone',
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
				balancePayload: {},
			};
		}

		const jsonData = paymentDataElement.textContent || paymentDataElement.innerText;
		if (!jsonData.trim()) {
			console.warn('Payment data is empty');
			return {
				acquirer: {},
				order: {},
				merchant: {},
				balancePayload: {},
			};
		}

		const parsedData = JSON.parse(jsonData);

		return {
			acquirer: parsedData.acquirer || {},
			order: parsedData.order || {},
			merchant: parsedData.merchant || {},
			balancePayload: parsedData.balancePayload || {},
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

document.querySelectorAll('.payment-method-tab').forEach((tab) => {
	tab.addEventListener('click', () => {
		// Remove active class from all tabs
		document.querySelectorAll('.payment-method-tab').forEach((t) => t.classList.remove('active'));
		// Add active class to clicked tab
		tab.classList.add('active');

		// Hide all payment contents
		document.querySelectorAll('.payment-content').forEach((content) => content.classList.remove('active'));

		// Show selected payment content based on data-tab attribute
		const tabName = tab.getAttribute('data-tab');
		const contentToShow = document.getElementById(`${tabName}-payment`);
		if (contentToShow) contentToShow.classList.add('active');
	});
});

document.addEventListener('DOMContentLoaded', () => {
	// Get payment data safely
	const { acquirer: acquirerData, order: orderData, merchant: merchantData, balancePayload } = getPaymentData();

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
	const toggle = document.getElementById('paymentToggle');
	const pointsValue = document.getElementById('points-value');
	const pointsDisplayLabel = document.getElementById('points-display-label');
	const pointsValueLabel = document.getElementById('points-value-label');
	const pointsInputContainer = document.getElementById('points-input-container');

	// Check if all required elements exist
	if (
		!toggle ||
		!pointsValue ||
		!pointsDisplayLabel ||
		!pointsValueLabel ||
		!pointsInputContainer ||
		!cardNumberInput
	) {
		return; // Exit if any element is missing
	}

	// Set initial points value (you can fetch this from your backend)
	let points = 100; // Will be updated from API
	pointsValue.textContent = points;
	pointsValueLabel.textContent = points;

	const pointsInput = document.getElementById('points-input');
	const pointsUsageDisplay = document.getElementById('points-usage-display');
	const pointsUsedAmount = document.getElementById('points-used-amount');
	let pointMultiplier = 1;

	toggle.addEventListener('change', async () => {
		if (toggle.checked) {
			// Show Points display and input after 3 seconds
			// put api call here to fetch latest points if needed
			if (!cardNumberInput.value.trim()) {
				alert('Please add card number first.');
				toggle.checked = false;
				return;
			}

			// Disable card input field while fetching and after fetching points
			cardNumberInput.disabled = true;
			cardNumberInput.title = 'Card number is locked. Toggle off to enter a different card.';

			// Generate a unique request ID (simple random string)
			const requestId = 'req-' + Date.now() + '-' + Math.floor(Math.random() * 1000000);

			// Get current date in YYYY-MM-DD format for timestamp
			const now = new Date();
			const year = now.getFullYear();
			const month = String(now.getMonth() + 1).padStart(2, '0');
			const day = String(now.getDate()).padStart(2, '0');
			const timestamp = `${year}-${month}-${day}`;

			// console.log('CryptoUtils initialized', cryptoUtils);

			let payloadData = balancePayload || {};
			payloadData.card_number = cardNumberInput.value; // Encrypt the entire payload as a single encrypted string
			const encryptedPayload = await cryptoUtils.encryptJSON(payloadData, { aud: CheckoutCrypto.AUD.ENBD_BALANCE_INQUIRY, tid: String(order?.trans_id || '') });

			// Final payload to send to server
			const finalPayload = {
				payload: encryptedPayload,
			};

			fetch(`http://localhost:8000/api/ENBD/balance-inquiry/${order?.trans_id || ''}`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					mid: '863b74a3ad88434a6a1b',
					password: '63b74a3ad88434a6a1b0826c7',
				},
				body: JSON.stringify(finalPayload),
			})
				.then((response) => response.json())
				.then((data) => {
					const balance = data.balancevalues || {};
					points = parseInt(balance.pointbalance || '100', 10); // Update the outer points variable
					pointMultiplier = parseFloat(balance.ratio || '1');

					pointsValue.textContent = points;
					pointsValueLabel.textContent = points;

					pointsDisplayLabel.style.display = 'inline-block';
					pointsInputContainer.style.display = 'flex';

					// Prefill points input with value from API
					if (pointsInput) {
						pointsInput.value = points;
					} // Calculate deduction and final amount
					const pointsDeduction = points * pointMultiplier;
					let finalAmount = totalAmount - pointsDeduction;

					// Ensure minimum payment amount is 1
					if (finalAmount <= 0) {
						finalAmount = 1;
					}

					// Update left side view with calculations
					if (maxPointsEl) maxPointsEl.textContent = points;
					if (userPointsEl) userPointsEl.textContent = points;
					if (pointMultiplierEl) pointMultiplierEl.textContent = pointsDeduction.toFixed(2);
					if (finalAmountEl) finalAmountEl.textContent = currency + ' ' + finalAmount.toFixed(2);

					// Update Pay button
					const payButton = document.querySelector('.pay-button');
					if (payButton) {
						payButton.textContent = 'Pay ' + currency + ' ' + finalAmount.toFixed(2);
					}

					// Store the entered points for later use
					lastEnteredPoints = points;

					pointsUsageDisplay.style.display = 'block';
				})
				.catch((error) => {
					console.error('Error fetching points:', error);
					// Re-enable card input on error
					cardNumberInput.disabled = false;
					cardNumberInput.title = '';
					cardNumberInput.placeholder = 'Enter card number';
					toggle.checked = false;
				});
		} else {
			// Hide Points display and input
			pointsDisplayLabel.style.display = 'none';
			pointsInputContainer.style.display = 'none';
			pointsUsageDisplay.style.display = 'none';

			// Enable card input field
			cardNumberInput.disabled = false;
			cardNumberInput.title = '';
			cardNumberInput.placeholder = 'Enter card number';

			// Clear card input field
			cardNumberInput.value = '';

			// Clear points input field
			if (pointsInput) {
				pointsInput.value = '';
			}

			// Clear points error if any
			const pointsError = document.getElementById('points-error');
			if (pointsError) {
				pointsError.textContent = '';
				pointsError.style.display = 'none';
			}

			// Reset points values
			pointsValue.textContent = '0';
			pointsValueLabel.textContent = '0';
			lastEnteredPoints = 0;
			pointMultiplier = 0;

			// Reset Pay button to original amount
			const payButton = document.querySelector('.pay-button');
			if (payButton) {
				payButton.textContent = 'Pay ' + currency + ' ' + totalAmount.toFixed(2);
			}

			// Reset left side display
			if (maxPointsEl) maxPointsEl.textContent = '0';
			if (userPointsEl) userPointsEl.textContent = '0';
			if (pointMultiplierEl) pointMultiplierEl.textContent = '0.00';
			if (finalAmountEl) finalAmountEl.textContent = currency + ' ' + totalAmount.toFixed(2);
		}
	});

	// Get additional elements for points calculation
	const maxPointsEl = document.getElementById('max-points');
	const userPointsEl = document.getElementById('user-points');
	const pointMultiplierEl = document.getElementById('point-multiplier');
	const finalAmountEl = document.getElementById('final-amount');

	// Get order amount and currency from the page
	const amountEl = document.querySelector('.amount-info .amount');
	const amountText = amountEl ? amountEl.textContent.trim() : '₹ 0';
	const currency = amountText.split(' ')[0];
	const totalAmount = parseFloat(amountText.split(' ')[1]) || 0;

	let timeoutId = null;
	let lastEnteredPoints = 0; // Store last entered points value

	// Handle points input - show dynamic preview
	if (pointsInput) {
		pointsInput.addEventListener('input', (e) => {
			const enteredPoints = e.target.value.trim();

			// Clear previous timeout
			if (timeoutId) {
				clearTimeout(timeoutId);
			}

			if (enteredPoints && !isNaN(enteredPoints) && parseInt(enteredPoints) > 0) {
				const userPoints = parseInt(enteredPoints);

				const pointsError = document.getElementById('points-error');
				// console.log('User entered points:', userPoints, points);
				if (userPoints > points) {
					if (pointsError) {
						pointsError.textContent = 'Insufficient points!';
						pointsError.style.display = 'block';
					}
					return;
				}

				// Calculate values
				const pointsValue = userPoints * pointMultiplier;

				// Check if points value exceeds total amount
				if (pointsValue > totalAmount) {
					if (pointsError) {
						pointsError.textContent =
							'Points value (' +
							currency +
							' ' +
							pointsValue.toFixed(2) +
							') cannot exceed the total amount (' +
							currency +
							' ' +
							totalAmount.toFixed(2) +
							')';
						pointsError.style.display = 'block';
					}
					return;
				} // Clear error if validation passes
				if (pointsError) {
					pointsError.textContent = '';
					pointsError.style.display = 'none';
				}

				const pointsDeduction = pointsValue; // This is the value in currency
				let finalAmount = totalAmount - pointsDeduction;

				// Ensure minimum payment amount is 1
				if (finalAmount <= 0) {
					finalAmount = 1;
				}

				// Update display
				if (maxPointsEl) maxPointsEl.textContent = points;
				if (userPointsEl) userPointsEl.textContent = userPoints;
				if (pointMultiplierEl) pointMultiplierEl.textContent = pointsValue.toFixed(2);
				if (finalAmountEl) finalAmountEl.textContent = currency + ' ' + finalAmount.toFixed(2);

				// Update Pay button
				const payButton = document.querySelector('.pay-button');
				if (payButton) {
					payButton.textContent = 'Pay ' + currency + ' ' + finalAmount.toFixed(2);
				}

				// Store the entered points for later use
				lastEnteredPoints = userPoints;

				pointsUsageDisplay.style.display = 'block';
			} else if (enteredPoints === '') {
				// If input is cleared, reset to original values but keep display visible
				if (userPointsEl) userPointsEl.textContent = '0';
				if (finalAmountEl) finalAmountEl.textContent = currency + ' ' + totalAmount.toFixed(2);

				// Reset Pay button to original amount
				const payButton = document.querySelector('.pay-button');
				if (payButton) {
					payButton.textContent = 'Pay ' + currency + ' ' + totalAmount.toFixed(2);
				}

				lastEnteredPoints = 0;

				// Clear error if any
				const pointsError = document.getElementById('points-error');
				if (pointsError) {
					pointsError.textContent = '';
					pointsError.style.display = 'none';
				}
			}
		});

		// Handle Enter key press
		pointsInput.addEventListener('keypress', (e) => {
			if (e.key === 'Enter') {
				e.preventDefault();

				// Clear timeout
				if (timeoutId) {
					clearTimeout(timeoutId);
				}

				const enteredPoints = parseInt(e.target.value.trim());
				if (!isNaN(enteredPoints) && enteredPoints > 0) {
					const pointsError = document.getElementById('points-error');

					if (enteredPoints > points) {
						if (pointsError) {
							pointsError.textContent = 'Insufficient points! Available points : ' + points;
							pointsError.style.display = 'block';
						}
						pointsUsageDisplay.style.display = 'none';
						return;
					}

					// Show after 3 seconds on Enter press
					setTimeout(() => {
						// Calculate values
						const pointsValue = enteredPoints * pointMultiplier;

						// Check if points value exceeds total amount
						if (pointsValue > totalAmount) {
							if (pointsError) {
								pointsError.textContent =
									'Points value (' +
									currency +
									' ' +
									pointsValue.toFixed(2) +
									') cannot exceed the total amount (' +
									currency +
									' ' +
									totalAmount.toFixed(2) +
									')';
								pointsError.style.display = 'block';
							}
							pointsUsageDisplay.style.display = 'none';
							return;
						} // Clear error if validation passes
						if (pointsError) {
							pointsError.textContent = '';
							pointsError.style.display = 'none';
						}

						const pointsDeduction = pointsValue; // This is the value in currency
						let finalAmount = totalAmount - pointsDeduction;

						// Ensure minimum payment amount is 1
						if (finalAmount <= 0) {
							finalAmount = 1;
						}

						// Update display
						if (maxPointsEl) maxPointsEl.textContent = points;
						if (userPointsEl) userPointsEl.textContent = enteredPoints;
						if (pointMultiplierEl) pointMultiplierEl.textContent = pointsValue.toFixed(2);
						if (finalAmountEl) finalAmountEl.textContent = currency + ' ' + finalAmount.toFixed(2);

						// Update Pay button
						const payButton = document.querySelector('.pay-button');
						if (payButton) {
							payButton.textContent = 'Pay ' + currency + ' ' + finalAmount.toFixed(2);
						}

						// Store the entered points for later use
						lastEnteredPoints = enteredPoints;

						pointsUsageDisplay.style.display = 'block';
					}, 0);
				}
			}
		});
	}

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
		// e.target.value = e.target.value
		//  .replace(/[^\d]/g, '')
		//  .replace(/(.{4})/g, '$1 ')
		//  .trim();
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

	cardForm.addEventListener('submit', async (e) => {
		e.preventDefault();

		let isFormValid = true;

		// Skip validation in dev mode, otherwise run full validation
		if (!DEV_MODE) {
			const isCardNumberValid = validateCardNumber();
			const isExpiryValid = validateExpiry();
			const isCvvValid = validateCvv();
			const isHolderValid = validateHolder();
			isFormValid = isCardNumberValid && isExpiryValid && isCvvValid && isHolderValid;
		} else {
			console.log('🔧 DEV MODE: Skipping validation');
		}

		if (isFormValid) {
			try {
				const cardNumber = cardNumberInput.value.replace(/\s/g, '');

				const activeTab = document.querySelector('.payment-method-tab.active');
				const payType = activeTab?.dataset.payType || 'CARD';
				// Create payload object with sensitive data and server data
				let payloadData = {
					order: orderData,
					merchant: merchantData,
					acquirer: acquirerData,
					payType,
					saveCard: false,
				};
				const extras = (() => {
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
				})();

				payloadData = { ...payloadData, ...extras }; // Add point redemption details if toggle was ON and points were fetched
				if (toggle.checked && points > 0 && lastEnteredPoints > 0) {
					const pointsDeductionAmount = lastEnteredPoints * pointMultiplier;
					let finalPaymentAmount = orderData.amount - pointsDeductionAmount;

					// Ensure minimum payment amount is 1
					if (finalPaymentAmount <= 0) {
						finalPaymentAmount = 1;
					}

					payloadData.pointRedeemption = {
						points: points, // Total available points
						usedPoints: lastEnteredPoints, // Points user entered/used
						multiplier: pointMultiplier, // Point to currency multiplier
						IsRedeem: false, // Points are being redeemed
						IsCancel: false, // Not a cancellation
						actualAmount: orderData.amount, // Original order amount
						amount: finalPaymentAmount * 100, // Final amount after redemption (minimum 1)
					};
				} else {
					// If toggle is OFF or no points used, set IsRedeem to false
					payloadData.pointRedeemption = {
						points: 0,
						usedPoints: 0,
						multiplier: 0,
						IsRedeem: false,
						IsCancel: false,
						actualAmount: orderData.amount,
						amount: orderData.amount,
					};
				}

				// Encrypt the entire payload as a single encrypted string
				const encryptedPayload = await cryptoUtils.encryptJSON(payloadData, { aud: CheckoutCrypto.AUD.PAYMENT_SEAMLESS, tid: String(orderData._id || '') });

				// Final payload to send to server
				const finalPayload = {
					payload: encryptedPayload,
				};

				// Hide checkout and show loader
				document.getElementById('checkout-container').classList.add('hidden');
				document.getElementById('loader-container').classList.remove('hidden');

				// Send encrypted data to your server
				// adobe

				const adobeCustomerInfo = {
					firstName: cardHolderInput.value.trim().split(' ')[0] || '',
					lastName: cardHolderInput.value.trim().split(' ')[1] || '',
					email: orderData.email || '', // Use actual email if available
					phone: orderData.phone || '', // Use actual phone if available
					referenceID: orderData.merchant_order_token || '',
					price: orderData.amount || '',
					adobe_pay_type: 'card',
					session_expire: false, // Set as needed
				};
				// Encrypt customer info for Adobe (use same key as backend expects)
				const adobeEncryptedData = await cryptoUtils.encryptJSON(adobeCustomerInfo, { aud: CheckoutCrypto.AUD.ADOBE_PAY_NOW, tid: String(adobeCustomerInfo.referenceID || '') });
				// Send to Adobe analytics endpoint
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

				// Example API call (replace with your actual endpoint)
				const response = await fetch(`/api/payment/seamless/${orderData._id}`, {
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
					} else {
						alert(responseData.data.message || 'Payment processing failed.');

						// Show checkout form again on error
						document.getElementById('checkout-container').classList.remove('hidden');
						document.getElementById('loader-container').classList.add('hidden');
					}
				} else {
					throw new Error(`HTTP error! status: ${response.status}`);
				}
			} catch (error) {
				console.error('Encryption error:', error);
				alert('Error processing payment. Please try again.');

				// Show checkout form again on error
				document.getElementById('checkout-container').classList.remove('hidden');
				document.getElementById('loader-container').classList.add('hidden');
			}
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

document.addEventListener('DOMContentLoaded', () => { });
