// Emirates NBD Checkout Page JavaScript

// =============================================================================
// DOM Utility — used by GA4 module calls
// =============================================================================

/**
 * Returns the currently active payment method tab value.
 * Used to determine the current payment method for UI state.
 */
function getCurrentPaymentMethod() {
	const activeTab = document.querySelector('.tab-button.active');
	const knownMethods = ['points-only', 'card-only', 'card-points', 'easy-payment'];
	const rawTab = activeTab ? activeTab.getAttribute('data-tab') : '';
	return knownMethods.includes(rawTab) ? rawTab : rawTab ? 'unknown' : '';
}

// Configuration
const CONFIG = {
	bgRequired: false, // Set to true to apply gradient background on selected accordion (non-EMI options)
	sessionTimeoutSeconds: 300, // Session timeout in seconds (default: 300 for 5 minutes, 15 for testing)

	// Smart rounding for full redemption
	// Allows users to redeem slightly more points if it enables full redemption (0 cash)
	allowSmartRounding: true, // Set to false to rollback to strict flooring
	smartRoundingThreshold: 0.05, // Maximum overage (in currency) allowed for full redemption

	// Temporary round-up logic (overrides smart rounding when enabled)
	// When true: Always rounds UP exact points (e.g., 13.333 → 13.34) if within threshold
	// When false: Uses smart rounding logic (tests both floor and ceil, picks best)
	useRoundUpLogic: true, // Set to true for temporary round-up behavior
};

// cards-icons path: /images/png/cards-icons/
// Card brand icon mapping - stores image paths for each card type
const cardBrandIconPaths = {
	visa: '/images/png/cards-icons/Visa.png',
	mastercard: '/images/png/cards-icons/mastercard_PNG7.png',
	amex: '/images/png/cards-icons/AmericanExpress.png',
	diners: '/images/png/cards-icons/diners_club_card.png',
	jcb: '/images/png/cards-icons/jcb_card.png',
	unionpay: '/images/png/cards-icons/unionpay_card.png',
};

// Helper function to format currency display with AED logo for AED currency
function formatCurrencyDisplay(currency, amount) {
	const formattedAmount = parseFloat(amount).toLocaleString('en-US', {
		minimumFractionDigits: 2,
		maximumFractionDigits: 2,
	});
	if (currency === 'AED') {
		return `<span class="aed"></span>${formattedAmount}`;
	}
	return `${currency} ${formattedAmount}`;
}

// Helper function to format points with up to 2 decimal places
// Removes trailing zeros for clean display (33.33 stays 33.33, but 33.00 becomes 33)
function formatPoints(points) {
	const num = parseFloat(points);
	if (isNaN(num)) return '0';
	// Format with up to 2 decimal places, removing trailing zeros
	return num.toLocaleString(undefined, {
		minimumFractionDigits: 0,
		maximumFractionDigits: 2,
	});
}

// Handles payment method selection, toggle functionality, and points slider

// Crypto utilities for client-side encryption

// loader functions
const toggleLoader = (showLoader) => {
	const checkoutContainer = document.getElementById('checkout-container');
	const loaderContainer = document.getElementById('loader-container');
	const body = document.body;

	if (showLoader) {
		checkoutContainer.classList.add('hidden');
		loaderContainer.classList.remove('hidden');
		body.classList.add('body');
	} else {
		checkoutContainer.classList.remove('hidden');
		loaderContainer.classList.add('hidden');
		body.classList.remove('body');
	}
};

// Session Timer Variables
let sessionTimerInterval = null;
let sessionStartTime = null; // Timestamp when session started
let SESSION_STORAGE_KEY = 'payment_session_start_time'; // Will be made transaction-specific
const SESSION_DURATION_MS = CONFIG.sessionTimeoutSeconds * 1000; // Convert to milliseconds

// Function to call cancel API
async function callCancelAPI(customMessage = null) {
	try {
		const { order, merchant } = getPaymentData();

		if (!order || !merchant) {
			console.error('Order or merchant data not found');
			return { success: false };
		}

		// Prepare the cancellation request payload
		const cancelPayload = {
			transaction_id: order.trans_id,
			merchant_order_token: order.merchant_order_token,
		};

		// Add custom message if provided
		if (customMessage) {
			cancelPayload.message = customMessage;
		}

		// Call the cancel API
		const response = await fetch(`/api/payment/cancel/byuser/${order.trans_id || ''}`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				mid: merchant.mid,
				password: merchant.password,
			},
			body: JSON.stringify(cancelPayload),
		});

		const result = await response.json();

		if (response.ok && result.status) {
			return {
				success: true,
				cancelUrl: order.cancel_url || order.pg_cancel_url,
			};
		} else {
			return {
				success: false,
				message: result.message || 'Failed to cancel transaction',
			};
		}
	} catch (error) {
		console.error('Error cancelling transaction:', error);
		return {
			success: false,
			message: 'An error occurred while cancelling the transaction',
		};
	}
}

// Initialize Session Timer - Time-based approach with persistence
function initializeSessionTimer() {
	const timerDisplay = document.getElementById('timer-display');
	const timerContainer = document.getElementById('session-timer');

	if (!timerDisplay || !timerContainer) {
		console.warn('Session timer elements not found');
		return;
	}

	// Get transaction-specific data for unique session key
	const { order } = getPaymentData();
	const transactionId = order?.trans_id || order?.merchant_order_token || Date.now();

	// Make session storage key transaction-specific to prevent cross-transaction interference
	SESSION_STORAGE_KEY = `payment_session_start_time_${transactionId}`;

	// Clear any old/expired payment session data from previous transactions
	const allKeys = Object.keys(sessionStorage);
	allKeys.forEach((key) => {
		if (key.startsWith('payment_session_start_time_') && key !== SESSION_STORAGE_KEY) {
			sessionStorage.removeItem(key);
		}
	});

	// ALWAYS start fresh session for each transaction - prevents cross-transaction timer issues
	sessionStartTime = Date.now();
	sessionStorage.setItem(SESSION_STORAGE_KEY, String(sessionStartTime));

	console.log(
		'Session timer initialized for transaction:',
		transactionId,
		'at:',
		new Date(sessionStartTime).toISOString()
	);

	function formatTime(seconds) {
		const minutes = Math.floor(seconds / 60);
		const secs = seconds % 60;
		return `${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
	}

	function calculateRemainingTime() {
		const elapsedMs = Date.now() - sessionStartTime;
		const remainingMs = SESSION_DURATION_MS - elapsedMs;
		return Math.max(0, Math.floor(remainingMs / 1000)); // Return remaining seconds
	}

	function updateTimerDisplay() {
		const remainingSeconds = calculateRemainingTime();
		timerDisplay.textContent = formatTime(remainingSeconds);

		// Change styling based on remaining time
		timerContainer.classList.remove('warning', 'danger');
		if (remainingSeconds <= 60) {
			timerContainer.classList.add('danger');
		} else if (remainingSeconds <= 120) {
			timerContainer.classList.add('warning');
		}

		return remainingSeconds;
	}

	// Check if session already expired before starting
	const initialRemaining = updateTimerDisplay();
	if (initialRemaining <= 0) {
		console.warn('Session already expired on page load, clearing and starting fresh');
		// If somehow session appears expired on fresh load, restart it
		sessionStartTime = Date.now();
		sessionStorage.setItem(SESSION_STORAGE_KEY, String(sessionStartTime));
		updateTimerDisplay(); // Refresh display with new start time
	}

	// Start countdown - recalculate from timestamp each time
	sessionTimerInterval = setInterval(async () => {
		const remainingSeconds = updateTimerDisplay();

		// When timer reaches 0, call cancel API
		if (remainingSeconds <= 0) {
			clearInterval(sessionTimerInterval);
			sessionTimerInterval = null;
			handleSessionExpiry();
		}
	}, 1000); // Update every second

	// Listen for page visibility changes (tab switching, minimize)
	const handleVisibilityChange = () => {
		if (!document.hidden) {
			// Add safety check: only proceed if we have a valid session
			if (!sessionStartTime || !SESSION_STORAGE_KEY) {
				console.warn('Session timer not properly initialized');
				return;
			}

			const remainingSeconds = updateTimerDisplay();
			if (remainingSeconds <= 0) {
				clearInterval(sessionTimerInterval);
				sessionTimerInterval = null;
				handleSessionExpiry();
			}
		}
	};
	document.addEventListener('visibilitychange', handleVisibilityChange);

	// Listen for page show (back/forward navigation)
	const handlePageShow = (event) => {
		if (event.persisted) {
			// Add safety check: only proceed if we have a valid session
			if (!sessionStartTime || !SESSION_STORAGE_KEY) {
				console.warn('Session timer not properly initialized on page show');
				return;
			}

			const remainingSeconds = updateTimerDisplay();
			if (remainingSeconds <= 0) {
				clearInterval(sessionTimerInterval);
				sessionTimerInterval = null;
				handleSessionExpiry();
			}
		}
	};
	window.addEventListener('pageshow', handlePageShow);

	// Handle session expiry
	async function handleSessionExpiry() {
		console.log('Session expired for key:', SESSION_STORAGE_KEY);

		// GA4: Custom event — payment_session_expired
		GA4.trackPaymentSessionExpired();

		// Clear session storage for this transaction
		if (SESSION_STORAGE_KEY) {
			sessionStorage.removeItem(SESSION_STORAGE_KEY);
		}

		// Call cancel API with session timeout message
		const result = await callCancelAPI('session timeout');

		if (result.success && result.cancelUrl) {
			// Redirect to cancel URL
			window.location.href = result.cancelUrl;
		} else {
			// If API fails or no cancel URL, show alert and stay on page
			alert('Your session has expired. Please try again.');
			// Optionally reload the page or redirect to a default page
			const { order } = getPaymentData();
			if (order?.pg_cancel_url) {
				window.location.href = order.pg_cancel_url;
			}
		}
	}
}

// Helper function to cleanup session timer and storage
function cleanupSessionTimer() {
	// Clear the interval
	if (sessionTimerInterval) {
		clearInterval(sessionTimerInterval);
		sessionTimerInterval = null;
	}

	// Clear session storage for current transaction
	if (SESSION_STORAGE_KEY) {
		sessionStorage.removeItem(SESSION_STORAGE_KEY);
		console.log('Cleaned up session timer for:', SESSION_STORAGE_KEY);
	}

	// Reset variables
	sessionStartTime = null;
}

// Helper function to force clear all payment session data (for debugging)
function clearAllPaymentSessions() {
	const allKeys = Object.keys(sessionStorage);
	let clearedCount = 0;

	allKeys.forEach((key) => {
		if (key.startsWith('payment_session_start_time_')) {
			sessionStorage.removeItem(key);
			clearedCount++;
		}
	});

	console.log(`Cleared ${clearedCount} payment session(s) from storage`);
	return clearedCount;
}

// Expose helper functions globally for debugging
window.cleanupSessionTimer = cleanupSessionTimer;
window.clearAllPaymentSessions = clearAllPaymentSessions;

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
			balancePayload: {},
		};
	}
};

/**
 * The order's trans_id and merchant_order_token, for the server's transaction IP audit of the
 * ENBD APIs. Optional: a field is included only when the order has a non-empty value, and the
 * APIs behave the same either way. Values are sent as-is so they still match the order.
 * Balance-inquiry sends them inside the encrypted payload (what the controller reads) and next to
 * it in the clear (what the audit reads when a request is rejected before decryption, e.g. by the
 * IP whitelist); both are already visible to the page and in the request URL.
 */
const getOrderAuditIdentifiers = (order) => {
	const identifiers = {};
	for (const key of ['trans_id', 'merchant_order_token']) {
		const value = order?.[key];
		if ((typeof value === 'string' && value.trim() !== '') || typeof value === 'number') {
			identifiers[key] = value;
		}
	}
	return identifiers;
};

// Card type detection with BIN-style patterns
const detectCardType = (number) => {
	const patterns = {
		visa: /^4\d{0,18}$/,
		mastercard: /^(5[1-5]\d{0,14}|2(22[1-9]|2[3-9]\d|[3-6]\d{2}|7[0-1]\d|720)\d{0,12})$/,
		amex: /^3[47]\d{0,13}$/,
		diners: /^(30[0-5]\d{0,11}|3[68]\d{0,12})$/,
		jcb: /^(35\d{0,17}|2131\d{0,11}|1800\d{0,11})$/,
		unionpay: /^62\d{0,17}$/,
	};

	const cleaned = (number || '').replace(/\s/g, '');
	return Object.entries(patterns).find(([, regex]) => regex.test(cleaned))?.[0] || 'card';
};

const formatCardLabel = (number) => {
	const cleaned = (number || '').replace(/\s/g, '');
	const lastFour = cleaned.slice(-4) || '****';
	const type = detectCardType(cleaned);
	const labels = {
		visa: 'VISA',
		mastercard: 'MASTERCARD',
		amex: 'AMEX',
		diners: 'DINERS',
		jcb: 'JCB',
		unionpay: 'UNIONPAY',
	};
	const prefix = labels[type] || 'CARD';
	return `${prefix} ***${lastFour}`;
};

// Tab Switching Functionality
function initializeTabSwitching() {
	const tabButtons = document.querySelectorAll('.tab-button');
	const tabContents = document.querySelectorAll('.tab-content');
	const tabPlaceholder = document.getElementById('tab-placeholder');

	tabButtons.forEach((button) => {
		button.addEventListener('click', function (e) {
			e.preventDefault();
			e.stopPropagation();

			const tabName = this.getAttribute('data-tab');
			const isDisabled = this.getAttribute('data-disabled') === 'true';

			// GA4: track which payment method the user selected
			const knownTabs = ['points-only', 'card-only', 'card-points', 'easy-payment'];
			GA4.trackPaymentMethodSelected({
				payment_method: knownTabs.includes(tabName) ? tabName : 'unknown',
			});

			// Remove active class from all tabs
			tabButtons.forEach((btn) => btn.classList.remove('active'));
			tabContents.forEach((content) => content.classList.remove('active'));

			// Hide placeholder
			if (tabPlaceholder) {
				tabPlaceholder.classList.remove('active');
			}

			// Add active class to clicked tab
			this.classList.add('active');

			// Show corresponding content
			const targetContent = document.getElementById(`tabContent-${tabName}`);
			if (targetContent) {
				targetContent.classList.add('active');

				// Reset payment info title when switching to card-points tab
				if (tabName === 'card-points') {
					const paymentInfoTitle = document.getElementById('payment-info-title');
					if (paymentInfoTitle)
						paymentInfoTitle.textContent =
							'You are transferring your Emirates NBD Plus Points to the selected partner loyalty program.';
					if (paymentInfoTitle)
						paymentInfoTitle.textContent =
							'You are transferring your Emirates NBD Plus Points to the selected partner loyalty program.';
				}

				// Only trigger radio button if tab is NOT disabled
				if (!isDisabled) {
					// Trigger the corresponding radio button
					const radioButton = targetContent.querySelector('input[type="radio"]');
					if (radioButton && !radioButton.checked) {
						radioButton.checked = true;

						// Dispatch change event to trigger existing payment logic
						const event = new Event('change', { bubbles: true });
						radioButton.dispatchEvent(event);
					}
				}
				// If tab is disabled, just show the placeholder content (already visible)
			}
		});
	});
}

document.addEventListener('DOMContentLoaded', function () {
	GA4.trackPaymentPageView();

	// GA4 context is now initialized via GA4.init() in the EJS template (seamless_enbd.ejs).
	// No initGA4Context() call needed here.

	// Get and log all payment data on page load
	const { acquirer, order, merchant, balancePayload } = getPaymentData();

	// GA4: checkout_opened is now fired on pay button click, not on page load.

	// Initialize session timer
	initializeSessionTimer();

	// Add cleanup on page unload (though this isn't guaranteed to run)
	window.addEventListener('beforeunload', function () {
		// Only cleanup if timer is still active (not expired)
		if (sessionTimerInterval) {
			cleanupSessionTimer();
		}
	});

	// Initialize tab switching functionality
	initializeTabSwitching();

	initializePointsInputValidation();

	// Check if we should skip payment method selection (must be BEFORE initializeRadioButtons)
	const isPointToPoint = checkAndSkipPaymentMethodSelection();

	// Hide payment options if amount is below minimum eligible (this also updates the count)
	hidePaymentOptionsIfBelowMinimum();

	// Hide Check Plus Points button if is_point_conversion is false
	if (order?.additional_info?.is_point_conversion === false) {
		const checkPointsBtn = document.getElementById('check-points-btn');
		const infoMessage = document.querySelector('.info-message');
		if (checkPointsBtn) checkPointsBtn.style.display = 'none';
		// if (infoMessage) infoMessage.style.display = 'none';
	}

	// Only initialize radio buttons if NOT point-to-point
	if (!isPointToPoint) {
		initializeRadioButtons();
	}

	initializeToggleSwitch();
	initializeSlider();
	// Only initialize old payment method toggle if NOT using tabs
	const tabsContainer = document.querySelector('.segmented-tabs-container');
	if (!tabsContainer) {
		initializePaymentMethodToggle();
	}
	initializeContinueButtons();
	initializeCheckPointsButton();
	initializeEditIcon();
	initializePaymentButton();
	initializeBackButton();
	validateEMIEligibility();
	initializeCvvToggle();
});

// Function to check order conditions and skip payment method selection if needed
function checkAndSkipPaymentMethodSelection() {
	const { order } = getPaymentData();

	// Check if order exists and has additional_info
	if (!order || !order.additional_info) {
		return false;
	}

	const additionalInfo = order.additional_info;

	// Check if is_point_conversion is true
	const isPointConversion = additionalInfo.is_point_conversion === true;

	if (!isPointConversion) {
		return false;
	}

	// Check if point_conversion_details exists
	if (!additionalInfo.point_conversion_details) {
		return false;
	}

	const conversionDetails = additionalInfo.point_conversion_details;

	// Check source type
	const sourceType = conversionDetails.source?.type;

	// Check destination type
	const destinationType = conversionDetails.destination?.type;

	// Check if both source and destination are points type
	// destination.type can be 'points' or 'points/cash', so we check if it includes 'points'
	const isSourcePoints = sourceType === 'points';
	const isDestinationPoints = destinationType && destinationType.includes('points');

	// Hide Check Plus Points button if order amount is less than minimum eligible amount
	// Skip this check for Point-to-Point flow
	const checkPointsBtn = document.getElementById('check-points-btn');
	const infoMessage = document.querySelector('.info-message');
	if (checkPointsBtn && !(isSourcePoints && isDestinationPoints)) {
		const orderAmount = parseFloat(order.amount) || 0;
		const minimumEligible = parseFloat(additionalInfo.module?.minimum_amount_eligible) || 0;

		if (minimumEligible > 0 && orderAmount < minimumEligible) {
			checkPointsBtn.style.display = 'none';
			if (infoMessage) infoMessage.style.display = 'none';
		} else {
			checkPointsBtn.style.display = 'block';
			if (infoMessage) infoMessage.style.display = 'flex';
		}
	}

	// If all conditions are met, skip to payment form
	if (isPointConversion && isSourcePoints && isDestinationPoints) {
		const pointsWorthDisplay = document.getElementById('points-worth-display');
		if (pointsWorthDisplay) {
			pointsWorthDisplay.style.display = 'none';
		}

		// Hide the entire payment method selection (all accordions)
		const paymentMethodSection = document.querySelector('.payment-method-section');
		if (paymentMethodSection) {
			paymentMethodSection.style.display = 'none';
		}

		// Show payment form directly (outside accordion)
		const paymentForm = document.querySelector('.payment-form');
		if (paymentForm) {
			paymentForm.style.display = 'flex';
		}

		// Hide pay button container initially - will be shown after balance fetch
		const payButtonContainer = document.querySelector('.pay-button-container');
		if (payButtonContainer) {
			payButtonContainer.style.display = 'none';
		}

		// Hide card info, toggle, and points payment initially
		const cardInfo = document.querySelector('.card-info');
		const plusPointsToggle = document.querySelector('.plus-points-toggle');
		const pointsPayment = document.querySelector('.points-payment');

		if (cardInfo) cardInfo.style.display = 'none';
		if (plusPointsToggle) plusPointsToggle.style.display = 'none';
		if (pointsPayment) pointsPayment.style.display = 'none';

		// Don't show back button since we skipped the selection
		const backToPaymentMethodsButton = document.querySelector('.back-to-payment-methods');
		if (backToPaymentMethodsButton) {
			backToPaymentMethodsButton.style.display = 'none';
		}

		return true;
	} else {
		return false;
	}
}

// Function to update the "options available" count dynamically
function updateOptionsAvailableCount() {
	const tabButtons = document.querySelectorAll('.tab-button');
	const subtitle = document.getElementById('options-available-subtitle');

	if (!subtitle) return;

	// Count visible tabs
	const visibleCount = Array.from(tabButtons).filter((tab) => {
		const computedStyle = window.getComputedStyle(tab);
		return computedStyle.display !== 'none';
	}).length;

	// Update subtitle text
	const optionText = visibleCount === 1 ? 'option' : 'options';
	subtitle.textContent = `${visibleCount} ${optionText} available`;
}

// Function to hide payment options if amount is below minimum eligible
function hidePaymentOptionsIfBelowMinimum() {
	const { order } = getPaymentData();

	// Check if order exists and has additional_info
	if (!order || !order.additional_info) {
		updateOptionsAvailableCount();
		return;
	}

	const additionalInfo = order.additional_info;

	// Only apply this check if point conversion is enabled
	if (additionalInfo.is_point_conversion !== true) {
		updateOptionsAvailableCount();
		return;
	}

	// Get order amount and minimum eligible amount
	const orderAmount = parseFloat(order.amount) || 0;
	const minimumEligible = parseFloat(additionalInfo.module?.minimum_amount_eligible) || 0;

	// If minimum is set and order amount is below it, show placeholder messages in point-related tabs
	if (minimumEligible > 0 && orderAmount < minimumEligible) {
		const currency = order.currency || 'AED';
		const placeholderMessage = `Points redemption is available only for transactions of ${currency} ${minimumEligible} and above. Your current transaction amount is ${currency} ${orderAmount}.`;

		// Points Only tab - mark as disabled, hide form content and show placeholder
		const pointsOnlyTab = document.querySelector('[data-tab="points-only"]');
		const pointsOnlyContent = document.querySelector('#tabContent-points-only .tab-content-header');
		const pointsOnlyForm = document.querySelector('#tabContent-points-only .inline-payment-form');
		const pointsOnlyPlaceholder = document.getElementById('points-only-placeholder');
		const pointsOnlyPlaceholderText = document.getElementById('points-only-placeholder-text');

		if (pointsOnlyTab) {
			pointsOnlyTab.setAttribute('data-disabled', 'true');
		}
		if (pointsOnlyContent) {
			pointsOnlyContent.style.display = 'none';
		}
		if (pointsOnlyForm) {
			pointsOnlyForm.style.display = 'none';
		}
		if (pointsOnlyPlaceholder && pointsOnlyPlaceholderText) {
			pointsOnlyPlaceholder.style.display = 'block';
			pointsOnlyPlaceholderText.textContent = placeholderMessage;
		}

		// Card + Points tab - mark as disabled, hide form content and show placeholder
		const cardPointsTab = document.querySelector('[data-tab="card-points"]');
		const cardPointsContent = document.querySelector('#tabContent-card-points .tab-content-header');
		const cardPointsForm = document.querySelector('#tabContent-card-points .inline-payment-form');
		const cardPointsPlaceholder = document.getElementById('card-points-placeholder');
		const cardPointsPlaceholderText = document.getElementById('card-points-placeholder-text');

		if (cardPointsTab) {
			cardPointsTab.setAttribute('data-disabled', 'true');
		}
		if (cardPointsContent) {
			cardPointsContent.style.display = 'none';
		}
		if (cardPointsForm) {
			cardPointsForm.style.display = 'none';
		}
		if (cardPointsPlaceholder && cardPointsPlaceholderText) {
			cardPointsPlaceholder.style.display = 'block';
			cardPointsPlaceholderText.textContent = placeholderMessage;
		}
	}

	// Update the dynamic count after hiding tabs
	updateOptionsAvailableCount();
}

// Acquirer validation functions
function checkAcquirerSupport(acquirerArray, requiredType) {
	if (!Array.isArray(acquirerArray)) {
		return false;
	}
	return acquirerArray.some((acq) => acq.type === requiredType && acq.status === true);
}

function validatePaymentOption(optionNumber, acquirerArray) {
	const errorElementId = `payment-option-${optionNumber}-error`;
	const errorElement = document.getElementById(errorElementId);
	const section = document.getElementById(`paymentSection${optionNumber}`);
	const continueButton = section ? section.querySelector('.continue-button') : null;

	if (!errorElement || !continueButton) {
		return true; // If elements not found, don't block
	}

	let requiredType = '';
	if (optionNumber === 1) {
		requiredType = 'ngenius.seamless';
	} else if (optionNumber === 2) {
		requiredType = 'urbanledger.nonseamless';
	}

	const isSupported = checkAcquirerSupport(acquirerArray, requiredType);

	if (!isSupported) {
		errorElement.textContent = 'Payment Method not Supported';
		errorElement.style.display = 'block';
		continueButton.disabled = true;
		continueButton.style.opacity = '0.5';
		continueButton.style.cursor = 'not-allowed';
		return false;
	} else {
		errorElement.style.display = 'none';
		continueButton.disabled = false;
		continueButton.style.opacity = '1';
		continueButton.style.cursor = 'pointer';
		return true;
	}
}

// Function to update sub-header text based on selected payment option
function updateSubHeaderText(paymentOptionValue, optionTitle) {
	const headerText = document.getElementById('dynamic-header-text');
	if (!headerText) {
		return;
	}

	// Map payment option values to header text
	const headerTextMap = {
		'points-only': 'PAY WITH PLUS POINTS',
		'card-only': 'PAY WITH CARD',
		'card-points': 'PAY WITH PLUS POINTS AND CARD',
		'easy-payment': 'PAY VIA EASY PAYMENT PLAN',
	};

	// Use the mapped text or fall back to uppercase version of option title
	const newHeaderText = headerTextMap[paymentOptionValue] || optionTitle.toUpperCase();
	headerText.textContent = newHeaderText;
}

// Validate EMI eligibility based on amount
function validateEMIEligibility() {
	const { order } = getPaymentData();
	const emiContinueBtn = document.getElementById('emi-continue-btn');
	const emiOption = document.getElementById('paymentOption2');

	if (!emiContinueBtn) {
		console.error('EMI continue button not found!');
		return;
	}

	if (!order) {
		console.error('Order data not found!');
		return;
	}

	const MIN_EMI_AMOUNT = 1000;
	const orderAmount = parseFloat(order.amount) || 0;

	// Enable/disable continue button based on amount
	if (orderAmount < MIN_EMI_AMOUNT) {
		emiContinueBtn.disabled = true;
		emiContinueBtn.setAttribute('disabled', 'disabled');
		emiContinueBtn.style.setProperty('opacity', '0.5', 'important');
		emiContinueBtn.style.setProperty('cursor', 'not-allowed', 'important');
		emiContinueBtn.style.setProperty('background', 'linear-gradient(90deg, #a0a0a0 0%, #808080 100%)', 'important');
		emiContinueBtn.style.setProperty('pointer-events', 'none', 'important');
	} else {
		emiContinueBtn.disabled = false;
		emiContinueBtn.removeAttribute('disabled');
		emiContinueBtn.style.removeProperty('opacity');
		emiContinueBtn.style.removeProperty('cursor');
		emiContinueBtn.style.removeProperty('background');
		emiContinueBtn.style.removeProperty('pointer-events');
	}
}

// Helper function to clear card form fields
function clearCardFormFields() {
	const cardNumberInput = document.getElementById('card-number');
	const cardExpiryMonth = document.getElementById('card-expiry-month');
	const cardExpiryYear = document.getElementById('card-expiry-year');
	const cardCvv = document.getElementById('card-cvv');
	const cardHolder = document.getElementById('card-holder');

	// Clear input values
	if (cardNumberInput) cardNumberInput.value = '';
	if (cardExpiryMonth) cardExpiryMonth.value = '';
	if (cardExpiryYear) cardExpiryYear.value = '';
	if (cardCvv) cardCvv.value = '';
	if (cardHolder) cardHolder.value = '';

	// Clear error messages
	const cardNumberError = document.getElementById('card-number-error');
	const cardExpiryError = document.getElementById('card-expiry-error');
	const cardCvvError = document.getElementById('card-cvv-error');
	const cardHolderError = document.getElementById('card-holder-error');

	if (cardNumberError) {
		cardNumberError.textContent = '';
		cardNumberError.style.display = 'none';
		delete cardNumberError.dataset.binError;
	}
	resetBinValidationState();
	if (cardExpiryError) {
		cardExpiryError.textContent = '';
		cardExpiryError.style.display = 'none';
	}
	if (cardCvvError) {
		cardCvvError.textContent = '';
		cardCvvError.style.display = 'none';
	}
	if (cardHolderError) {
		cardHolderError.textContent = '';
		cardHolderError.style.display = 'none';
	}

	// Clear stored card details
	storedCardDetails = {
		cardNumber: '',
		expiryMonth: '',
		expiryYear: '',
		cvv: '',
		cardHolder: '',
	};

	// Reset balance API state
	balanceApiFetched = false;
	usedPoints = 0;
	isPointsToggleActive = false;

	// Clear card brand icon
	const cardBrandIcon = document.getElementById('card-brand-icon');
	if (cardBrandIcon) {
		cardBrandIcon.style.display = 'none';
		cardBrandIcon.className = 'card-brand-icon';
		cardBrandIcon.innerHTML = '';
	}

	// Reset pay button text to original amount
	const finalPayButton = document.getElementById('final-pay-button');
	const { order } = getPaymentData();
	if (finalPayButton && order) {
		const currency = order.currency || 'AED';
		const amount = order.amount || 0;
		finalPayButton.innerHTML = `Pay with ${formatCurrencyDisplay(currency, amount)}`;
	}
}

// Radio button functionality for payment method selection
function initializeRadioButtons() {
	const radioButtons = document.querySelectorAll('input[name="paymentMethod"]');
	const paymentOptions = document.querySelectorAll('.payment-option');

	// Get acquirer data
	const { acquirer } = getPaymentData();
	const acquirerArray = Array.isArray(acquirer) ? acquirer : [];

	radioButtons.forEach((radio) => {
		radio.addEventListener('change', function () {
			// Get main payment form elements (to be moved) - query each time to find current location
			const mainPaymentForm = document.querySelector('.payment-form');
			const payButtonContainer = document.querySelector('.pay-button-container');
			const cardInfo = document.querySelector('.card-info');
			const plusPointsToggle = document.querySelector('.plus-points-toggle');
			const pointsPayment = document.querySelector('.points-payment');

			// Clear card form fields when switching payment options
			clearCardFormFields();

			// Remove selected class from all options
			paymentOptions.forEach((option) => {
				option.classList.remove('selected');
			});

			// Add selected class to parent option (only if it exists - for backward compatibility)
			const parentOption = this.closest('.payment-option');
			if (parentOption) {
				parentOption.classList.add('selected');
			}

			// Hide all inline forms first
			const allSections = document.querySelectorAll('.paymentinfo-section');
			allSections.forEach((section) => {
				const inlineForm = section.querySelector('.inline-payment-form');
				if (inlineForm) {
					inlineForm.style.display = 'none';
				}
				// Hide ALL continue buttons (including EMI)
				const continueBtn = section.querySelector('.continue-button');
				if (continueBtn) {
					continueBtn.style.display = 'none';
				}
				// Hide all descriptions
				const descriptions = section.querySelectorAll('.option-description, .option-details');
				descriptions.forEach((desc) => {
					desc.style.display = 'none';
				});
				// Remove accordion-selected class from all sections (if bgRequired is enabled)
				if (CONFIG.bgRequired) {
					section.classList.remove('accordion-selected');
				}
			});

			// Update header dynamically based on selected option
			let optionTitle = '';
			const optionContainer = this.closest('.payment-option');
			if (optionContainer) {
				const titleElement = optionContainer.querySelector('.option-title');
				const tabContent = this.closest('.tab-content');
				if (tabContent) {
					const headerTitle = tabContent.querySelector('.tab-content-header h4');
					optionTitle = headerTitle ? headerTitle.textContent : '';
				}
			}
			updateSubHeaderText(this.value, optionTitle);

			// Show continue button only for EMI (paymentOption2)
			const selectedSection = this.closest('.paymentinfo-section');
			if (selectedSection) {
				// For EMI, show continue button and hide form (no gradient background)
				if (this.id === 'paymentOption2') {
					const selectedContinueBtn = selectedSection.querySelector('.continue-button');
					if (selectedContinueBtn) {
						selectedContinueBtn.style.display = 'block';
						// Re-validate EMI eligibility when option is selected
						validateEMIEligibility();
					}
					// Hide payment form for EMI
					if (mainPaymentForm) mainPaymentForm.style.display = 'none';
					if (payButtonContainer) payButtonContainer.style.display = 'none';
					if (cardInfo) cardInfo.style.display = 'none';
					if (plusPointsToggle) plusPointsToggle.style.display = 'none';
					if (pointsPayment) pointsPayment.style.display = 'none';
				} else {
					// For other options, add gradient background (if enabled) and show form

					if (CONFIG.bgRequired) {
						selectedSection.classList.add('accordion-selected');
					}
					// For other options, move the payment form into the inline container
					const inlineForm = selectedSection.querySelector('.inline-payment-form');

					if (inlineForm) {
						inlineForm.style.display = 'block';

						// Move the actual form elements into inline container
						if (mainPaymentForm) {
							inlineForm.appendChild(mainPaymentForm);
							mainPaymentForm.style.display = 'flex';
						}

						// Move card info section (shown after fetching points)
						if (cardInfo) {
							inlineForm.appendChild(cardInfo);
							cardInfo.style.display = 'none'; // Hidden initially, shown after check points
						}

						// Move plus points toggle (shown after fetching points)
						if (plusPointsToggle) {
							inlineForm.appendChild(plusPointsToggle);
							plusPointsToggle.style.display = 'none'; // Hidden initially
						}

						// Move points payment section (shown when toggle is active)
						if (pointsPayment) {
							inlineForm.appendChild(pointsPayment);
							pointsPayment.style.display = 'none'; // Hidden initially
						}

						// Move pay button container
						if (payButtonContainer) {
							inlineForm.appendChild(payButtonContainer);
							// Hide pay button for points options initially, show only after balance fetch
							// For card-only option, show immediately
							if (this.id === 'paymentOption3') {
								payButtonContainer.style.display = 'block';
							} else {
								payButtonContainer.style.display = 'none';
							}
						}

						// Show/hide check points button based on option type
						const checkPointsBtn = document.getElementById('check-points-btn');
						const infoMessage = document.querySelector('.info-message');

						if (this.id === 'paymentOption3') {
							// Card only - hide check points
							if (checkPointsBtn) checkPointsBtn.style.display = 'none';
							if (infoMessage) infoMessage.style.display = 'none';
						} else {
							// Points options - show check points if enabled
							const { order } = getPaymentData();
							const shouldShowCheckPoints = !(order?.additional_info?.is_point_conversion === false);

							if (checkPointsBtn) {
								checkPointsBtn.style.display = shouldShowCheckPoints ? 'block' : 'none';
							}
							if (infoMessage) {
								infoMessage.style.display = shouldShowCheckPoints ? 'flex' : 'none';
							}
						}
					}
				}
			}

			// Show description for selected option
			const selectedDescriptions = selectedSection.querySelectorAll('.option-description, .option-details');
			selectedDescriptions.forEach((desc) => {
				desc.style.display = 'block';
			});

			// Hide all error messages first
			const errorElement1 = document.getElementById('payment-option-1-error');
			const errorElement2 = document.getElementById('payment-option-2-error');
			if (errorElement1) {
				errorElement1.style.display = 'none';
			}
			if (errorElement2) {
				errorElement2.style.display = 'none';
			}
			// Validate only the selected payment option
			if (this.id === 'paymentOption1') {
				validatePaymentOption(1, acquirerArray);
			} else if (this.id === 'paymentOption2') {
				validatePaymentOption(2, acquirerArray);
			}
		});

		// Trigger validation on page load if radio is already checked
		if (radio.checked) {
			// Trigger change event to show inline form for checked option
			const event = new Event('change', { bubbles: true });
			radio.dispatchEvent(event);
		}
	});

	// Auto-select logic disabled - user must select tab manually
	// const checkedRadio = document.querySelector('input[name="paymentMethod"]:checked');
	// if (!checkedRadio) {
	// 	const firstVisibleRadio = Array.from(radioButtons).find((radio) => {
	// 		const section = radio.closest('.paymentinfo-section');
	// 		return section && section.style.display !== 'none';
	// 	});
	// 	if (firstVisibleRadio) {
	// 		firstVisibleRadio.checked = true;
	// 		const event = new Event('change', { bubbles: true });
	// 		firstVisibleRadio.dispatchEvent(event);
	// 	}
	// }
}

// Back button functionality
function initializeBackButton() {
	// Sub-header back button - shows confirmation modal before redirecting to cancel URL
	const subHeaderBackButton = document.querySelector('.sub-header .back-button');
	if (subHeaderBackButton) {
		subHeaderBackButton.addEventListener('click', function () {
			// Show confirmation modal
			showCancelConfirmationModal();
		});
	}

	// Function to show cancel confirmation modal
	function showCancelConfirmationModal() {
		const { order } = getPaymentData();

		// Guard against opening the modal twice
		if (document.getElementById('cancel-confirmation-modal')) {
			return;
		}

		// Remember what had focus so it can be restored on dismiss
		const previouslyFocusedElement = document.activeElement;

		// Create modal overlay
		const modalOverlay = document.createElement('div');
		modalOverlay.id = 'cancel-confirmation-modal';
		modalOverlay.setAttribute('role', 'dialog');
		modalOverlay.setAttribute('aria-modal', 'true');
		modalOverlay.setAttribute('aria-labelledby', 'cancel-modal-title');
		modalOverlay.setAttribute('aria-describedby', 'cancel-modal-description');
		modalOverlay.style.cssText = `
			position: fixed;
			top: 0;
			left: 0;
			width: 100%;
			height: 100%;
			background-color: rgba(0, 0, 0, 0.6);
			backdrop-filter: blur(3px);
			-webkit-backdrop-filter: blur(3px);
			display: flex;
			align-items: center;
			justify-content: center;
			z-index: 9999;
			animation: fadeIn 0.2s ease;
		`;

		// Create modal content
		const modalContent = document.createElement('div');
		modalContent.style.cssText = `
			background: linear-gradient(180deg, #e2eaf0 0%, #ecf1f8 15.69%, #e2eaef 32.83%);
			border-radius: 16px;
			padding: 32px 24px;
			max-width: 400px;
			width: 90%;
			box-shadow: 0 8px 32px rgba(7, 36, 71, 0.25);
			animation: slideUp 0.3s ease;
		`;

		// Button order is intentional: 'Yes' on the LHS, 'No' on the RHS.
		// 'No' is the safe/default action, so it carries the primary styling and receives initial focus.
		modalContent.innerHTML = `
			<div style="text-align: center;">
				<h3 id="cancel-modal-title" style="font-family: 'SF Pro Display', sans-serif; font-size: 20px; font-weight: 600; color: #072447; margin-bottom: 12px; letter-spacing: 0.2px;">
					Cancel Transaction
				</h3>
				<p id="cancel-modal-description" style="font-family: 'SF Pro Display', sans-serif; font-size: 15px; font-weight: 400; color: #3a4b5c; margin-bottom: 28px; line-height: 22px;">
					Are you sure you want to cancel this transaction?
				</p>
				<div style="display: flex; gap: 12px; justify-content: center;">
					<button id="cancel-yes-btn" type="button" aria-label="Yes, cancel this transaction" style="
						flex: 1;
						padding: 14px 24px;
						border: 2px solid #395ccc;
						background-color: white;
						color: #395ccc;
						border-radius: 8px;
						font-family: 'SF Pro Display', sans-serif;
						font-size: 15px;
						font-weight: 600;
						cursor: pointer;
						transition: all 0.3s ease;
						letter-spacing: 0.5px;
						height: 48px;
					">
						Yes
					</button>
					<button id="cancel-no-btn" type="button" aria-label="No, keep this transaction" style="
						flex: 1;
						padding: 14px 24px;
						border: none;
						background: linear-gradient(90deg, #395ccc 0%, #08205e 100%);
						color: white;
						border-radius: 8px;
						font-family: 'SF Pro Display', sans-serif;
						font-size: 15px;
						font-weight: 600;
						cursor: pointer;
						transition: all 0.3s ease;
						letter-spacing: 0.5px;
						height: 48px;
						box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
					">
						No
					</button>
				</div>
			</div>
		`;

		// Add animations CSS (injected once per page load)
		const style = document.createElement('style');
		style.id = 'cancel-confirmation-modal-styles';
		style.textContent = `
			@keyframes fadeIn {
				from { opacity: 0; }
				to { opacity: 1; }
			}
			@keyframes slideUp {
				from {
					opacity: 0;
					transform: translateY(20px) scale(0.95);
				}
				to {
					opacity: 1;
					transform: translateY(0) scale(1);
				}
			}
			#cancel-no-btn:hover {
				transform: translateY(-1px);
				box-shadow: 0 4px 16px rgba(57, 92, 204, 0.4);
			}
			#cancel-no-btn:active {
				transform: translateY(0);
			}
			#cancel-yes-btn:hover {
				background-color: #e2eaf0;
				transform: translateY(-1px);
				box-shadow: 0 4px 12px rgba(57, 92, 204, 0.2);
			}
			#cancel-yes-btn:active {
				transform: translateY(0);
			}
			#cancel-no-btn:focus-visible,
			#cancel-yes-btn:focus-visible {
				outline: 2px solid #395ccc;
				outline-offset: 2px;
			}
			/* 'No' opens with focus already on it, so the popup would otherwise render with a
			   ring drawn around it. Suppress the ring until the user navigates by keyboard. */
			#cancel-no-btn.no-focus-ring:focus,
			#cancel-no-btn.no-focus-ring:focus-visible {
				outline: none;
			}
		`;
		if (!document.getElementById('cancel-confirmation-modal-styles')) {
			document.head.appendChild(style);
		}

		modalOverlay.appendChild(modalContent);
		document.body.appendChild(modalOverlay);

		// Add event listeners for buttons
		const noBtn = document.getElementById('cancel-no-btn');
		const yesBtn = document.getElementById('cancel-yes-btn');

		// Dismiss the popup without initiating any cancellation
		function dismissModal() {
			document.removeEventListener('keydown', handleModalKeydown);
			if (modalOverlay.parentNode) {
				modalOverlay.parentNode.removeChild(modalOverlay);
			}
			// Restore focus to whatever opened the modal
			if (previouslyFocusedElement && typeof previouslyFocusedElement.focus === 'function') {
				previouslyFocusedElement.focus();
			}
		}

		// Escape dismisses (same as 'No'); Tab is trapped inside the popup
		function handleModalKeydown(event) {
			if (event.key === 'Escape') {
				event.preventDefault();
				// Do not dismiss while a cancellation is already in flight
				if (!yesBtn.disabled) {
					dismissModal();
				}
				return;
			}

			if (event.key !== 'Tab') {
				return;
			}

			// User is navigating by keyboard — restore the visible focus ring
			noBtn.classList.remove('no-focus-ring');

			const focusable = [yesBtn, noBtn].filter((btn) => btn && !btn.disabled);
			if (focusable.length === 0) {
				return;
			}

			const first = focusable[0];
			const last = focusable[focusable.length - 1];

			if (event.shiftKey && document.activeElement === first) {
				event.preventDefault();
				last.focus();
			} else if (!event.shiftKey && document.activeElement === last) {
				event.preventDefault();
				first.focus();
			}
		}

		document.addEventListener('keydown', handleModalKeydown);

		// Clicking the backdrop dismisses without cancelling (same as 'No')
		modalOverlay.addEventListener('click', function (event) {
			// Do not dismiss while a cancellation is already in flight
			if (event.target === modalOverlay && !yesBtn.disabled) {
				dismissModal();
			}
		});

		noBtn.addEventListener('click', function () {
			// Close modal and keep user on current screen
			dismissModal();
		});

		yesBtn.addEventListener('click', async function () {
			// Disable button to prevent multiple clicks
			const originalText = this.textContent;
			this.disabled = true;
			this.textContent = 'Processing...';
			this.style.opacity = '0.6';
			this.style.cursor = 'not-allowed';

			try {
				// Clean up session timer before cancelling
				cleanupSessionTimer();

				// GA4: user confirmed cancellation
				GA4.trackPaymentUserCancel();

				// Call the cancel API using the reusable function
				const result = await callCancelAPI('Transaction cancelled by user');

				if (result.success) {
					// Success - redirect to cancel URL
					if (result.cancelUrl) {
						window.location.href = result.cancelUrl;
					} else {
						console.warn('Cancel URL not found in order data');
						alert('Transaction cancelled successfully.');
						dismissModal();
					}
				} else {
					// API call failed - show error alert
					const errorMessage = result.message || 'Failed to cancel transaction. Please try again.';
					alert(errorMessage);

					// Re-enable button
					this.disabled = false;
					this.textContent = originalText;
					this.style.opacity = '1';
					this.style.cursor = 'pointer';
				}
			} catch (error) {
				console.error('Error cancelling transaction:', error);
				alert('An error occurred while cancelling the transaction. Please try again.');

				// Re-enable button
				this.disabled = false;
				this.textContent = originalText;
				this.style.opacity = '1';
				this.style.cursor = 'pointer';
			}
		});

		// 'No' is the default selected option — it receives initial focus when the popup opens.
		// The primary gradient styling already marks it as default, so the focus ring stays
		// hidden until the user actually navigates with the keyboard.
		noBtn.classList.add('no-focus-ring');
		noBtn.focus();
	}

	// Payment form back button - returns to payment method selection
	const backToPaymentMethodsButton = document.querySelector('.back-to-payment-methods');
	if (backToPaymentMethodsButton) {
		backToPaymentMethodsButton.addEventListener('click', function () {
			// Reset header text to initial state
			const headerText = document.getElementById('dynamic-header-text');
			if (headerText) {
				headerText.textContent = 'SELECT PAYMENT METHOD';
			}

			// Check if we should skip payment method selection
			const { order } = getPaymentData();
			const shouldSkip =
				order?.additional_info?.is_point_conversion === true &&
				order?.additional_info?.point_conversion_details?.source?.type === 'points' &&
				order?.additional_info?.point_conversion_details?.destination?.type?.includes('points');

			// If conditions are met, don't allow going back to payment method selection
			if (shouldSkip) {
				return;
			}
			// Clear all stored card details
			storedCardDetails = {
				cardNumber: '',
				expiryMonth: '',
				expiryYear: '',
				cvv: '',
				holderName: '',
			};

			// Reset all state variables
			balanceApiFetched = false;
			availablePoints = 0;
			pointBalance = 0;
			entityId = null;
			usedPoints = 0;
			isPointsToggleActive = false;
			pointsMultiplier = 0;

			// Clear all form inputs
			const cardNumberInput = document.getElementById('card-number');
			const cardExpiryMonth = document.getElementById('card-expiry-month');
			const cardExpiryYear = document.getElementById('card-expiry-year');
			const cardCvv = document.getElementById('card-cvv');
			const cardHolder = document.getElementById('card-holder');

			if (cardNumberInput) cardNumberInput.value = '';
			if (cardExpiryMonth) cardExpiryMonth.value = '';
			if (cardExpiryYear) cardExpiryYear.value = '';
			if (cardCvv) cardCvv.value = '';
			if (cardHolder) cardHolder.value = '';
			resetBinValidationState();

			// Hide card brand icon when clearing form
			updateCardBrandIcon('', false);

			// Reset points slider
			const slider = document.getElementById('pointsSlider');
			const pointsUsed = document.getElementById('points-used');
			if (slider) {
				slider.value = 0;
				slider.setAttribute('max', '0');
			}
			if (pointsUsed) pointsUsed.value = 0;

			// Reset toggle switch
			const toggleSwitch = document.querySelector('.toggle-switch');
			if (toggleSwitch) {
				toggleSwitch.classList.remove('active');
			}

			// Clear card info display
			const cardNumberDisplay = document.querySelector('.card-info .card-number');
			const pointsAvailableDisplay = document.querySelector('.card-info .points-available');
			const errorMessage = document.querySelector('.card-info .error-message');

			if (cardNumberDisplay) cardNumberDisplay.textContent = '';
			if (pointsAvailableDisplay) {
				pointsAvailableDisplay.textContent = '';
				pointsAvailableDisplay.style.display = 'block'; // Reset display
			}
			if (errorMessage) {
				errorMessage.textContent = '';
				errorMessage.style.display = 'none';
			}

			// Clear card validation error messages for all fields
			const cardNumberErrorEl = document.getElementById('card-number-error');
			const cardExpiryErrorEl = document.getElementById('card-expiry-error');
			const cardCvvErrorEl = document.getElementById('card-cvv-error');
			const cardHolderErrorEl = document.getElementById('card-holder-error');

			if (cardNumberErrorEl) {
				cardNumberErrorEl.textContent = '';
				cardNumberErrorEl.style.display = 'none';
				delete cardNumberErrorEl.dataset.binError;
			}
			if (cardExpiryErrorEl) {
				cardExpiryErrorEl.textContent = '';
				cardExpiryErrorEl.style.display = 'none';
			}
			if (cardCvvErrorEl) {
				cardCvvErrorEl.textContent = '';
				cardCvvErrorEl.style.display = 'none';
			}
			if (cardHolderErrorEl) {
				cardHolderErrorEl.textContent = '';
				cardHolderErrorEl.style.display = 'none';
			}

			// Reset pay button to show full order amount
			const finalPayButton = document.getElementById('final-pay-button');
			if (finalPayButton && order) {
				const currency = order.currency || 'AED';
				const amount = order.amount || 0;
				finalPayButton.innerHTML = `PAY WITH ${formatCurrencyDisplay(currency, amount)}`;
			}

			// Reset points worth and remaining amount displays
			const pointsWorthDisplay = document.getElementById('points-worth-display');
			const remainingAmountDisplay = document.getElementById('remaining-amount');
			if (pointsWorthDisplay) {
				pointsWorthDisplay.innerHTML = 'Worth of <span class="aed"></span>0';
			}
			if (remainingAmountDisplay && order) {
				remainingAmountDisplay.textContent = parseFloat(order.amount || 0).toLocaleString('en-US', {
					minimumFractionDigits: 2,
					maximumFractionDigits: 2,
				});
			}

			// Hide the payment form and related sections
			const paymentForm = document.querySelector('.payment-form');
			const cardInfo = document.querySelector('.card-info');
			const plusPointsToggle = document.querySelector('.plus-points-toggle');
			const pointsPayment = document.querySelector('.points-payment');
			const payButtonContainer = document.querySelector('.pay-button-container');
			const paymentMethodSection = document.querySelector('.payment-method-section');

			if (paymentForm) paymentForm.style.display = 'none';
			if (cardInfo) cardInfo.style.display = 'none';
			if (plusPointsToggle) plusPointsToggle.style.display = 'none';
			if (pointsPayment) pointsPayment.style.display = 'none';
			if (payButtonContainer) payButtonContainer.style.display = 'none';
			if (paymentMethodSection) paymentMethodSection.style.display = 'block';

			// Hide this back button
			backToPaymentMethodsButton.style.display = 'none';

			// Restore the previously selected payment option
			const optionToRestore = selectedPaymentOption || 'paymentOption1'; // Default to option 1 if nothing was stored
			const optionElement = document.getElementById(optionToRestore);

			if (optionElement) {
				optionElement.checked = true;
				// Trigger change event to properly expand the selected option
				optionElement.dispatchEvent(new Event('change', { bubbles: true }));
			}

			// Reset selectedPaymentOption
			selectedPaymentOption = null;
		});
	}
} // CVV visibility toggle functionality
function initializeCvvToggle() {
	const cvvInput = document.getElementById('card-cvv');
	const cvvToggleIcon = document.querySelector('.cvv-input-group .info-icon');

	if (!cvvInput || !cvvToggleIcon) {
		console.warn('CVV input or toggle icon not found');
		return;
	}

	// Set initial state - CVV hidden (password type)
	cvvInput.type = 'password';

	cvvToggleIcon.addEventListener('click', function () {
		const iconImg = this.querySelector('img');

		if (!iconImg) {
			console.warn('Icon image not found');
			return;
		}

		// Toggle between password and text type
		if (cvvInput.type === 'password') {
			// Show CVV
			cvvInput.type = 'text';
			iconImg.src = '/ENBD_img/eye.svg';
			iconImg.alt = 'Hide CVV';
		} else {
			// Hide CVV
			cvvInput.type = 'password';
			iconImg.src = '/ENBD_img/eye-slash.svg';
			iconImg.alt = 'Show CVV';
		}
	});

	// Add cursor pointer style to make it clear it's clickable
	cvvToggleIcon.style.cursor = 'pointer';
}

// Toggle functionality for Plus Points
function initializeToggleSwitch() {
	const toggleSwitch = document.querySelector('.toggle-switch');
	const pointsPaymentSection = document.querySelector('.points-payment');

	if (!toggleSwitch || !pointsPaymentSection) {
		return;
	}

	toggleSwitch.addEventListener('click', function () {
		this.classList.toggle('active');

		if (this.classList.contains('active')) {
			isPointsToggleActive = true;
			pointsPaymentSection.style.display = 'block';
			pointsPaymentSection.style.opacity = '1';
			pointsPaymentSection.style.transform = 'translateY(0)';

			// Set slider to 100% of point balance
			const slider = document.getElementById('pointsSlider');
			if (slider) {
				const maxPoints = parseInt(slider.getAttribute('max')) || 0;
				slider.value = maxPoints;

				// Trigger slider input event to update UI
				const event = new Event('input', { bubbles: true });
				slider.dispatchEvent(event);
			}
		} else {
			isPointsToggleActive = false;
			usedPoints = 0;

			// Reset slider and input to 0
			const slider = document.getElementById('pointsSlider');
			const pointsUsed = document.getElementById('points-used');
			if (slider) {
				slider.value = 0;
				slider.style.setProperty('--slider-progress', '0%');
			}
			if (pointsUsed) {
				pointsUsed.value = 0;
			}

			// Update Pay button to show original amount with order currency
			const finalPayButton = document.getElementById('final-pay-button');
			const { order } = getPaymentData();
			if (finalPayButton && order) {
				const currency = order.currency || 'AED';
				const amount = order.amount || 0;
				finalPayButton.innerHTML = `PAY WITH ${formatCurrencyDisplay(currency, amount)}`;
			} // Update remaining amount display
			const remainingAmount = document.getElementById('remaining-amount');
			const pointsWorthDisplay = document.getElementById('points-worth-display');
			if (remainingAmount && order) {
				remainingAmount.textContent = parseFloat(order.amount || 0).toLocaleString('en-US', {
					minimumFractionDigits: 2,
					maximumFractionDigits: 2,
				});
			}
			if (pointsWorthDisplay) {
				const currency = order?.currency || 'AED';
				pointsWorthDisplay.innerHTML = `Worth of ${currency === 'AED' ? '<span class="aed"></span>' : currency + ' '}0`;
			}

			pointsPaymentSection.style.opacity = '0';
			pointsPaymentSection.style.transform = 'translateY(-10px)';
			setTimeout(() => {
				if (!toggleSwitch.classList.contains('active')) {
					pointsPaymentSection.style.display = 'none';
				}
			}, 300);
		}
	});
}

// Slider functionality for adjusting points
function initializeSlider(forceUpdate = false) {
	const slider = document.getElementById('pointsSlider');
	const pointsUsed = document.getElementById('points-used');
	const pointsWorthDisplay = document.getElementById('points-worth-display');
	const remainingAmount = document.getElementById('remaining-amount');
	const finalPayButton = document.getElementById('final-pay-button');
	const currencyDisplay = document.getElementById('currency-display');

	// Debounce timer for input adjustment
	let inputAdjustmentTimeout = null;

	if (!slider) {
		console.warn('Slider not found');
		return;
	}

	// Get payment data for currency and conversion ratio
	const { order } = getPaymentData();
	const currency = order && order.currency ? order.currency : 'AED';
	// Get conversion ratio from order.additional_info.point_conversion_details.destination.conversion_ratio
	const conversionRatioFromOrder = order?.additional_info?.point_conversion_details?.destination?.conversion_ratio
		? parseFloat(order.additional_info.point_conversion_details.destination.conversion_ratio)
		: null;

	// Get total amount from data attribute or order data
	const totalAmount =
		parseFloat(slider.getAttribute('data-total-amount')) || (order && order.amount ? parseFloat(order.amount) : 2670);
	const conversionRate = parseFloat(slider.getAttribute('data-conversion-rate')) || conversionRatioFromOrder;

	// Remove old event listener by cloning the slider
	let sliderElement = slider;
	if (forceUpdate) {
		const newSlider = slider.cloneNode(true);
		slider.parentNode.replaceChild(newSlider, slider);
		sliderElement = document.getElementById('pointsSlider');
	} else {
		sliderElement = slider;
	}

	if (!sliderElement) {
		console.warn('Slider element missing after update');
		return;
	}

	const minPoints = parseFloat(sliderElement.min || sliderElement.getAttribute('min') || '0');
	const maxPoints = parseFloat(sliderElement.max || sliderElement.getAttribute('max') || '0');
	const stepValue = parseFloat(
		sliderElement.step || sliderElement.getAttribute('step') || sliderElement.getAttribute('data-increment-step') || '1'
	);
	if (pointsUsed) {
		pointsUsed.min = String(minPoints);
		pointsUsed.max = isNaN(maxPoints) ? '0' : String(maxPoints);
		pointsUsed.setAttribute('data-increment-step', String(stepValue));
		if (!pointsUsed.value) {
			pointsUsed.value = sliderElement.value || String(minPoints);
		}
	}

	function updatePointsUI(points) {
		// Use logical display minimum (enforced), not the slider's physical min
		const displayMin = parseFloat(sliderElement?.getAttribute('data-min-display')) || minPoints;
		// Use data-increment-step for actual stepping logic
		const sliderStep =
			parseFloat(sliderElement?.getAttribute('data-increment-step')) ||
			parseFloat(sliderElement?.getAttribute('step')) ||
			1;

		// Calculate decimal places based on BOTH step AND min (same as handleSliderInput)
		const getDecimalPlaces = (num) => {
			const numStr = num.toString();
			if (numStr.indexOf('.') === -1) return 0;
			return numStr.split('.')[1].length;
		};
		const stepDecimals = getDecimalPlaces(sliderStep);
		const minDecimals = getDecimalPlaces(displayMin);
		const maxDecimals = Math.max(stepDecimals, minDecimals);
		const decimalPlaces = Math.min(maxDecimals, 2);

		// Support decimal points - parse and round to appropriate decimal places
		const safePoints = parseFloat(
			Math.min(Math.max(parseFloat(points) || 0, displayMin), isNaN(maxPoints) ? 0 : maxPoints).toFixed(decimalPlaces)
		);
		// Calculate worth and round to 2 decimal places for currency precision
		// e.g., 14.97 * 0.83 = 12.4251 should be 12.43
		const worthAmount = Math.round(safePoints * conversionRate * 100) / 100;

		// Check if this is point-to-point flow
		const isPointToPointFlow =
			order?.additional_info?.is_point_conversion === true &&
			order?.additional_info?.point_conversion_details?.source?.type === 'points' &&
			order?.additional_info?.point_conversion_details?.destination?.type === 'points';

		let remainingToPay;
		let displayAmount;
		let isFullRedeem;

		if (isPointToPointFlow) {
			// Point-to-Point: Calculate destination points from used source points
			// conversion_ratio = 0.5 means 1 Plus Point = 0.5 Supercoins
			// But points are always integers (floor), so 1 PP = 0 SC, 2 PP = 1 SC, 3 PP = 1 SC, 4 PP = 2 SC
			const destinationPointsFromUsed = Math.floor(parseFloat(worthAmount));
			// In point-to-point, we just show the converted destination points
			// There's no "remaining to pay" - it's pure conversion
			displayAmount = destinationPointsFromUsed.toString();
			remainingToPay = destinationPointsFromUsed;
			isFullRedeem = true; // Always true for point-to-point since there's no cash involved
		} else {
			// Points-to-Cash: Show order amount minus points worth
			remainingToPay = totalAmount - parseFloat(worthAmount);
			// Ensure remaining amount is never negative (clamp to 0)
			remainingToPay = Math.max(0, remainingToPay);
			displayAmount = remainingToPay.toFixed(2);
			isFullRedeem = remainingToPay < (CONFIG.smartRoundingThreshold || 0.01); // Consider amounts less than 0.01 as full redemption
		}
		const sliderRange = Math.max((isNaN(maxPoints) ? 0 : maxPoints) - displayMin, 1);
		const progress = ((safePoints - displayMin) / sliderRange) * 100;

		// Only update usedPoints if toggle is active
		if (isPointsToggleActive) {
			usedPoints = safePoints;
		} else {
			usedPoints = 0;
		}

		if (sliderElement) {
			sliderElement.style.setProperty('--slider-progress', `${progress}%`);
			sliderElement.value = safePoints;
		}
		if (pointsUsed) {
			pointsUsed.value = safePoints;
		}

		// Determine which currency to use based on flow type
		const destinationCurrency = order?.additional_info?.point_conversion_details?.destination?.currency || currency;
		const displayCurrency = isPointToPointFlow
			? destinationCurrency
			: isPointsToggleActive && safePoints > 0
				? destinationCurrency
				: currency;

		if (pointsWorthDisplay) {
			if (isPointToPointFlow) {
				// For point-to-point, show "Converts to X Supercoins" instead of "Worth of"
				const convertedPoints = Math.floor(worthAmount);
				pointsWorthDisplay.textContent = `Converts to ${convertedPoints.toLocaleString()} ${displayCurrency}`;
			} else {
				pointsWorthDisplay.innerHTML = `Worth of ${displayCurrency === 'AED' ? '<span class="aed"></span>' : displayCurrency + ' '}${parseFloat(worthAmount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
			}
		}
		if (remainingAmount) {
			// For point-to-point, display as integer (no decimals)
			// For point-to-cash, display with 2 decimal places
			if (isPointToPointFlow) {
				remainingAmount.textContent = parseFloat(displayAmount).toLocaleString('en-US', {
					minimumFractionDigits: 0,
					maximumFractionDigits: 0,
				});
			} else {
				remainingAmount.textContent = parseFloat(displayAmount).toLocaleString('en-US', {
					minimumFractionDigits: 2,
					maximumFractionDigits: 2,
				});
			}
		}

		// Synchronized dynamic font sizing for both left and right boxes
		// Calculate max length between points used and remaining amount
		if (pointsUsed && remainingAmount) {
			const pointsTextLength = pointsUsed.value.toString().length;
			const remainingTextLength = remainingAmount.textContent.length;
			const maxLength = Math.max(pointsTextLength, remainingTextLength);

			// Determine font size based on the longest value
			let syncedFontSize = 32; // Default font size (--typography-title-large)
			if (maxLength > 14) {
				syncedFontSize = 14;
			} else if (maxLength > 11) {
				syncedFontSize = 18;
			} else if (maxLength > 9) {
				syncedFontSize = 22;
			} else if (maxLength > 7) {
				syncedFontSize = 26;
			}

			// Apply the same font size to both boxes for visual consistency
			pointsUsed.style.fontSize = `${syncedFontSize}px`;
			remainingAmount.style.fontSize = `${syncedFontSize}px`;
		}
		if (finalPayButton) {
			// Only show points redemption text if toggle is active
			if (isPointsToggleActive && safePoints > 0) {
				const pointsLabel = Number.isFinite(safePoints) ? formatPoints(safePoints) : '0';

				if (isPointToPointFlow) {
					// Point-to-Point: Always show REDEEM with source name
					const sourceCurrency =
						order?.additional_info?.point_conversion_details?.source?.currency?.toUpperCase() || 'PLUS POINTS';
					finalPayButton.textContent = `REDEEM ${pointsLabel} ${sourceCurrency}`;
					// Enable button when points > 0
					finalPayButton.disabled = false;
					finalPayButton.style.opacity = '1';
					finalPayButton.style.cursor = 'pointer';
				} else {
					// Points-to-Cash: Show format "Pay with X Plus Points" or "Pay with X Plus Points and AED Y"
					if (isFullRedeem) {
						// Full redemption: "Pay with X Plus Points"
						finalPayButton.textContent = `Pay with ${pointsLabel} ${order?.additional_info?.point_conversion_details?.source?.currency || 'Plus Points'}`;
					} else {
						// Partial redemption: "Pay with X Plus Points and AED Y"
						finalPayButton.innerHTML = `Pay with ${pointsLabel} ${order?.additional_info?.point_conversion_details?.source?.currency || 'Plus Points'} and ${formatCurrencyDisplay(displayCurrency, displayAmount)}`;
					}
				}
			} else {
				// Toggle is off or no points selected
				if (isPointToPointFlow) {
					// Point-to-Point with 0 points: Show source currency and the selected destination points value (0)
					const sourceCurrency = order?.additional_info?.point_conversion_details?.source?.currency || currency;
					// Calculate destination points from selected source points (which is 0 here)
					const destinationPointsFromSelected = Math.floor(parseFloat((safePoints * conversionRate).toFixed(2)));
					const selectedPointsLabel = formatPoints(destinationPointsFromSelected);
					finalPayButton.innerHTML = `PAY WITH ${selectedPointsLabel} ${sourceCurrency.toUpperCase()}`;
					// CRITICAL: Disable button when points = 0 in Point-to-Point flow
					finalPayButton.disabled = true;
					finalPayButton.style.opacity = '0.5';
					finalPayButton.style.cursor = 'not-allowed';
				} else {
					// Points-to-Cash: Show original amount with order currency
					finalPayButton.innerHTML = `PAY WITH ${formatCurrencyDisplay(currency, totalAmount)}`;
				}
			}
		}

		// Conditionally show/hide ONLY the info-description (not the entire payment-info section)
		// The info-title "You're using Points + Card Payment." always stays visible
		// Show the AED 1 verification message for:
		// 1) Point-to-Cash full redemption
		// 2) Point-to-Point conversion flow (Convert with Plus Points)
		const paymentInfoDescription = document.querySelector('.payment-info .info-description');
		if (paymentInfoDescription) {
			const showForPointToCashFullRedeem =
				isPointsToggleActive && safePoints > 0 && isFullRedeem && !isPointToPointFlow;
			const showForPointToPointFlow = isPointToPointFlow && isPointsToggleActive;

			if (showForPointToCashFullRedeem || showForPointToPointFlow) {
				paymentInfoDescription.style.display = 'block';
			} else {
				paymentInfoDescription.style.display = 'none';
			}
		}
	}

	function handleSliderInput(e) {
		// CRITICAL: Read data-increment-step FIRST (the logical step from config)
		// The HTML step attribute is set to "any" to disable browser snapping
		// Also try to get from pointsUsed input as fallback (it has the attribute from EJS)
		let sliderStep = parseFloat(e.target.getAttribute('data-increment-step'));

		if (isNaN(sliderStep) || sliderStep <= 0) {
			// Fallback: try to get from pointsUsed input element
			const pointsUsedInput = document.getElementById('points-used');
			if (pointsUsedInput) {
				sliderStep = parseFloat(pointsUsedInput.getAttribute('data-increment-step'));
			}
		}
		// Final fallback to 1 if still not valid
		if (isNaN(sliderStep) || sliderStep <= 0) {
			sliderStep = 1;
		}

		// Read minimum from slider's min attribute, with fallback to data-min-points
		let sliderMin = parseFloat(e.target.getAttribute('min'));
		if (isNaN(sliderMin)) {
			sliderMin = parseFloat(e.target.getAttribute('data-min-points')) || 0;
		}
		let value = parseFloat(e.target.value);

		// Helper to count decimal places
		const getDecimalPlaces = (num) => {
			const numStr = num.toString();
			if (numStr.indexOf('.') === -1) return 0;
			return numStr.split('.')[1].length;
		};

		// Calculate precision based on BOTH step and min decimal places
		// Example: min=1.77 (2 decimals), step=1 (0 decimals) → use 2 decimals
		// Example: min=1.5 (1 decimal), step=0.01 (2 decimals) → use 2 decimals
		const stepDecimals = getDecimalPlaces(sliderStep);
		const minDecimals = getDecimalPlaces(sliderMin);
		const maxDecimals = Math.max(stepDecimals, minDecimals);
		const precision = Math.pow(10, maxDecimals);

		// Use integer math to avoid floating point errors
		// Convert to integers, calculate steps, then convert back
		const valueInPrecision = Math.round(value * precision);
		const minInPrecision = Math.round(sliderMin * precision);
		const stepInPrecision = Math.round(sliderStep * precision);

		// Ensure stepInPrecision is at least 1 to avoid division by zero
		const safeStepInPrecision = Math.max(stepInPrecision, 1);

		// Calculate how many steps from minimum: round((value - min) / step)
		const stepsFromMin = Math.round((valueInPrecision - minInPrecision) / stepInPrecision);

		// Ensure stepsFromMin is non-negative
		const safeStepsFromMin = Math.max(0, stepsFromMin);

		// Calculate snapped value: min + (steps × step)
		const roundedValueInPrecision = minInPrecision + safeStepsFromMin * safeStepInPrecision;
		const roundedValue = roundedValueInPrecision / precision;

		// Update the slider's value to the snapped position (moves the thumb)
		e.target.value = roundedValue;

		// Update all UI elements (text input, progress bar, amounts, etc.)
		updatePointsUI(roundedValue);
		GA4.trackPaymentSliderClick({ points_value: roundedValue });
	}

	function handlePointsInput(e) {
		// Clear any pending adjustment timer
		if (inputAdjustmentTimeout) {
			clearTimeout(inputAdjustmentTimeout);
			inputAdjustmentTimeout = null;
		}

		// Get constraints
		const inputMax = parseFloat(e.target.getAttribute('max')) || maxPoints;
		const inputMin = parseFloat(e.target.dataset.minValue) || 0;

		// Get step with fallback: try input's data-increment-step, then slider's, then default
		let inputStep = parseFloat(e.target.getAttribute('data-increment-step'));

		if (isNaN(inputStep) || inputStep <= 0) {
			// Try to get from slider
			const sliderEl = document.getElementById('pointsSlider');
			if (sliderEl) {
				inputStep = parseFloat(sliderEl.getAttribute('data-increment-step'));
			}
		}
		// Final fallback
		if (isNaN(inputStep) || inputStep <= 0) {
			inputStep = 1;
		}

		// Calculate decimal places needed based on step
		const getDecimalPlaces = (step) => {
			const stepStr = step.toString();
			if (stepStr.indexOf('.') === -1) return 0;
			return stepStr.split('.')[1].length;
		};
		const maxDecimalPlaces = Math.min(getDecimalPlaces(inputStep), 2);
		const isIntegerStep = Number.isInteger(inputStep);

		// Store current cursor position
		const cursorPosition = e.target.selectionStart;
		let currentValue = e.target.value;

		// Handle empty field - allow user to clear
		if (currentValue === '') {
			return;
		}

		// Clean input: remove all non-numeric except decimal point (if step allows decimals)
		// Also remove negative signs, scientific notation, etc.
		let cleaned;
		if (isIntegerStep) {
			// If step is integer, remove ALL non-numeric characters including decimal point
			cleaned = currentValue.replace(/[^0-9]/g, '');
		} else {
			// If step has decimals, allow decimal point
			cleaned = currentValue.replace(/[^0-9.]/g, '');
		}

		// Remove leading zeros except for "0." cases
		if (cleaned.length > 1 && cleaned[0] === '0' && cleaned[1] !== '.') {
			cleaned = cleaned.replace(/^0+/, '');
		}

		// Ensure only ONE decimal point (only if decimals are allowed)
		if (!isIntegerStep) {
			const decimalCount = (cleaned.match(/\./g) || []).length;
			if (decimalCount > 1) {
				const parts = cleaned.split('.');
				cleaned = parts[0] + '.' + parts.slice(1).join('');
			}

			// Limit decimal places based on step - PREVENT typing more than allowed
			const decimalParts = cleaned.split('.');
			if (decimalParts[1] && decimalParts[1].length > maxDecimalPlaces) {
				cleaned = decimalParts[0] + '.' + decimalParts[1].substring(0, maxDecimalPlaces);
			}
		}

		// Update the input value if it was cleaned
		if (currentValue !== cleaned) {
			e.target.value = cleaned;
			// Restore cursor position (adjust if characters were removed)
			const newCursorPosition = Math.min(cursorPosition, cleaned.length);
			e.target.setSelectionRange(newCursorPosition, newCursorPosition);
		}

		// Real-time validation: prevent exceeding max balance
		// Check if the current numeric value exceeds max
		const currentNumericValue = parseFloat(cleaned);
		if (!isNaN(currentNumericValue) && currentNumericValue > inputMax) {
			// If user is typing and exceeds max, cap at max
			cleaned = inputMax.toFixed(maxDecimalPlaces);
			e.target.value = cleaned;
			// Move cursor to end
			e.target.setSelectionRange(cleaned.length, cleaned.length);
			// Trigger update immediately
			updatePointsUI(inputMax);
			return;
		}

		// Allow intermediate states like "10." or just "." (only if decimals are allowed)
		if (cleaned === '' || (!isIntegerStep && (cleaned === '.' || cleaned.endsWith('.')))) {
			return;
		}

		// After typing stops, validate and round to nearest step
		inputAdjustmentTimeout = setTimeout(() => {
			let finalValue = parseFloat(e.target.value);

			// Handle invalid numbers or empty - reset to min
			if (isNaN(finalValue) || e.target.value === '' || e.target.value === '.') {
				e.target.value = inputMin.toFixed(maxDecimalPlaces);
				updatePointsUI(inputMin);
				return;
			}

			// Get order data for validation
			const { order } = getPaymentData();
			const conversionRate =
				parseFloat(
					e.target.closest('.points-payment')?.querySelector('#pointsSlider')?.getAttribute('data-conversion-rate')
				) ||
				order?.additional_info?.point_conversion_details?.destination?.conversion_ratio ||
				1;
			const orderAmount = parseFloat(order?.amount) || 0;

			// Clamp to min/max boundaries
			finalValue = Math.max(inputMin, Math.min(inputMax, finalValue));

			// Round to nearest step value using integer math to avoid floating point errors
			// Calculate precision multiplier based on step (e.g., 0.01 -> 100, 0.1 -> 10, 1 -> 1)
			const stepDecimals = getDecimalPlaces(inputStep);
			const precision = Math.pow(10, stepDecimals);

			const valueInPrecision = Math.round(finalValue * precision);
			const minInPrecision = Math.round(inputMin * precision);
			const stepInPrecision = Math.round(inputStep * precision);

			const stepsFromMin = Math.round((valueInPrecision - minInPrecision) / stepInPrecision);
			const finalValueInPrecision = minInPrecision + stepsFromMin * stepInPrecision;
			finalValue = finalValueInPrecision / precision;

			// Check if points value exceeds order amount (for points-to-cash flow)
			const isPointToPointFlow =
				order?.additional_info?.is_point_conversion === true &&
				order?.additional_info?.point_conversion_details?.source?.type === 'points' &&
				order?.additional_info?.point_conversion_details?.destination?.type === 'points';

			if (!isPointToPointFlow && orderAmount > 0 && conversionRate > 0) {
				// Use floor calculation to match display logic (prevent false positives)
				const pointsWorth = Math.floor(finalValue * conversionRate * 100) / 100;
			}

			// Final boundary check
			finalValue = Math.max(inputMin, Math.min(inputMax, finalValue));

			// Update field and UI with appropriate decimal places
			e.target.value = finalValue.toFixed(maxDecimalPlaces);
			updatePointsUI(finalValue);
			inputAdjustmentTimeout = null;
		}, 900);
	}

	function handlePointsKeyDown(e) {
		const key = e.key;
		if (!['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'].includes(key)) {
			return;
		}

		const inputEl = e.target;
		const inputMax = parseFloat(inputEl.getAttribute('max')) || parseFloat(inputEl.max) || maxPoints;
		const inputMin = parseFloat(inputEl.getAttribute('min')) || parseFloat(inputEl.min) || 0;

		// Get step with fallback: try input's data-increment-step, then slider's, then default
		let inputStep = parseFloat(inputEl.getAttribute('data-increment-step'));
		if (isNaN(inputStep) || inputStep <= 0) {
			// Try to get from slider
			const sliderEl = document.getElementById('pointsSlider');
			if (sliderEl) {
				inputStep = parseFloat(sliderEl.getAttribute('data-increment-step'));
			}
		}
		// Final fallback
		if (isNaN(inputStep) || inputStep <= 0) {
			inputStep = 1;
		}

		// Calculate decimal places based on step
		const getDecimalPlaces = (step) => {
			const stepStr = step.toString();
			if (stepStr.indexOf('.') === -1) return 0;
			return stepStr.split('.')[1].length;
		};
		const decimalPlaces = Math.min(getDecimalPlaces(inputStep), 2);
		const precision = Math.pow(10, decimalPlaces);

		// Prevent the browser's native stepping to avoid misaligned values/flicker
		e.preventDefault();

		// Normalize current value to the nearest lower valid step anchored at min using integer math
		let current = parseFloat(inputEl.value);
		if (isNaN(current)) current = inputMin;

		const currentInPrecision = Math.round(current * precision);
		const minInPrecision = Math.round(inputMin * precision);
		const stepInPrecision = Math.round(inputStep * precision);
		const currentSteps = Math.floor((currentInPrecision - minInPrecision) / stepInPrecision);
		current = (minInPrecision + currentSteps * stepInPrecision) / precision;

		let deltaSteps = 0;
		if (key === 'ArrowUp') deltaSteps = 1;
		if (key === 'ArrowDown') deltaSteps = -1;
		if (key === 'PageUp') deltaSteps = 10; // page-step = 10 increments
		if (key === 'PageDown') deltaSteps = -10;

		let next = current + deltaSteps * inputStep;
		// Clamp
		if (next < inputMin) next = inputMin;
		if (next > inputMax) next = inputMax;

		// Re-align to step using integer math
		const nextInPrecision = Math.round(next * precision);
		const nextSteps = Math.floor((nextInPrecision - minInPrecision) / stepInPrecision);
		next = (minInPrecision + nextSteps * stepInPrecision) / precision;

		inputEl.value = next.toFixed(decimalPlaces);
		updatePointsUI(next);
	}

	function handlePointsBlur(e) {
		// Get the actual min/max from the input element's attribute or stored data
		const inputMax = parseFloat(e.target.getAttribute('max')) || parseFloat(e.target.max) || maxPoints;
		const inputMin = parseFloat(e.target.dataset.minValue) || 0;

		// Get step with fallback: try input's data-increment-step, then slider's, then default
		let inputStep = parseFloat(e.target.getAttribute('data-increment-step'));
		if (isNaN(inputStep) || inputStep <= 0) {
			// Try to get from slider
			const sliderEl = document.getElementById('pointsSlider');
			if (sliderEl) {
				inputStep = parseFloat(sliderEl.getAttribute('data-increment-step'));
			}
		}
		// Final fallback
		if (isNaN(inputStep) || inputStep <= 0) {
			inputStep = 1;
		}

		// Calculate decimal places based on step
		const getDecimalPlaces = (step) => {
			const stepStr = step.toString();
			if (stepStr.indexOf('.') === -1) return 0;
			return stepStr.split('.')[1].length;
		};
		const decimalPlaces = Math.min(getDecimalPlaces(inputStep), 2);

		// Restore min attribute
		e.target.setAttribute('min', String(inputMin));
		e.target.min = String(inputMin);

		// If empty or invalid, set to minimum
		let value = parseFloat(e.target.value);
		if (isNaN(value) || e.target.value === '') {
			value = inputMin;
			e.target.value = value.toFixed(decimalPlaces);
		} else {
			// Clamp the value between min and max on blur
			if (value < inputMin) {
				value = inputMin;
			}
			if (value > inputMax) {
				value = inputMax;
			}

			// Round to nearest valid step using integer math
			const precision = Math.pow(10, decimalPlaces);
			const valueInPrecision = Math.round(value * precision);
			const minInPrecision = Math.round(inputMin * precision);
			const stepInPrecision = Math.round(inputStep * precision);
			const steps = Math.round((valueInPrecision - minInPrecision) / stepInPrecision);
			const roundedValueInPrecision = minInPrecision + steps * stepInPrecision;
			value = roundedValueInPrecision / precision;

			// Final clamp
			if (value < inputMin) value = inputMin;
			if (value > inputMax) value = inputMax;

			e.target.value = value.toFixed(decimalPlaces);
		}

		updatePointsUI(value);
	}

	sliderElement.addEventListener('input', handleSliderInput);

	// Bind the points input to keep slider progress in sync with manual entry
	if (pointsUsed) {
		// Store the min value in a data attribute for later use
		const storedMin = parseFloat(pointsUsed.getAttribute('min')) || minPoints;
		pointsUsed.dataset.minValue = String(storedMin);

		// Remove old event listeners if they exist (stored on the element)
		if (pointsUsed._handlePointsInput) {
			pointsUsed.removeEventListener('input', pointsUsed._handlePointsInput);
			pointsUsed.removeEventListener('change', pointsUsed._handlePointsInput);
			pointsUsed.removeEventListener('blur', pointsUsed._handlePointsBlur);
			if (pointsUsed._handlePointsKeyDown) {
				pointsUsed.removeEventListener('keydown', pointsUsed._handlePointsKeyDown);
			}
		}

		// Store the handlers on the element so we can remove them later
		pointsUsed._handlePointsInput = handlePointsInput;
		pointsUsed._handlePointsBlur = handlePointsBlur;
		pointsUsed._handlePointsKeyDown = handlePointsKeyDown;

		// Add fresh event listeners
		pointsUsed.addEventListener('input', handlePointsInput);
		pointsUsed.addEventListener('blur', handlePointsBlur); // Enforce min/max on blur
		pointsUsed.addEventListener('keydown', handlePointsKeyDown); // Precise stepping for Arrow/Page keys
		pointsUsed.dataset.boundToSlider = 'true';
	}

	// Initial sync so UI reflects current slider/input values
	updatePointsUI(sliderElement.value);
}

// Function to update card brand icon based on card number
// Shows icon immediately on pattern recognition (4+ digits) for user feedback
function updateCardBrandIcon(cardNumber, isBinValidated = false) {
	const cardBrandIcon = document.getElementById('card-brand-icon');
	if (!cardBrandIcon) {
		return;
	}

	const cleanedNumber = (cardNumber || '').replace(/\s/g, '');

	// Show icon if card number has at least 4 digits and card type is recognized
	// Icon appears immediately on pattern recognition, even before BIN API validates
	if (cleanedNumber.length >= 4) {
		const cardType = detectCardType(cleanedNumber);

		// Check if we have an icon for this card type
		if (cardBrandIconPaths[cardType]) {
			cardBrandIcon.style.display = 'flex';
			cardBrandIcon.className = 'card-brand-icon ' + cardType;

			// Show actual card brand icon image using the mapped path
			const iconPath = cardBrandIconPaths[cardType];
			cardBrandIcon.innerHTML = `<img src="${iconPath}" alt="${cardType}" style="width: 100%; height: 100%; object-fit: contain;">`;
		} else {
			// Hide icon for card types not in our mapping
			cardBrandIcon.style.display = 'none';
			cardBrandIcon.className = 'card-brand-icon';
			cardBrandIcon.innerHTML = '';
		}
	} else {
		// Hide icon if fewer than 4 digits entered
		cardBrandIcon.style.display = 'none';
		cardBrandIcon.className = 'card-brand-icon';
		cardBrandIcon.innerHTML = '';
	}
}
function initializePointsInputValidation() {
	const pointsUsed = document.getElementById('points-used');
	if (!pointsUsed) return;

	// Handle paste events - clean pasted content
	pointsUsed.addEventListener('paste', function (e) {
		e.preventDefault();

		// Get pasted text
		const pastedText = (e.clipboardData || window.clipboardData).getData('text');

		// Get step to determine max decimal places
		const inputStep = parseFloat(this.getAttribute('data-increment-step')) || 0.01;
		const getDecimalPlaces = (step) => {
			const stepStr = step.toString();
			if (stepStr.indexOf('.') === -1) return 0;
			return stepStr.split('.')[1].length;
		};
		const maxDecimalPlaces = Math.min(getDecimalPlaces(inputStep), 2);
		const isIntegerStep = Number.isInteger(inputStep);

		// Clean: allow only digits (and decimal point if step allows)
		let cleaned;
		if (isIntegerStep) {
			// If step is integer, remove ALL non-numeric characters including decimal point
			cleaned = pastedText.replace(/[^0-9]/g, '');
		} else {
			// If step has decimals, allow decimal point
			cleaned = pastedText.replace(/[^0-9.]/g, '');
		}

		// Remove leading zeros except for "0." cases
		if (cleaned.length > 1 && cleaned[0] === '0' && cleaned[1] !== '.') {
			cleaned = cleaned.replace(/^0+/, '');
		}

		// Process decimal point only if step allows decimals
		if (!isIntegerStep) {
			// Ensure only one decimal point
			const parts = cleaned.split('.');
			if (parts.length > 2) {
				cleaned = parts[0] + '.' + parts.slice(1).join('');
			}

			// Limit to appropriate decimal places
			const decimalParts = cleaned.split('.');
			if (decimalParts[1] && decimalParts[1].length > maxDecimalPlaces) {
				cleaned = decimalParts[0] + '.' + decimalParts[1].substring(0, maxDecimalPlaces);
			}
		}

		// Insert cleaned text at cursor
		const startPos = this.selectionStart;
		const endPos = this.selectionEnd;
		const before = this.value.substring(0, startPos);
		const after = this.value.substring(endPos);

		this.value = before + cleaned + after;

		// Set cursor after pasted content
		const newCursorPos = startPos + cleaned.length;
		this.setSelectionRange(newCursorPos, newCursorPos);

		// Trigger input event to validate
		this.dispatchEvent(new Event('input', { bubbles: true }));
	});
}
// Card number formatting
function formatCardNumber(input) {
	let value = input.value.replace(/\s/g, '');
	let formattedValue = value.match(/.{1,4}/g)?.join(' ') || value;
	input.value = formattedValue;
}

// BIN Validation API Call
let binValidationTimeout = null;
let lastValidatedBin = null; // last 8-digit BIN sent to API (dedup guard)
let binValidationController = null; // AbortController for cancelling stale in-flight requests
let isBinValidationFailed = false; // Global flag to track BIN validation status
let isBinValidationPending = false; // Flag to track if BIN validation is in progress
let isBinValidationSuccess = false; // Flag to track if BIN validation has passed
let isBinCheckComplete = false; // Flag to track if BIN validation has completed (success or failure)

// GA4: Track which card input fields have already been marked PASS
// Prevents re-firing payment_input_enter for the same field during the session
const _inputEnteredFields = {};

// Helper function to get current payment type based on selected payment option
function getCurrentPaymentType() {
	// Point-to-Point flow: no radio buttons are shown, only POINT cards accepted
	const { order } = getPaymentData();
	const isPointToPoint =
		order?.additional_info?.is_point_conversion === true &&
		order?.additional_info?.point_conversion_details?.source?.type === 'points' &&
		order?.additional_info?.point_conversion_details?.destination?.type === 'points';

	if (isPointToPoint) {
		return ['POINT'];
	}

	// Check which payment option is selected (radio button)
	const selectedRadio = document.querySelector('input[name="paymentMethod"]:checked');

	if (!selectedRadio) {
		return null;
	}

	const selectedValue = selectedRadio.value;

	// Initialize empty array for allowed card types
	const allowedTypes = [];

	// Dynamically push card types based on selected payment option
	if (selectedValue === 'card-points') {
		// paymentOption1 - allows both POINT and CASH cards
		allowedTypes.push('POINT');
	} else if (selectedValue === 'card-only') {
		// paymentOption3 - allows only CASH cards
		allowedTypes.push('CASH', 'POINT');
	} else if (selectedValue === 'points-only') {
		// paymentOption4 - allows only POINT cards
		allowedTypes.push('POINT');
	}
	// else if (selectedValue === 'easy-payment') {
	// 	// paymentOption2 (EPP also uses CASH)
	// 	allowedTypes.push('CASH');
	// }

	// Return the array if it has values, otherwise null
	return allowedTypes.length > 0 ? allowedTypes : null;
}

async function validateBinWithAPI(cardNumber) {
	try {
		const { order, merchant } = getPaymentData();

		if (!merchant || !merchant._id) {
			console.error('[BIN] Merchant ID not found');
			return null;
		}

		const cleanCardNumber = cardNumber.replace(/\s/g, '');

		// Only validate if we have at least 6 digits (BIN) and card number changed
		if (cleanCardNumber.length < 6) {
			return null;
		}

		// Dedup using 8-digit BIN prefix (supports both 6 and 8 digit BIN rules)
		// For cards with < 8 digits typed, use whatever is available
		const currentBin = cleanCardNumber.substring(0, Math.min(cleanCardNumber.length, 8));
		if (lastValidatedBin === currentBin) {
			console.log('[BIN] Skipping — same BIN already validated:', currentBin);
			return null;
		}

		// Cancel any previous in-flight request to prevent race conditions
		// (e.g. 6-digit response arriving after 8-digit request was sent)
		if (binValidationController) {
			console.log('[BIN] Aborting previous in-flight request (was for BIN:', lastValidatedBin, ')');
			binValidationController.abort();
		}
		binValidationController = new AbortController();

		lastValidatedBin = currentBin;
		isBinValidationPending = true; // Mark validation as in progress

		// Get dynamic payment type based on currently selected payment option
		const paymentType = getCurrentPaymentType();

		const payload = {
			card_number: cleanCardNumber,
			merchant_id: merchant._id,
			order_id: order?._id || null,
			trans_id: order?.trans_id || null,
			merchant_order_token: order?.merchant_order_token || null,
			type: paymentType,
		};

		console.log(
			'[BIN] Firing API call — BIN prefix:',
			currentBin,
			'| digits typed:',
			cleanCardNumber.length,
			'| type:',
			paymentType
		);

		// Encrypt the payload
		const encryptedPayload = await cryptoUtils.encryptJSON(payload, { aud: CheckoutCrypto.AUD.PAYMENT_VALIDATE_BIN, tid: String(payload.trans_id || payload.order_id || payload.merchant_order_token || '') });

		const response = await fetch('/api/payment/validate-bin', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				mid: merchant._id,
			},
			body: JSON.stringify({ payload: encryptedPayload }),
			signal: binValidationController.signal,
		});

		const result = await response.json();
		isBinValidationPending = false; // Mark validation as complete
		console.log(
			'[BIN] API response received — BIN:',
			currentBin,
			'| isValid:',
			result?.data?.isValid ?? result?.isValid,
			'| result:',
			result
		);
		return result;
	} catch (error) {
		// AbortError means we intentionally cancelled — not a real error
		if (error.name === 'AbortError') {
			console.log('[BIN] Request aborted (superseded by newer request)');
			return null;
		}
		console.error('[BIN] Validation error:', error);
		// Ensure state is cleared so user can retry validation for same BIN
		isBinValidationPending = false; // Mark validation as complete even on error
		lastValidatedBin = null;
		return null;
	}
}

function displayBinValidationError(result) {
	const cardNumberError = document.getElementById('card-number-error');

	if (!cardNumberError) {
		return;
	}

	// Clear previous errors
	cardNumberError.style.display = 'none';
	cardNumberError.textContent = '';
	delete cardNumberError.dataset.binError;

	// If no result or API call failed
	if (!result) {
		console.error('BIN validation failed: No result returned');
		return;
	}

	// API returns data directly (not wrapped in result.data)
	const validationData = result;

	// Check if BIN validation FAILED (isValid = false)
	if (validationData.isValid === false) {
		// Set global flag - BIN validation FAILED
		isBinValidationFailed = true;
		isBinValidationSuccess = false;
		isBinCheckComplete = true; // Mark BIN check as complete

		// Show error message
		const validations = validationData.validations || {};
		let errorMessage = 'Card not allowed';

		// Priority: Show the first validation that failed
		if (validations.cardScheme && !validations.cardScheme.valid) {
			errorMessage = validations.cardScheme.message || 'Card scheme not accepted';
		} else if (validations.binStorage && !validations.binStorage.valid) {
			errorMessage = validations.binStorage.message || 'This card BIN is restricted';
		} else if (validations.cardRestriction && !validations.cardRestriction.valid) {
			errorMessage = validations.cardRestriction.message || 'This card is restricted';
		} else if (validations.merchantCapture && !validations.merchantCapture.valid) {
			errorMessage = validations.merchantCapture.message || 'This card cannot be processed';
		}

		cardNumberError.textContent = errorMessage;
		cardNumberError.style.display = 'block';
		cardNumberError.style.color = '#d32f2f';
		cardNumberError.style.fontSize = '9px';
		cardNumberError.style.marginTop = '4px';
		// Tag the origin so clearBinRestrictionError() can retire this message when
		// the BIN changes, without having to recognise the server's wording.
		cardNumberError.dataset.binError = 'true';

		// Disable Pay with button and CHECK POINTS button
		const payButton = document.getElementById('final-pay-button');
		const checkPointsBtn = document.getElementById('check-points-btn');

		if (payButton) {
			payButton.disabled = true;
			payButton.style.opacity = '0.5';
			payButton.style.cursor = 'not-allowed';
		}

		if (checkPointsBtn) {
			checkPointsBtn.disabled = true;
			checkPointsBtn.style.opacity = '0.5';
			checkPointsBtn.style.cursor = 'not-allowed';
		}

		// Hide card brand icon when BIN validation fails — but keep it visible
		// for card scheme blocks so the user can see which network was rejected.
		if (!validations.cardScheme || validations.cardScheme.valid !== false) {
			const cardNumberInput = document.getElementById('card-number');
			if (cardNumberInput) {
				updateCardBrandIcon(cardNumberInput.value, false);
			}
		}
	} else {
		// BIN validation PASSED (isValid = true)
		// Clear the global flag
		isBinValidationFailed = false;
		isBinValidationSuccess = true;
		isBinCheckComplete = true; // Mark BIN check as complete

		// Clear error message
		cardNumberError.style.display = 'none';

		// Show card brand icon when BIN validation passes
		const cardNumberInput = document.getElementById('card-number');
		if (cardNumberInput) {
			updateCardBrandIcon(cardNumberInput.value, true);
		}

		// Re-enable buttons based on form validation
		updateButtonStates();
	}
}

// Clears the card-number error only when it came from BIN validation. Called
// when the BIN prefix changes, so the previous BIN's error does not linger while
// the user types a different card. Format/Luhn errors are left alone.
//
// The origin is read from the data-bin-error marker set by
// displayBinValidationError(), not from the message text. Matching on wording
// was unreliable: the server sends 'Invalid card BIN',
// 'Invalid Card BIN', 'BIN is in a blocked range for this
// merchant', 'Invalid Card BIN' and
// 'Merchant Level User Card is Blocked', none of which contained the phrases
// that were being looked for, so most BIN errors were never cleared.
function clearBinRestrictionError() {
	const cardNumberError = document.getElementById('card-number-error');
	if (!cardNumberError || cardNumberError.dataset.binError !== 'true') {
		return;
	}

	cardNumberError.style.display = 'none';
	cardNumberError.textContent = '';
	delete cardNumberError.dataset.binError;
}

// Forgets the last BIN check entirely. Called whenever the card form is cleared
// (tab switch, back to payment methods). Without this the dedup guard in
// validateBinWithAPI() still remembers the previous BIN, so re-entering the same
// card skips the API call and the error message is never shown again. The result
// is also tab-specific (the request `type` depends on the selected option), so a
// previous tab's verdict must not be reused.
function resetBinValidationState() {
	if (binValidationTimeout) {
		clearTimeout(binValidationTimeout);
		binValidationTimeout = null;
	}
	if (binValidationController) {
		binValidationController.abort();
		binValidationController = null;
	}
	lastValidatedBin = null;
	isBinValidationFailed = false;
	isBinValidationPending = false;
	isBinValidationSuccess = false;
	isBinCheckComplete = false;
}

// Validation functions
function validateCardExpiryDate(month, year) {
	// Check if month and year are provided
	if (!month || !year || month.length !== 2 || year.length !== 2) {
		return false;
	}

	const monthInt = parseInt(month);
	const yearInt = parseInt(year);

	// Check if month is valid (1-12)
	if (monthInt < 1 || monthInt > 12) {
		return false;
	}

	// Get current date
	const currentDate = new Date();
	const currentMonth = currentDate.getMonth() + 1; // getMonth() returns 0-11
	const currentYear = currentDate.getFullYear() % 100; // Get last 2 digits of year (e.g., 2025 -> 25)

	// Check if card has expired
	if (yearInt < currentYear) {
		return false;
	}

	// If year is same as current year, check month
	if (yearInt === currentYear && monthInt < currentMonth) {
		return false;
	}

	// Card expiry date is valid
	return true;
}

// Luhn algorithm for card number validation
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

function validateAllCardDetails() {
	const cardNumberInput = document.getElementById('card-number');
	const cardExpiryMonth = document.getElementById('card-expiry-month');
	const cardExpiryYear = document.getElementById('card-expiry-year');
	const cardCvv = document.getElementById('card-cvv');
	const cardHolder = document.getElementById('card-holder');

	if (!cardNumberInput || !cardExpiryMonth || !cardExpiryYear || !cardCvv || !cardHolder) {
		return false;
	}

	const cardNumber = cardNumberInput.value.replace(/\s/g, '');
	const month = cardExpiryMonth.value.trim();
	const year = cardExpiryYear.value.trim();
	const cvv = cardCvv.value.trim();
	const holder = cardHolder.value.trim();

	// SKIP card number Luhn validation until BIN check completes (for cards with 6+ digits)
	if (cardNumber.length >= 6 && !isBinCheckComplete) {
		// Only validate other fields, skip card number Luhn validation
		const isMonthValid = month.length === 2 && parseInt(month) >= 1 && parseInt(month) <= 12;
		const isYearValid = year.length === 2;
		const isCvvValid = cvv.length >= 3 && cvv.length <= 4;
		const isHolderValid = holder.length >= 2;

		if (!isMonthValid || !isYearValid || !isCvvValid || !isHolderValid) {
			return false;
		}

		const isExpiryValid = validateCardExpiryDate(month, year);
		if (!isExpiryValid) {
			return false;
		}

		return true;
	}

	// Original validation logic for cards < 6 digits or after BIN check completes
	const isCardNumberValid = /^\d{13,19}$/.test(cardNumber) && luhnCheck(cardNumber);
	const isMonthValid = month.length === 2 && parseInt(month) >= 1 && parseInt(month) <= 12;
	const isYearValid = year.length === 2;
	const isCvvValid = cvv.length >= 3 && cvv.length <= 4;
	const isHolderValid = holder.length >= 2;

	// Check if all basic validations pass
	if (!isCardNumberValid || !isMonthValid || !isYearValid || !isCvvValid || !isHolderValid) {
		return false;
	}

	// Validate expiry date is not in the past
	const isExpiryValid = validateCardExpiryDate(month, year);
	if (!isExpiryValid) {
		return false;
	}

	return true;
}

// Function to get specific validation error messages for each field
function getCardValidationErrors() {
	// NOSONAR
	const cardNumberInput = document.getElementById('card-number');
	const cardExpiryMonth = document.getElementById('card-expiry-month');
	const cardExpiryYear = document.getElementById('card-expiry-year');
	const cardCvv = document.getElementById('card-cvv');
	const cardHolder = document.getElementById('card-holder');

	const errors = {
		cardNumber: null,
		expiry: null,
		cvv: null,
		holder: null,
	};

	if (!cardNumberInput || !cardExpiryMonth || !cardExpiryYear || !cardCvv || !cardHolder) {
		return errors;
	}

	const cardNumber = cardNumberInput.value.replace(/\s/g, '');
	const month = cardExpiryMonth.value.trim();
	const year = cardExpiryYear.value.trim();
	const cvv = cardCvv.value.trim();
	const holder = cardHolder.value.trim();

	// SKIP card number Luhn validation until BIN check completes (for cards with 6+ digits)
	if (cardNumber.length >= 6 && !isBinCheckComplete) {
		// Don't show Luhn errors until BIN validation completes
		errors.cardNumber = null;
	} else if (cardNumber.length > 0 && (!/^\d{13,19}$/.test(cardNumber) || !luhnCheck(cardNumber))) {
		// Show Luhn errors only for cards < 6 digits or after BIN check completes
		errors.cardNumber = 'Enter a valid card number.';
	}

	// Check expiry month and year only if user has entered something
	if (month.length > 0 || year.length > 0) {
		if (month.length > 0 && month.length !== 2) {
			errors.expiry = 'Enter a valid month (MM).';
		} else if (month.length === 2) {
			const monthInt = parseInt(month);
			if (isNaN(monthInt) || monthInt < 1 || monthInt > 12) {
				errors.expiry = 'Month must be between 01 and 12.';
			} else if (year.length > 0 && year.length !== 2) {
				errors.expiry = 'Enter a valid year (YY).';
			} else if (year.length === 2) {
				const yearInt = parseInt(year);
				if (isNaN(yearInt)) {
					errors.expiry = 'Enter a valid year (YY).';
				} else {
					// Check if card has expired
					const currentDate = new Date();
					const currentMonth = currentDate.getMonth() + 1;
					const currentYear = currentDate.getFullYear() % 100;

					if (yearInt < currentYear) {
						errors.expiry = 'Card has expired.';
					} else if (yearInt === currentYear && monthInt < currentMonth) {
						errors.expiry = 'Card has expired.';
					}
				}
			}
		} else if (year.length > 0) {
			errors.expiry = 'Enter month first.';
		}
	}

	// Check CVV only if user has entered something
	if (cvv.length > 0 && !/^\d{3,4}$/.test(cvv)) {
		errors.cvv = 'CVV must be 3 or 4 digits.';
	}

	// Check card holder name only if user has entered something
	if (holder.length > 0 && holder.length < 2) {
		errors.holder = 'Card holder name is too short.';
	}

	return errors;
}

function updateButtonStates() {
	// NOSONAR
	const checkPointsBtn = document.getElementById('check-points-btn');
	const payButton = document.getElementById('final-pay-button');

	// Get error elements for each field
	const cardNumberErrorEl = document.getElementById('card-number-error');
	const cardExpiryErrorEl = document.getElementById('card-expiry-error');
	const cardCvvErrorEl = document.getElementById('card-cvv-error');
	const cardHolderErrorEl = document.getElementById('card-holder-error');

	const hasAllDetails = validateAllCardDetails();
	const errors = getCardValidationErrors();

	// Show or hide validation error messages for each field
	if (cardNumberErrorEl) {
		// Don't overwrite BIN validation error with Luhn error
		// Check the global flag - if BIN validation failed, don't show Luhn error
		if (isBinValidationFailed) {
			// BIN validation error is already displayed, don't touch it
			// Keep the error visible as set by displayBinValidationError()
		} else if (isBinValidationPending) {
			// BIN validation is in progress, don't show Luhn error yet
			// Wait for BIN validation to complete
			cardNumberErrorEl.style.display = 'none';
		} else if (!isBinCheckComplete && cardNumberErrorEl.textContent) {
			// BIN check not complete, hide any previous Luhn errors
			const cardNumber = document.getElementById('card-number')?.value?.replace(/\s/g, '') || '';
			if (cardNumber.length >= 6) {
				cardNumberErrorEl.style.display = 'none';
			}
		} else if (errors.cardNumber) {
			// Show Luhn validation error only after BIN check completes
			cardNumberErrorEl.textContent = errors.cardNumber;
			cardNumberErrorEl.style.display = 'block';
		} else {
			// Clear error if no validation errors
			cardNumberErrorEl.textContent = '';
			cardNumberErrorEl.style.display = 'none';
		}
	}

	if (cardExpiryErrorEl) {
		if (errors.expiry) {
			cardExpiryErrorEl.textContent = errors.expiry;
			cardExpiryErrorEl.style.display = 'block';
		} else {
			cardExpiryErrorEl.textContent = '';
			cardExpiryErrorEl.style.display = 'none';
		}
	}

	if (cardCvvErrorEl) {
		if (errors.cvv) {
			cardCvvErrorEl.textContent = errors.cvv;
			cardCvvErrorEl.style.display = 'block';
		} else {
			cardCvvErrorEl.textContent = '';
			cardCvvErrorEl.style.display = 'none';
		}
	}

	if (cardHolderErrorEl) {
		if (errors.holder) {
			cardHolderErrorEl.textContent = errors.holder;
			cardHolderErrorEl.style.display = 'block';
		} else {
			cardHolderErrorEl.textContent = '';
			cardHolderErrorEl.style.display = 'none';
		}
	}

	// CRITICAL: Check BIN validation status before enabling buttons
	// If BIN validation has failed OR hasn't succeeded yet, keep buttons disabled
	// even if all other validations pass
	const shouldDisableButtons = isBinValidationFailed || !isBinValidationSuccess;

	// Enable Check Points button only if all card details are valid and balance API not yet fetched
	if (checkPointsBtn) {
		if (hasAllDetails && !balanceApiFetched && !shouldDisableButtons) {
			checkPointsBtn.disabled = false;
			checkPointsBtn.style.opacity = '1';
			checkPointsBtn.style.cursor = 'pointer';
		} else {
			checkPointsBtn.disabled = true;
			checkPointsBtn.style.opacity = '0.5';
			checkPointsBtn.style.cursor = 'not-allowed';
		}
	}

	// Enable Pay button only if all details are valid
	if (payButton) {
		if (hasAllDetails && !shouldDisableButtons) {
			payButton.disabled = false;
			payButton.style.opacity = '1';
			payButton.style.cursor = 'pointer';
		} else {
			payButton.disabled = true;
			payButton.style.opacity = '0.5';
			payButton.style.cursor = 'not-allowed';
		}
	}

	// GA4: Track per-field input completion — fire payment_input_enter with 'PASS'
	// for each field that becomes valid for the first time in this session.
	if (typeof GA4 !== 'undefined' && typeof GA4.trackPaymentInputEnter === 'function') {
		var _cardNumEl = document.getElementById('card-number');
		var _expMonthEl = document.getElementById('card-expiry-month');
		var _expYearEl = document.getElementById('card-expiry-year');
		var _cvvEl = document.getElementById('card-cvv');
		var _holderEl = document.getElementById('card-holder');

		// card_number PASS
		if (
			_cardNumEl &&
			!_inputEnteredFields.card_number &&
			isBinCheckComplete &&
			!isBinValidationFailed &&
			errors.cardNumber === null
		) {
			var _cn = _cardNumEl.value.replace(/\s/g, '');
			if (_cn.length > 0 && /^\d{13,19}$/.test(_cn) && luhnCheck(_cn)) {
				_inputEnteredFields.card_number = true;
				GA4.trackPaymentInputEnter({ card_number: 'PASS' });
			}
		}

		// exp_date PASS — both month and year filled with no error
		if (_expMonthEl && _expYearEl && !_inputEnteredFields.exp_date && errors.expiry === null) {
			var _mm = _expMonthEl.value.trim();
			var _yy = _expYearEl.value.trim();
			if (_mm.length === 2 && _yy.length === 2 && validateCardExpiryDate(_mm, _yy)) {
				_inputEnteredFields.exp_date = true;
				GA4.trackPaymentInputEnter({ exp_date: 'PASS' });
			}
		}

		// cardCode PASS
		if (_cvvEl && !_inputEnteredFields.cardCode && errors.cvv === null && _cvvEl.value.trim().length >= 3) {
			_inputEnteredFields.cardCode = true;
			GA4.trackPaymentInputEnter({ cardCode: 'PASS' });
		}

		// card_holder_name PASS
		if (
			_holderEl &&
			!_inputEnteredFields.card_holder_name &&
			errors.holder === null &&
			_holderEl.value.trim().length >= 2
		) {
			_inputEnteredFields.card_holder_name = true;
			GA4.trackPaymentInputEnter({ card_holder_name: 'PASS' });
		}
	}
}

// Initialize card number formatting and validation
document.addEventListener('DOMContentLoaded', function () {
	const cardNumberInput = document.getElementById('card-number');
	const cardExpiryMonth = document.getElementById('card-expiry-month');
	const cardExpiryYear = document.getElementById('card-expiry-year');
	const cardCvv = document.getElementById('card-cvv');
	const cardHolder = document.getElementById('card-holder');

	// Disable copy, paste, cut, context menu and keyboard shortcuts on sensitive fields
	function disableClipboardAndShortcuts(inputElement) {
		if (!inputElement) {
			return;
		}

		['copy', 'paste', 'cut', 'contextmenu', 'drop'].forEach((eventName) => {
			inputElement.addEventListener(eventName, function (event) {
				// Prevent all clipboard interactions and context menu
				event.preventDefault();
			});
		});

		inputElement.addEventListener('keydown', function (event) {
			// Block common keyboard shortcuts: Ctrl/Cmd + C/V/X
			if ((event.ctrlKey || event.metaKey) && ['c', 'v', 'x'].includes(event.key.toLowerCase())) {
				event.preventDefault();
			}
		});
	}

	// Add input listeners to all card fields
	if (cardNumberInput) {
		// Disable copy / paste / cut for card number
		disableClipboardAndShortcuts(cardNumberInput);

		// Prevent non-numeric input in card number field
		cardNumberInput.addEventListener('keydown', function (e) {
			// Allow: backspace, delete, tab, escape, enter
			if (
				[8, 9, 27, 13, 46].indexOf(e.keyCode) !== -1 ||
				// Allow: Ctrl+A (for disableClipboardAndShortcuts to block copy)
				(e.keyCode === 65 && (e.ctrlKey === true || e.metaKey === true)) ||
				// Allow: home, end, left, right, down, up
				(e.keyCode >= 35 && e.keyCode <= 40)
			) {
				return;
			}
			// Allow space for formatting
			if (e.keyCode === 32) {
				return;
			}
			// Ensure that it is a number and stop the keypress for non-numeric input
			// Block: alphabets and special characters
			if ((e.shiftKey || e.keyCode < 48 || e.keyCode > 57) && (e.keyCode < 96 || e.keyCode > 105)) {
				e.preventDefault();
			}
		});

		cardNumberInput.addEventListener('input', function () {
			formatCardNumber(this);

			const cardNumber = this.value.replace(/\s/g, '');
			const currentBin = cardNumber.substring(0, Math.min(cardNumber.length, 8));

			// IMPORTANT: Only reset BIN validation flags when BIN prefix changes
			// Compare up to 8 digits to support both 6 and 8 digit BIN rules
			// This keeps the error visible while user completes the rest of the card number
			if (lastValidatedBin && !currentBin.startsWith(lastValidatedBin) && !lastValidatedBin.startsWith(currentBin)) {
				console.log('[BIN] BIN prefix changed — resetting state. Old:', lastValidatedBin, '| New:', currentBin);
				// User changed the BIN, reset validation
				isBinValidationFailed = false;
				isBinValidationPending = false;
				isBinValidationSuccess = false;
				isBinCheckComplete = false; // Reset BIN check flag when BIN changes
				lastValidatedBin = null;

				// Update card brand icon immediately on BIN change (shows detected scheme)
				updateCardBrandIcon(this.value, false);

				// Clear BIN validation error message when BIN changes
				clearBinRestrictionError();
			}

			updateButtonStates();

			// Clear previous timeout
			if (binValidationTimeout) {
				clearTimeout(binValidationTimeout);
			}

			// Validate BIN — fire immediately at the two BIN checkpoints (exactly
			// 6 digits and exactly 8 digits) instead of debouncing them.
			// Reason: a plain debounce resets on every keystroke, so a user typing
			// at normal speed blows through 6 -> 7 -> 8 digits inside the 800ms
			// window and the 6-digit check gets cancelled before it ever fires —
			// only the digit-length where typing paused gets checked.
			// Both the 6-digit (legacy) and 8-digit (Visa 2022+) BIN ranges need
			// their own check since a merchant can allow one and block the other.
			// validateBinWithAPI() already dedupes by BIN prefix and aborts any
			// stale in-flight request, so if 6 and 8 fire back-to-back the 8-digit
			// response (the more specific / latest one) is guaranteed to win the UI.
			if (cardNumber.length === 6 || cardNumber.length === 8) {
				validateBinWithAPI(this.value).then((result) => {
					if (result) {
						displayBinValidationError(result);
						updateButtonStates(); // Update button states after BIN validation completes
					}
				});
			} else if (cardNumber.length > 6) {
				// For any other length (7, or 9+ digits on longer card numbers),
				// keep debouncing — no need to hit the API on every keystroke.
				binValidationTimeout = setTimeout(async () => {
					const result = await validateBinWithAPI(this.value);
					if (result) {
						displayBinValidationError(result);
						updateButtonStates(); // Update button states after BIN validation completes
					}
				}, 800); // Wait 800ms after user stops typing
			} else {
				// Clear BIN validation error if card number is too short
				// Also hide card brand icon if less than 6 digits
				isBinCheckComplete = false; // Reset flag for cards less than 6 digits
				updateCardBrandIcon(this.value, false);
				const cardNumberError = document.getElementById('card-number-error');
				if (cardNumberError) {
					cardNumberError.style.display = 'none';
				}
				lastValidatedBin = null;
			}

			// Auto-focus to month when 16 digits are entered
			if (cardNumber.length === 16 && cardExpiryMonth) {
				cardExpiryMonth.focus();
			}
		});
		// Show validation error on blur
		cardNumberInput.addEventListener('blur', function () {
			// Validate BIN immediately on blur if not already validated
			const cardNumber = this.value.replace(/\s/g, '');
			if (cardNumber.length >= 6) {
				validateBinWithAPI(this.value).then((result) => {
					if (result) {
						displayBinValidationError(result);
						updateButtonStates(); // Update button states after BIN validation completes
					}
				});
			} else {
				// If card number is too short, just update button states
				updateButtonStates();
			}
		});
	}

	if (cardExpiryMonth) {
		// Disable copy / paste / cut for expiry month
		disableClipboardAndShortcuts(cardExpiryMonth);

		cardExpiryMonth.addEventListener('input', function () {
			// Only allow numbers - prevent alphabets
			this.value = this.value.replace(/[^0-9]/g, '');
			updateButtonStates();

			// Auto-focus to year when 2 digits are entered
			if (this.value.length === 2 && cardExpiryYear) {
				cardExpiryYear.focus();
			}
		});
		// Show validation error on blur
		cardExpiryMonth.addEventListener('blur', function () {
			updateButtonStates();
		});
	}

	if (cardExpiryYear) {
		// Disable copy / paste / cut for expiry year
		disableClipboardAndShortcuts(cardExpiryYear);

		cardExpiryYear.addEventListener('input', function () {
			// Only allow numbers - prevent alphabets
			this.value = this.value.replace(/[^0-9]/g, '');
			updateButtonStates();

			// Auto-focus to CVV when 2 digits are entered
			if (this.value.length === 2 && cardCvv) {
				cardCvv.focus();
			}
		});
		// Show validation error on blur
		cardExpiryYear.addEventListener('blur', function () {
			updateButtonStates();
		});
	}

	if (cardCvv) {
		// Disable copy / paste / cut for CVV
		disableClipboardAndShortcuts(cardCvv);

		cardCvv.addEventListener('input', function () {
			// Only allow numbers
			this.value = this.value.replace(/[^0-9]/g, '');
			updateButtonStates();

			// Auto-focus to card holder when 3 or 4 digits are entered
			if ((this.value.length === 3 || this.value.length === 4) && cardHolder) {
				cardHolder.focus();
			}
		});
		// Show validation error on blur
		cardCvv.addEventListener('blur', function () {
			updateButtonStates();
		});
	}

	if (cardHolder) {
		// Disable copy / paste / cut for card holder name
		disableClipboardAndShortcuts(cardHolder);

		cardHolder.addEventListener('input', function () {
			// Remove any numbers from the input
			this.value = this.value.replace(/[0-9]/g, '');
			updateButtonStates();
		});
		// Show validation error on blur
		cardHolder.addEventListener('blur', function () {
			updateButtonStates();
		});
	}

	// Initial button state check
	updateButtonStates();
});

// Payment method toggle functionality
function initializePaymentMethodToggle() {
	const paymentOption1 = document.getElementById('paymentOption1');
	const paymentOption2 = document.getElementById('paymentOption2');
	const paymentOption3 = document.getElementById('paymentOption3');
	const paymentOption4 = document.getElementById('paymentOption4');
	const section1 = document.getElementById('paymentSection1');
	const section2 = document.getElementById('paymentSection2');
	const section3 = document.getElementById('paymentSection3');
	const section4 = document.getElementById('paymentSection4');
	// Hide payment sections when switching back to option 1
	const paymentForm = document.querySelector('.payment-form');
	const cardInfo = document.querySelector('.card-info');
	const plusPointsToggle = document.querySelector('.plus-points-toggle');
	const pointsPayment = document.querySelector('.points-payment');
	const payButtonContainer = document.querySelector('.pay-button-container');
	const backToPaymentMethodsButton = document.querySelector('.back-to-payment-methods');

	if (!paymentOption1 || !paymentOption2 || !section1 || !section2) {
		return;
	}

	// Get Continue button for Payment Option 1
	const option1Button = section1.querySelector('.continue-button');

	// Add click handler for Payment Option 1 Continue button
	if (option1Button) {
		option1Button.addEventListener('click', function () {
			// Store which option was selected
			selectedPaymentOption = 'paymentOption1';

			// Update header text
			updateSubHeaderText('card-points', 'Pay with Card and Plus Points');

			// Show only the payment form
			const paymentForm = document.querySelector('.payment-form');
			const cardInfo = document.querySelector('.card-info');
			const plusPointsToggle = document.querySelector('.plus-points-toggle');
			const pointsPayment = document.querySelector('.points-payment');
			const payButtonContainer = document.querySelector('.pay-button-container');
			const paymentMethodSection = document.querySelector('.payment-method-section');
			const backToPaymentMethodsButton = document.querySelector('.back-to-payment-methods');
			const checkPointsBtn = document.getElementById('check-points-btn');
			const infoMessage = document.querySelector('.info-message');

			if (paymentForm) paymentForm.style.display = 'flex';
			if (cardInfo) cardInfo.style.display = 'none';
			if (plusPointsToggle) plusPointsToggle.style.display = 'none';
			if (pointsPayment) pointsPayment.style.display = 'none';
			if (payButtonContainer) payButtonContainer.style.display = 'block';
			if (paymentMethodSection) paymentMethodSection.style.display = 'none';
			if (backToPaymentMethodsButton) backToPaymentMethodsButton.style.display = 'flex';

			// Check if Check Points button should be shown for Option 1
			// Get payment data to determine if points are enabled
			const { order } = getPaymentData();
			const shouldShowCheckPoints = !(order?.additional_info?.is_point_conversion === false);

			// Show/hide Check Points button based on order configuration
			if (checkPointsBtn) {
				checkPointsBtn.style.display = shouldShowCheckPoints ? 'block' : 'none';
			}
			if (infoMessage) {
				infoMessage.style.display = shouldShowCheckPoints ? 'flex' : 'none';
			}

			// Update button states when showing form
			updateButtonStates();
		});
	} // Function to handle option 1 selection
	paymentOption1.addEventListener('change', function () {
		if (this.checked) {
			// Expand option 1
			const option1Container = section1.querySelector('.payment-option');
			const option1Description = section1.querySelectorAll('.option-description, .option-details');
			const option1Button = section1.querySelector('.continue-button');

			if (option1Container) option1Container.classList.add('selected');
			option1Description.forEach((desc) => (desc.style.display = 'block'));
			if (option1Button) option1Button.style.display = 'block';

			// Shrink option 2
			const option2Container = section2.querySelector('.payment-option');
			const option2Description = section2.querySelectorAll('.option-description, .option-details');
			const option2Button = section2.querySelector('.continue-button');

			if (option2Container) option2Container.classList.remove('selected');
			option2Description.forEach((desc) => (desc.style.display = 'none'));
			if (option2Button) option2Button.style.display = 'none';

			if (paymentForm) paymentForm.style.display = 'none';
			if (cardInfo) cardInfo.style.display = 'none';
			if (plusPointsToggle) plusPointsToggle.style.display = 'none';
			if (pointsPayment) pointsPayment.style.display = 'none';
			if (payButtonContainer) payButtonContainer.style.display = 'none';
			if (backToPaymentMethodsButton) backToPaymentMethodsButton.style.display = 'none';
		}
	}); // Function to handle option 2 selection
	paymentOption2.addEventListener('change', function () {
		if (this.checked) {
			// Expand option 2
			const option2Container = section2.querySelector('.payment-option');
			const option2Description = section2.querySelectorAll('.option-description, .option-details');
			const option2Button = section2.querySelector('.continue-button');

			if (option2Container) option2Container.classList.add('selected');
			option2Description.forEach((desc) => (desc.style.display = 'block'));
			if (option2Button) option2Button.style.display = 'block';

			// Shrink option 1
			const option1Container = section1.querySelector('.payment-option');
			const option1Description = section1.querySelectorAll('.option-description, .option-details');
			const option1Button = section1.querySelector('.continue-button');

			if (option1Container) option1Container.classList.remove('selected');
			option1Description.forEach((desc) => (desc.style.display = 'none'));
			if (option1Button) option1Button.style.display = 'none';
			const backToPaymentMethodsButton = document.querySelector('.back-to-payment-methods');

			if (paymentForm) paymentForm.style.display = 'none';
			if (cardInfo) cardInfo.style.display = 'none';
			if (plusPointsToggle) plusPointsToggle.style.display = 'none';
			if (pointsPayment) pointsPayment.style.display = 'none';
			if (backToPaymentMethodsButton) backToPaymentMethodsButton.style.display = 'none';
		}
	});

	// Function to handle option 3 selection (Pay with Card)
	if (paymentOption3) {
		paymentOption3.addEventListener('change', function () {
			if (this.checked) {
				// Expand option 3
				const option3Container = section3.querySelector('.payment-option');
				const option3Description = section3.querySelectorAll('.option-description, .option-details');
				const option3Button = section3.querySelector('.continue-button');

				if (option3Container) option3Container.classList.add('selected');
				option3Description.forEach((desc) => (desc.style.display = 'block'));
				if (option3Button) option3Button.style.display = 'block';

				// Shrink all other options
				[section1, section2, section4].forEach((section) => {
					if (section) {
						const container = section.querySelector('.payment-option');
						const description = section.querySelectorAll('.option-description, .option-details');
						const button = section.querySelector('.continue-button');

						if (container) container.classList.remove('selected');
						description.forEach((desc) => (desc.style.display = 'none'));
						if (button) button.style.display = 'none';
					}
				});

				// Hide payment sections
				const paymentForm = document.querySelector('.payment-form');
				const cardInfo = document.querySelector('.card-info');
				const plusPointsToggle = document.querySelector('.plus-points-toggle');
				const pointsPayment = document.querySelector('.points-payment');
				const payButtonContainer = document.querySelector('.pay-button-container');
				const backToPaymentMethodsButton = document.querySelector('.back-to-payment-methods');

				if (paymentForm) paymentForm.style.display = 'none';
				if (cardInfo) cardInfo.style.display = 'none';
				if (plusPointsToggle) plusPointsToggle.style.display = 'none';
				if (pointsPayment) pointsPayment.style.display = 'none';
				if (payButtonContainer) payButtonContainer.style.display = 'none';
				if (backToPaymentMethodsButton) backToPaymentMethodsButton.style.display = 'none';
			}
		});
	}

	// Function to handle option 4 selection (Pay with Plus Points)
	if (paymentOption4) {
		paymentOption4.addEventListener('change', function () {
			if (this.checked) {
				// Expand option 4
				const option4Container = section4.querySelector('.payment-option');
				const option4Description = section4.querySelectorAll('.option-description, .option-details');
				const option4Button = section4.querySelector('.continue-button');

				if (option4Container) option4Container.classList.add('selected');
				option4Description.forEach((desc) => (desc.style.display = 'block'));
				if (option4Button) option4Button.style.display = 'block';

				// Shrink all other options
				[section1, section2, section3].forEach((section) => {
					if (section) {
						const container = section.querySelector('.payment-option');
						const description = section.querySelectorAll('.option-description, .option-details');
						const button = section.querySelector('.continue-button');

						if (container) container.classList.remove('selected');
						description.forEach((desc) => (desc.style.display = 'none'));
						if (button) button.style.display = 'none';
					}
				});

				// Hide payment sections
				const paymentForm = document.querySelector('.payment-form');
				const cardInfo = document.querySelector('.card-info');
				const plusPointsToggle = document.querySelector('.plus-points-toggle');
				const pointsPayment = document.querySelector('.points-payment');
				const payButtonContainer = document.querySelector('.pay-button-container');
				const backToPaymentMethodsButton = document.querySelector('.back-to-payment-methods');

				if (paymentForm) paymentForm.style.display = 'none';
				if (cardInfo) cardInfo.style.display = 'none';
				if (plusPointsToggle) plusPointsToggle.style.display = 'none';
				if (pointsPayment) pointsPayment.style.display = 'none';
				if (payButtonContainer) payButtonContainer.style.display = 'none';
				if (backToPaymentMethodsButton) backToPaymentMethodsButton.style.display = 'none';
			}
		});
	}
}

// Initialize Continue button click handlers
function initializeContinueButtons() {
	// Get continue buttons from all payment sections
	const section2 = document.getElementById('paymentSection2');
	const section3 = document.getElementById('paymentSection3');
	const section4 = document.getElementById('paymentSection4');

	if (!section2) {
		console.warn('Payment Section 2 not found');
		return;
	}

	const continueButton2 = document.getElementById('emi-continue-btn');
	if (!continueButton2) {
		console.warn('Continue button for Payment Option 2 not found');
		return;
	}

	// Handler for Payment Option 2 (Easy Payment Plan)
	continueButton2.addEventListener('click', async function () {
		// Check if button is disabled before proceeding
		if (this.disabled) {
			return;
		}

		let selectedTabButton = document.querySelector('.tab-button.active');
		let selectedTabTitle = selectedTabButton
			? selectedTabButton.querySelector('.tab-title')?.textContent?.trim()
			: null;

		toggleLoader(true);

		// Store which option was selected
		selectedPaymentOption = 'paymentOption2';

		// Update header text
		updateSubHeaderText('easy-payment', 'Pay via Easy Payment Plan');

		const paymentMethodSection = document.querySelector('.payment-method-section');
		if (paymentMethodSection) {
			paymentMethodSection.style.display = 'none';
		}

		// Get the selected payment method
		const selectedOption = document.querySelector('input[name="paymentMethod"]:checked');
		if (!selectedOption) {
			toggleLoader(false);
			console.error('No payment method selected');
			return;
		}

		const paymentMethod = selectedOption.value;

		// Only proceed if Easy Payment Plan is selected
		if (paymentMethod !== 'easy-payment') {
			toggleLoader(false);
			return;
		}

		// Get payment data
		let { acquirer, order, merchant, balancePayload } = getPaymentData();

		if (paymentMethod === 'easy-payment') {
			acquirer = Array.isArray(acquirer) ? acquirer.find((a) => a.type === 'urbanledger.nonseamless') || {} : acquirer;
		} else {
			toggleLoader(false);
			return;
		}

		// Prepare the payload
		const payload = {
			order,
			merchant,
			acquirer,
			balancePayload,
			payment_method: paymentMethod,
			pay_type: paymentMethod === 'card-points' ? 'CARDS' : 'EASY_PAYMENT_PLAN',
			tabTitle: selectedTabTitle,
		};

		try {
			// Encrypt the payload
			const encryptedPayload = await cryptoUtils.encryptJSON(payload, { aud: CheckoutCrypto.AUD.PAYMENT_SEAMLESS, tid: String(order._id) });

			// Show loader if exists
			const loaderView = document.getElementById('loader-container');
			const checkoutContainer = document.getElementById('checkout-container');

			if (loaderView) {
				loaderView.classList.remove('hidden');
			}
			if (checkoutContainer) {
				checkoutContainer.style.display = 'none';
			}

			// GA4: payment checkout initiated (EPP flow)
			GA4.trackPaymentCheckoutClick({ outcome: 'initiated' });

			// 30-second timeout detection
			const controller = new AbortController();
			const timeoutId = setTimeout(() => {
				controller.abort();
			}, 30000);

			// Make the API call
			const response = await fetch(`/api/payment/seamless/${order._id}`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ payload: encryptedPayload }),
				signal: controller.signal,
			});
			clearTimeout(timeoutId);

			if (response.ok) {
				const result = await response.json();

				if (result.data && result.data.action_url) {
					//NOSONAR
					// GA4: EPP payment success
					GA4.trackPaymentCheckoutClick({ outcome: 'success' });
					toggleLoader(false);
					window.location.href = result.data.action_url;
				}
				toggleLoader(false);

				// Handle success response
				// You can add further logic here based on the response
			} else {
				const errorText = await response.text();
				console.error('API Error:', errorText);
				// GA4: API returned a non-ok response (EPP flow)
				GA4.trackPaymentCheckoutClick({ outcome: 'error', http_status: response.status });
				toggleLoader(false);
				// Hide loader and show error
				if (loaderView) {
					loaderView.classList.add('hidden');
				}
				if (checkoutContainer) {
					checkoutContainer.style.display = 'block';
				}
			}
		} catch (error) {
			toggleLoader(false);
			console.error('Error processing payment:', error);
			// GA4: payment network error (EPP flow)
			// Skip if this was an AbortError from the 30s timeout
			if (error.name !== 'AbortError') {
				GA4.trackPaymentCheckoutClick({ outcome: 'error', http_status: 0 });
			}

			// Hide loader and show error
			const loaderView = document.getElementById('loader-container');
			const checkoutContainer = document.getElementById('checkout-container');

			if (loaderView) {
				loaderView.classList.add('hidden');
			}
			if (checkoutContainer) {
				checkoutContainer.style.display = 'block';
			}
		}
	});

	// Handler for Payment Option 3 (Pay with Card - Simple card payment)
	if (section3) {
		const continueButton3 = section3.querySelector('.continue-button');
		if (continueButton3) {
			continueButton3.addEventListener('click', function () {
				// Store which option was selected
				selectedPaymentOption = 'paymentOption3';

				// Update header text
				updateSubHeaderText('card-only', 'Pay with Card');

				// Hide payment method selection
				const paymentMethodSection = document.querySelector('.payment-method-section');
				if (paymentMethodSection) {
					paymentMethodSection.style.display = 'none';
				}

				// Show payment form for simple card payment (NO balance fetching)
				const paymentForm = document.querySelector('.payment-form');
				const cardInfo = document.querySelector('.card-info');
				const plusPointsToggle = document.querySelector('.plus-points-toggle');
				const pointsPayment = document.querySelector('.points-payment');
				const payButtonContainer = document.querySelector('.pay-button-container');
				const backToPaymentMethodsButton = document.querySelector('.back-to-payment-methods');
				const checkPointsBtn = document.getElementById('check-points-btn');
				const infoMessage = document.querySelector('.info-message');

				if (paymentForm) paymentForm.style.display = 'flex';
				if (cardInfo) cardInfo.style.display = 'none';
				if (plusPointsToggle) plusPointsToggle.style.display = 'none';
				if (pointsPayment) pointsPayment.style.display = 'none';
				if (payButtonContainer) payButtonContainer.style.display = 'block';
				if (backToPaymentMethodsButton) backToPaymentMethodsButton.style.display = 'flex';
				// Hide Check Points button and info message for simple card payment
				if (checkPointsBtn) checkPointsBtn.style.display = 'none';
				if (infoMessage) infoMessage.style.display = 'none';

				// Update button states
				updateButtonStates();
			});
		}
	}

	// Handler for Payment Option 4 (Pay with Plus Points - Point-to-Point flow)
	if (section4) {
		const continueButton4 = section4.querySelector('.continue-button');
		if (continueButton4) {
			continueButton4.addEventListener('click', function () {
				// Store which option was selected
				selectedPaymentOption = 'paymentOption4';

				// Update header text
				updateSubHeaderText('points-only', 'Pay with Plus Points');

				// Hide payment method selection
				const paymentMethodSection = document.querySelector('.payment-method-section');
				if (paymentMethodSection) {
					paymentMethodSection.style.display = 'none';
				}

				// Show payment form to collect card details for balance fetch
				const paymentForm = document.querySelector('.payment-form');
				const cardInfo = document.querySelector('.card-info');
				const plusPointsToggle = document.querySelector('.plus-points-toggle');
				const pointsPayment = document.querySelector('.points-payment');
				const payButtonContainer = document.querySelector('.pay-button-container');
				const backToPaymentMethodsButton = document.querySelector('.back-to-payment-methods');
				const checkPointsBtn = document.getElementById('check-points-btn');

				// Show payment form to enter card details
				if (paymentForm) paymentForm.style.display = 'flex';
				if (cardInfo) cardInfo.style.display = 'none';
				// ALWAYS hide toggle in point-to-point flow (will be hidden after balance fetch too)
				if (plusPointsToggle) plusPointsToggle.style.display = 'none';
				if (pointsPayment) pointsPayment.style.display = 'none';
				// DON'T show pay button yet - will show after balance is fetched
				if (payButtonContainer) payButtonContainer.style.display = 'none';
				if (backToPaymentMethodsButton) backToPaymentMethodsButton.style.display = 'flex';
				// Show Check Points button for balance fetching
				if (checkPointsBtn) checkPointsBtn.style.display = 'block';

				// Update button states
				updateButtonStates();
			});
		}
	}
}

// Initialize Check Plus Points Balance button
// Store card details globally for edit functionality
let storedCardDetails = {
	cardNumber: '',
	expiryMonth: '',
	expiryYear: '',
	cvv: '',
	holderName: '',
};

// Track balance API call state and points usage
let balanceApiFetched = false;
let availablePoints = 0;
let pointBalance = 0;
let entityId = null;
let pointsMultiplier = 0;
let usedPoints = 0;
let isPointsToggleActive = false;
let selectedPaymentOption = null; // Track which payment option was selected before showing payment form

function initializeEditIcon() {
	const editIcon = document.querySelector('.card-info .edit-icon');
	if (!editIcon) {
		console.warn('Edit icon not found');
		return;
	}

	editIcon.addEventListener('click', function () {
		// Reset balance API state to allow re-checking points
		balanceApiFetched = false;

		// Reset toggle state
		const toggleSwitch = document.querySelector('.toggle-switch');
		if (toggleSwitch) {
			toggleSwitch.classList.remove('active');
		}
		isPointsToggleActive = false;
		usedPoints = 0;

		// Hide card info section and toggle
		const cardInfo = document.querySelector('.card-info');
		const plusPointsToggle = document.querySelector('.plus-points-toggle');
		const pointsPayment = document.querySelector('.points-payment');
		const paymentForm = document.querySelector('.payment-form');
		const payButtonContainer = document.querySelector('.pay-button-container');

		if (cardInfo) cardInfo.style.display = 'none';
		if (plusPointsToggle) plusPointsToggle.style.display = 'none';
		if (pointsPayment) pointsPayment.style.display = 'none';
		if (paymentForm) paymentForm.style.display = 'flex';

		// Hide pay button - it will be shown again after balance fetch
		if (payButtonContainer) payButtonContainer.style.display = 'none';

		// RESET Pay with BUTTON TEXT TO ORIGINAL ORDER AMOUNT
		const { order } = getPaymentData();
		const payButton = document.getElementById('final-pay-button');
		if (payButton && order) {
			const orderCurrency = order.currency || 'AED';
			const orderAmount = parseFloat(order.amount) || 0;
			payButton.innerHTML = `PAY WITH ${formatCurrencyDisplay(orderCurrency, orderAmount)}`;
		}

		// Clear all form fields to give user a fresh start
		clearCardFormFields();

		// Update button states after clearing - button should be disabled
		updateButtonStates();
	});
}

// Reusable handler for check points button click
async function handleCheckPointsButtonClick() {
	const checkPointsBtn = document.getElementById('check-points-btn');
	const cardNumberInput = document.getElementById('card-number');
	const cardExpiryMonth = document.getElementById('card-expiry-month');
	const cardExpiryYear = document.getElementById('card-expiry-year');
	const cardCvv = document.getElementById('card-cvv');
	const cardHolder = document.getElementById('card-holder');

	// Validate card details
	if (!cardNumberInput || !cardNumberInput.value.trim()) {
		return;
	}

	if (!cardExpiryMonth || !cardExpiryMonth.value.trim()) {
		return;
	}

	if (!cardExpiryYear || !cardExpiryYear.value.trim()) {
		return;
	}

	if (!cardCvv || !cardCvv.value.trim()) {
		return;
	}

	if (!cardHolder || !cardHolder.value.trim()) {
		return;
	}

	// Store card details for edit functionality
	storedCardDetails = {
		cardNumber: cardNumberInput.value,
		expiryMonth: cardExpiryMonth.value,
		expiryYear: cardExpiryYear.value,
		cvv: cardCvv.value,
		holderName: cardHolder.value,
	};

	// Get payment data
	const { balancePayload, merchant, order } = getPaymentData();
	// Prepare payload with card number
	let payloadData = { order, balancePayload, ...getOrderAuditIdentifiers(order) } || {};
	payloadData.cardnumber = cardNumberInput.value.replace(/\s/g, ''); // Remove spaces from card number

	try {
		// Encrypt the payload
		const encryptedPayload = await cryptoUtils.encryptJSON(payloadData, { aud: CheckoutCrypto.AUD.ENBD_BALANCE_INQUIRY, tid: String(order.trans_id || order.merchant_order_token || '') });

		// Final payload to send to server
		const finalPayload = {
			payload: encryptedPayload,
			...getOrderAuditIdentifiers(order),
		};

		// Disable button during API call
		if (checkPointsBtn) {
			checkPointsBtn.disabled = true;
			checkPointsBtn.textContent = 'CHECKING...';
		}

		// Make the API call
		const response = await fetch(`/api/ENBD/balance-inquiry/${order.trans_id || order.merchant_order_token || ''}`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				mid: merchant?.mid,
				password: merchant?.password,
			},
			body: JSON.stringify(finalPayload),
		});

		if (!response.ok) {
			throw new Error('Balance inquiry failed');
		}

		const data = await response.json();

		// Process the balance data (implementation continues in existing initializeCheckPointsButton)
		// Re-enable button
		if (checkPointsBtn) {
			checkPointsBtn.disabled = false;
			checkPointsBtn.textContent = 'CHECK PLUS POINTS BALANCE';
		}

		// The rest of the balance processing logic would go here
		// For now, just return success
		return data;
	} catch (error) {
		console.error('Error checking points balance:', error);

		// Re-enable button on error
		if (checkPointsBtn) {
			checkPointsBtn.disabled = false;
			checkPointsBtn.textContent = 'CHECK PLUS POINTS BALANCE';
		}

		throw error;
	}
}

function initializeCheckPointsButton() {
	const checkPointsBtn = document.getElementById('check-points-btn');
	const cardNumberInput = document.getElementById('card-number');
	const cardExpiryMonth = document.getElementById('card-expiry-month');
	const cardExpiryYear = document.getElementById('card-expiry-year');
	const cardCvv = document.getElementById('card-cvv');
	const cardHolder = document.getElementById('card-holder');

	if (!checkPointsBtn) {
		console.warn('Check points button not found');
		return;
	}

	checkPointsBtn.addEventListener('click', async function (e) {
		e.preventDefault();

		// Validate card details
		if (!cardNumberInput || !cardNumberInput.value.trim()) {
			return;
		}

		if (!cardExpiryMonth || !cardExpiryMonth.value.trim()) {
			return;
		}

		if (!cardExpiryYear || !cardExpiryYear.value.trim()) {
			return;
		}

		if (!cardCvv || !cardCvv.value.trim()) {
			return;
		}

		if (!cardHolder || !cardHolder.value.trim()) {
			return;
		}

		// Store card details for edit functionality
		storedCardDetails = {
			cardNumber: cardNumberInput.value,
			expiryMonth: cardExpiryMonth.value,
			expiryYear: cardExpiryYear.value,
			cvv: cardCvv.value,
			holderName: cardHolder.value,
		};

		// Get payment data
		const { balancePayload, merchant, order } = getPaymentData();

		// Prepare payload with card number
		let payloadData = { order, balancePayload, ...getOrderAuditIdentifiers(order) } || {};
		payloadData.cardnumber = cardNumberInput.value.replace(/\s/g, ''); // Remove spaces from card number

		try {
			// Encrypt the payload
			const encryptedPayload = await cryptoUtils.encryptJSON(payloadData, { aud: CheckoutCrypto.AUD.ENBD_BALANCE_INQUIRY, tid: String(order.trans_id || order.merchant_order_token || '') });

			// Final payload to send to server
			const finalPayload = {
				payload: encryptedPayload,
				...getOrderAuditIdentifiers(order),
			};

			// Disable button during API call
			checkPointsBtn.disabled = true;
			checkPointsBtn.textContent = 'CHECKING...';

			// Make the API call
			const response = await fetch(`/api/ENBD/balance-inquiry/${order.trans_id || order.merchant_order_token || ''}`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					mid: merchant?.mid,
					password: merchant?.password,
				},
				body: JSON.stringify(finalPayload),
			});

			if (response.ok) {
				const data = await response.json();

				// Get payment data for amount, currency, and merchant multiplier
				const { order, merchant } = getPaymentData();
				const currency = order && order.currency ? order.currency : 'AED';
				const totalAmount = order && order.amount ? order.amount : 2670;

				const cardInfo = document.querySelector('.card-info');
				const pointsAvailableEl = document.querySelector('.points-available');
				const cardNumberDisplay = document.querySelector('.card-number');
				const errorMessageEl = document.querySelector('.card-info .error-message');

				const hideCardError = () => {
					if (errorMessageEl) {
						errorMessageEl.style.display = 'none';
						errorMessageEl.textContent = '';
					}
				};

				// Extract balance data from API response
				// API returns balancevalues as an array, so we need to access the first element
				const balanceArray = data.balancevalues;

				// Validate that balancevalues is an array and has at least one element
				if (!Array.isArray(balanceArray) || balanceArray.length === 0) {
					console.error('Invalid balance data: balancevalues is not an array or is empty', balanceArray);

					// Hide payment form - user needs to retry with different card
					const paymentForm = document.querySelector('.payment-form');
					if (paymentForm) {
						paymentForm.style.display = 'none';
					}

					// Show card info with error message
					if (cardInfo) cardInfo.style.display = 'flex';
					if (cardNumberDisplay && cardNumberInput.value) {
						cardNumberDisplay.textContent = formatCardLabel(cardNumberInput.value);
					}
					// Hide points available display
					if (pointsAvailableEl) {
						pointsAvailableEl.style.display = 'none';
					}
					if (errorMessageEl) {
						errorMessageEl.style.display = 'block';
						errorMessageEl.textContent =
							'Unable to fetch Plus Points right now. Please retry or use a different Emirates NBD card.';
					}

					// Hide points-related sections
					const plusPointsToggle = document.querySelector('.plus-points-toggle');
					const pointsPayment = document.querySelector('.points-payment');
					if (plusPointsToggle) plusPointsToggle.style.display = 'none';
					if (pointsPayment) pointsPayment.style.display = 'none';

					// Reset payment button to show full order amount
					const finalPayButton = document.getElementById('final-pay-button');
					if (finalPayButton && order) {
						const displayCurrency = order.currency || 'AED';
						const displayAmount = order.amount || 0;
						finalPayButton.innerHTML = `Pay with ${formatCurrencyDisplay(displayCurrency, displayAmount)}`;
					}

					return;
				}

				// Get the first balance object from the array
				// const balance = { pointbalance: 122, entityid: '12345' }; // Mock balance for testing
				const balance = balanceArray[0];

				// Extract point balance with validation and store in global variable
				pointBalance = balance && balance.pointbalance ? Number(balance.pointbalance) : 0;
				entityId = balance && balance.entityid ? balance.entityid : null;

				// Set global state for balance API
				balanceApiFetched = true;

				// Use ratio from API response if available, otherwise fall back to order's conversion_ratio
				const orderConversionRatio = order?.additional_info?.point_conversion_details?.destination?.conversion_ratio
					? parseFloat(order.additional_info.point_conversion_details.destination.conversion_ratio)
					: null;
				pointsMultiplier = orderConversionRatio;

				// Use the conversion ratio for calculations
				const conversionRatio = orderConversionRatio;

				// Extract minimum and maximum points from order
				let minimumPointsRequired = order?.additional_info?.point_conversion_details?.source?.minimum_points_required
					? parseFloat(order.additional_info.point_conversion_details.source.minimum_points_required)
					: 0;

				const maximumPointsAllowed = order?.additional_info?.point_conversion_details?.source?.maximum_points_allowed
					? parseFloat(order.additional_info.point_conversion_details.source.maximum_points_allowed)
					: null;

				const incrementStepFromOrder = order?.additional_info?.point_conversion_details?.source?.incrementStep
					? parseFloat(order.additional_info.point_conversion_details.source.incrementStep)
					: 1;

				let incrementStep = parseFloat(incrementStepFromOrder);

				// Normalize order amount (minor/major units are handled elsewhere in UI)
				const orderAmount = order?.amount ? parseFloat(order.amount) : 0;

				// Ensure incrementStep is at least 1
				if (incrementStep <= 0) {
					incrementStep = 1;
				}

				// Check if this is point-to-point flow
				const isPointToPointFlow =
					order?.additional_info?.is_point_conversion === true &&
					order?.additional_info?.point_conversion_details?.source?.type === 'points' &&
					order?.additional_info?.point_conversion_details?.destination?.type === 'points';

				// EDGE CASE: Check if minimum points worth exceeds order amount (only for points-to-cash flow)
				// Example: minimumPointsRequired = 1, conversionRatio = 10, orderAmount = 1 AED
				// This means 1 point = 10 AED, but order is only 1 AED - can't use points
				let isMinimumPointsExceedingOrder = false;
				if (!isPointToPointFlow && minimumPointsRequired > 0 && conversionRatio > 0) {
					const minimumPointsWorth = minimumPointsRequired * conversionRatio;
					if (minimumPointsWorth > orderAmount) {
						// Minimum points worth more than order amount - disable points usage
						isMinimumPointsExceedingOrder = true;
						minimumPointsRequired = 0;
					}
				}

				// Calculate available points considering all constraints
				let calculatedMax;

				// If minimum points exceed order amount, disable points entirely
				if (isMinimumPointsExceedingOrder) {
					calculatedMax = 0;
					availablePoints = 0;
				} else if (isPointToPointFlow) {
					// Point→Point: cap by balance and optional maximum_points_allowed ONLY
					// No need to consider order.amount since there's no cash transaction
					calculatedMax = Math.floor(pointBalance);
					if (maximumPointsAllowed !== null && !isNaN(maximumPointsAllowed)) {
						calculatedMax = Math.min(calculatedMax, maximumPointsAllowed);
					}
				} else {
					// Points→Cash: cap by order amount (in points), optional maximum_points_allowed, and balance
					// Allow rounding UP to enable full redemption (e.g., 667 points for 1000 AED order)
					const orderAmountPoints = conversionRatio > 0 ? orderAmount / conversionRatio : 0;
					let hardCap = orderAmountPoints;
					if (maximumPointsAllowed !== null && !isNaN(maximumPointsAllowed)) {
						hardCap = Math.min(hardCap, maximumPointsAllowed);
					}
					calculatedMax = Math.min(pointBalance, hardCap);
				}

				// Align upper bound to valid step sequence anchored at minimum
				const capPoints = calculatedMax;
				let alignedMax;

				// Skip alignment if points are disabled due to edge case
				if (isMinimumPointsExceedingOrder) {
					alignedMax = 0;
				} else {
					// For points-to-cash flow, find max steps where worth doesn't exceed order
					// CRITICAL: Use Math.round to match display logic in updatePointsUI (line 1676)
					if (!isPointToPointFlow && conversionRatio > 0 && orderAmount > 0) {
						// Helper function to calculate worth using Math.round (matching display logic)
						const calculateWorthRounded = (points) => Math.round(points * conversionRatio * 100) / 100;
						// Helper function to calculate worth using Math.floor (more conservative)
						const calculateWorthFloored = (points) => Math.floor(points * conversionRatio * 100) / 100;

						// Start with the theoretical max steps based on cap
						let maxSteps = Math.floor((capPoints - minimumPointsRequired) / incrementStep);

						// TEMPORARY ROUND-UP LOGIC (configurable)
						if (CONFIG.useRoundUpLogic) {
							// Simple round-up logic with increment step alignment
							// Find exact points needed (ceiled), then align to step
							const exactPointsNeeded = orderAmount / conversionRatio;
							const pointsRoundedUp = Math.ceil(exactPointsNeeded * 100) / 100;

							// Align to increment step using integer arithmetic to avoid floating point errors
							// Convert all values to cents (hundredths) for integer math
							const pointsRoundedUpCents = Math.round(pointsRoundedUp * 100);
							const minCents = Math.round(minimumPointsRequired * 100);
							const stepCents = Math.round(incrementStep * 100);

							// Calculate steps needed using integer division
							const stepsNeeded = Math.ceil((pointsRoundedUpCents - minCents) / stepCents);
							const alignedPointsCents = minCents + stepsNeeded * stepCents;
							const alignedPoints = alignedPointsCents / 100;

							// Check if aligned points are within threshold and available
							const worthIfRoundedUp = calculateWorthRounded(alignedPoints);
							const overage = worthIfRoundedUp - orderAmount;

							// Check against pointBalance (not capPoints) to avoid being limited by smart rounding pre-calculations
							if (overage <= CONFIG.smartRoundingThreshold && alignedPoints <= pointBalance) {
								alignedMax = alignedPoints;
							} else {
								// Fallback to floored value if overage too large
								const testPoints = minimumPointsRequired + maxSteps * incrementStep;
								alignedMax = testPoints;
							}
						}
						// SMART ROUNDING LOGIC (default)
						else {
							// Binary search approach: use Math.round to find the exact point where worth exceeds order
							let testPoints = minimumPointsRequired + maxSteps * incrementStep;
							let testWorthRounded = calculateWorthRounded(testPoints);

							// Step back if rounded worth exceeds order amount
							while (testWorthRounded > orderAmount && maxSteps > 0) {
								maxSteps--;
								testPoints = minimumPointsRequired + maxSteps * incrementStep;
								testWorthRounded = calculateWorthRounded(testPoints);
							}

							// Now try stepping forward to see if we can fit one more step
							let nextSteps = maxSteps + 1;
							let nextPoints = minimumPointsRequired + nextSteps * incrementStep;
							let nextWorthRounded = calculateWorthRounded(nextPoints);
							let nextWorthFloored = calculateWorthFloored(nextPoints);

							// Smart rounding: Try to enable full redemption within threshold
							let useSmartRounding = false;
							if (CONFIG.allowSmartRounding && nextPoints <= pointBalance) {
								// Calculate both rounded and floored worth to make smart decision
								const currentWorthRounded = testWorthRounded;
								const currentRemaining = orderAmount - currentWorthRounded;
								// Use epsilon for floating point comparison (0.001 = 0.1 cents tolerance)
								const epsilon = 0.001;

								// Case 1: Next step with Math.round achieves exact full redemption
								// CRITICAL: Only apply if testWorth hasn't already achieved full redemption
								// When both testWorthRounded and nextWorthRounded equal orderAmount, prefer testPoints (lower value)
								if (nextWorthRounded === orderAmount && testWorthRounded < orderAmount - epsilon) {
									useSmartRounding = true;
								}
								// Case 2: Next step overshoots slightly, but within threshold
								// CRITICAL: Only apply if testWorth hasn't already achieved full redemption
								// Check testWorthRounded < orderAmount - epsilon to avoid floating point precision issues
								else if (nextWorthRounded > orderAmount && testWorthRounded < orderAmount - epsilon) {
									const overageRounded = nextWorthRounded - orderAmount;
									// Round to 4 decimal places to avoid floating point precision issues
									const overageRoundedPrecise = Math.round(overageRounded * 10000) / 10000;
									const currentRemainingPrecise = Math.round(currentRemaining * 10000) / 10000;

									// Allow if both overage and current remaining are negligible (within threshold)
									// This enables full redemption for cases like: 24.76 order with 33.01 or 33.02 points
									if (
										overageRoundedPrecise > 0 &&
										overageRoundedPrecise <= CONFIG.smartRoundingThreshold &&
										currentRemainingPrecise > 0 &&
										currentRemainingPrecise <= CONFIG.smartRoundingThreshold
									) {
										// Additional check: prefer the option that gets closest to full redemption
										// If floored worth of next points equals order amount, definitely use it
										if (
											nextWorthFloored <= orderAmount &&
											nextWorthFloored >= orderAmount - CONFIG.smartRoundingThreshold
										) {
											useSmartRounding = true;
										}
									}
								}
							}

							// Decide final max: use next step only if it provides better value
							// Use epsilon to determine if testWorthRounded already achieved full redemption
							const epsilon = 0.001;
							if (
								(nextWorthRounded <= orderAmount &&
									nextPoints <= capPoints &&
									testWorthRounded < orderAmount - epsilon) ||
								(useSmartRounding && nextPoints <= pointBalance)
							) {
								alignedMax = nextPoints;
							} else {
								alignedMax = testPoints;
							}
						}
					} else {
						// For point-to-point flow, just align normally
						const stepsAvailable = Math.floor((capPoints - minimumPointsRequired) / incrementStep);
						alignedMax = minimumPointsRequired + stepsAvailable * incrementStep;
					}
				}
				calculatedMax = Math.max(minimumPointsRequired, alignedMax);
				availablePoints = calculatedMax;

				// Check if we're in tab 1 (points-only)
				const selectedOption = document.querySelector('input[name="paymentMethod"]:checked');
				const isPointsOnlyTab = selectedOption && selectedOption.value === 'points-only';

				// For tab 1: Calculate dynamic points needed for full redemption
				// Example: order=25, ratio=0.75 → 25/0.75 = 33.33... → 33.34 (if useRoundUpLogic) or 33.33 (if not)
				let pointsNeededForFullRedemption = minimumPointsRequired;
				if (isPointsOnlyTab && orderAmount > 0 && conversionRatio > 0) {
					const exactPointsNeeded = (orderAmount / conversionRatio) * 100;
					pointsNeededForFullRedemption = CONFIG.useRoundUpLogic
						? Math.ceil(exactPointsNeeded) / 100
						: Math.floor(exactPointsNeeded) / 100;
				}

				// Check if user has insufficient points
				// For tab 1: Compare against calculated points needed for full redemption
				// For other tabs: Use minimumPointsRequired
				const hasInsufficientPoints = isPointsOnlyTab
					? pointBalance < pointsNeededForFullRedemption
					: pointBalance < minimumPointsRequired || pointBalance < 1 || Math.floor(pointBalance) < 1;

				// Update card info section
				if (cardInfo) {
					cardInfo.style.display = 'flex';

					// Update points available - use availablePoints (floored integer) for display
					if (pointsAvailableEl) {
						if (hasInsufficientPoints) {
							pointsAvailableEl.style.display = 'none';
						} else {
							pointsAvailableEl.style.display = 'block';
							pointsAvailableEl.textContent = `${Number(pointBalance.toFixed(2))} Plus Points available`;
						}
					}

					// Update card number display with detected scheme + last 4
					if (cardNumberDisplay && cardNumberInput.value) {
						cardNumberDisplay.textContent = formatCardLabel(cardNumberInput.value);
					}

					// Show error for insufficient points
					if (hasInsufficientPoints && errorMessageEl) {
						errorMessageEl.style.display = 'block';
						const pointText = pointsNeededForFullRedemption <= 1 ? 'point' : 'points';
						errorMessageEl.textContent = `Insufficient Plus Points. You need at least ${pointsNeededForFullRedemption.toLocaleString()} ${pointText} to proceed.`;
					} else {
						hideCardError();
					}
				}

				// Update slider with actual point balance (use integer availablePoints)
				// Only update slider if user has sufficient points
				if (!hasInsufficientPoints) {
					const slider = document.getElementById('pointsSlider');
					if (slider) {
						// Set slider bounds
						slider.setAttribute('min', String(minimumPointsRequired));
						slider.setAttribute('max', String(availablePoints));

						// CRITICAL: Set step="any" to disable HTML5's built-in stepping
						// HTML5 steps from 0, NOT from min. So step="1" with min="1.77" would snap to: 0,1,2,3...
						// With step="any", we get free movement and handle snapping in handleSliderInput()
						slider.setAttribute('step', 'any');

						// Store the actual increment step from config in data attribute
						slider.setAttribute('data-increment-step', String(incrementStep));

						// Store other data for calculations
						slider.setAttribute('data-conversion-rate', String(conversionRatio));
						slider.setAttribute('data-total-amount', String(totalAmount));
						slider.setAttribute('data-min-display', String(minimumPointsRequired));

						// Set initial value to maximum available points
						slider.value = String(availablePoints);

						// Update slider labels
						const minLabel = document.getElementById('slider-min-label');
						const maxLabel = document.getElementById('slider-max-label');
						if (minLabel) {
							minLabel.textContent = formatPoints(minimumPointsRequired);
						}
						if (maxLabel) {
							maxLabel.textContent = formatPoints(availablePoints);
						}
					}
				}

				// Initialize points display with full points
				// Only update points display if user has sufficient points
				const pointsUsed = document.getElementById('points-used');
				const pointsWorthDisplay = document.getElementById('points-worth-display');
				const remainingAmount = document.getElementById('remaining-amount');
				const finalPayButton = document.getElementById('final-pay-button');

				if (!hasInsufficientPoints) {
					if (pointsUsed) {
						pointsUsed.setAttribute('min', String(minimumPointsRequired));
						pointsUsed.setAttribute('max', String(availablePoints));
						pointsUsed.setAttribute('step', String(incrementStep));
						pointsUsed.setAttribute('data-increment-step', String(incrementStep));
						pointsUsed.dataset.minValue = String(minimumPointsRequired);
						pointsUsed.value = availablePoints; // Set to max points
						pointsUsed.min = String(minimumPointsRequired);
						pointsUsed.max = String(availablePoints);
					}

					// Calculate worth and round to 2 decimal places for currency precision
					// e.g., 14.97 * 0.83 = 12.4251 should be 12.43
					const worthAmount = Math.round(availablePoints * conversionRatio * 100) / 100;
					let remainingToPay = '0.00';
					if (isPointToPointFlow) {
						// Point-to-Point: Show how many points will be received
						// If availablePoints * conversion_ratio = 247.5, floor to 247 Supercoins
						// This shows how many destination points will be received
						remainingToPay = Math.floor(parseFloat(worthAmount)).toString();
					} else {
						// Points-to-Cash: Show order amount minus points worth
						remainingToPay = (totalAmount - parseFloat(worthAmount)).toFixed(2);

						// Ensure minimum payment is 1
						if (parseFloat(remainingToPay) <= 0) {
							remainingToPay = '1.00';
						}
					}

					// Get destination currency for display
					const destinationCurrency =
						order?.additional_info?.point_conversion_details?.destination?.currency || currency;
					const displayCurrency = isPointToPointFlow ? destinationCurrency : currency;

					// Update points payment section button
					if (pointsWorthDisplay) {
						if (isPointToPointFlow) {
							// For point-to-point, show "Converts to X Supercoins"
							const convertedPoints = Math.floor(worthAmount);
							pointsWorthDisplay.textContent = `Converts to ${convertedPoints.toLocaleString()} ${displayCurrency}`;
						} else {
							pointsWorthDisplay.innerHTML = `Worth of ${displayCurrency === 'AED' ? '<span class="aed"></span>' : displayCurrency + ' '}${parseFloat(worthAmount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
						}
					}
					if (remainingAmount) {
						// For point-to-point, display as integer (no decimals)
						// For point-to-cash, display with 2 decimal places
						if (isPointToPointFlow) {
							remainingAmount.textContent = parseFloat(remainingToPay).toLocaleString('en-US', {
								minimumFractionDigits: 0,
								maximumFractionDigits: 0,
							});
						} else {
							remainingAmount.textContent = parseFloat(remainingToPay).toLocaleString('en-US', {
								minimumFractionDigits: 2,
								maximumFractionDigits: 2,
							});
						}
					}

					// Synchronized dynamic font sizing for both left and right boxes
					// Calculate max length between points used and remaining amount
					if (pointsUsed && remainingAmount) {
						const pointsTextLength = pointsUsed.value.toString().length;
						const remainingTextLength = remainingAmount.textContent.length;
						const maxLength = Math.max(pointsTextLength, remainingTextLength);

						// Determine font size based on the longest value
						let syncedFontSize = 32; // Default font size (--typography-title-large)
						if (maxLength > 14) {
							syncedFontSize = 14;
						} else if (maxLength > 11) {
							syncedFontSize = 18;
						} else if (maxLength > 9) {
							syncedFontSize = 22;
						} else if (maxLength > 7) {
							syncedFontSize = 26;
						}

						// Apply the same font size to both boxes for visual consistency
						pointsUsed.style.fontSize = `${syncedFontSize}px`;
						remainingAmount.style.fontSize = `${syncedFontSize}px`;
					}
					if (finalPayButton) {
						if (isPointToPointFlow) {
							// Point-to-Point: Show REDEEM button with source name
							const sourceCurrency =
								order?.additional_info?.point_conversion_details?.source?.currency?.toUpperCase() || 'PLUS POINTS';
							finalPayButton.textContent = `REDEEM ${formatPoints(availablePoints)} ${sourceCurrency}`;
						} else {
							// Points-to-Cash: Show Pay with button
							finalPayButton.innerHTML = `Pay with ${formatCurrencyDisplay(displayCurrency, remainingToPay)}`;
						}
					}
				}

				// Check if we're in option 1 (points-only) flow
				const selectedPaymentOption = document.querySelector('input[name="paymentMethod"]:checked');
				const isPointsOnlyOption = selectedPaymentOption && selectedPaymentOption.value === 'points-only';

				// Hide payment form
				const paymentForm = document.querySelector('.payment-form');
				if (paymentForm) {
					paymentForm.style.display = 'none';
				}

				// Show plus points toggle and activate it by default
				const plusPointsToggle = document.querySelector('.plus-points-toggle');
				const toggleSwitch = document.querySelector('.toggle-switch');
				const pointsPaymentSection = document.querySelector('.points-payment');
				const pointsInnerRow = document.querySelector('.points-payment .points-innerrow');
				const sliderSection = document.querySelector('.points-payment .slidersection');

				// Handle insufficient points scenario
				if (hasInsufficientPoints) {
					// Hide toggle and points payment section when insufficient points
					if (plusPointsToggle) plusPointsToggle.style.display = 'none';
					if (pointsPaymentSection) pointsPaymentSection.style.display = 'none';

					// For Point-to-Point flow: HIDE pay button (user cannot proceed)
					// For Point-to-Cash flow: SHOW pay button (user can pay with card only)
					// For Points-Only option: HIDE pay button (user cannot proceed)
					const payButtonContainer = document.querySelector('.pay-button-container');
					if (isPointToPointFlow || isPointsOnlyOption) {
						// Point-to-Point or Points-Only with insufficient points: Hide pay button
						if (payButtonContainer) payButtonContainer.style.display = 'none';
					} else {
						// Point-to-Cash with insufficient points: Show pay button for card payment
						if (payButtonContainer) payButtonContainer.style.display = 'block';
						if (finalPayButton) {
							finalPayButton.innerHTML = `PAY WITH ${formatCurrencyDisplay(currency, totalAmount)}`;
						}
					}

					// Disable toggle state
					isPointsToggleActive = false;
					if (toggleSwitch) {
						toggleSwitch.classList.remove('active');
					}
				} else {
					// Sufficient points available
					// For option 1 (points-only): Hide toggle, hide slider, show pay button and payment-info
					if (isPointsOnlyOption) {
						// Hide toggle
						if (plusPointsToggle) plusPointsToggle.style.display = 'none';

						// Show points-payment section but hide inner content (keep only payment-info visible)
						if (pointsPaymentSection) {
							pointsPaymentSection.style.display = 'block';
						}

						// Hide points inner row (points slider and split view)
						if (pointsInnerRow) pointsInnerRow.style.display = 'none';
						if (sliderSection) sliderSection.style.display = 'none';

						// Always show payment-info message for points-only option
						const paymentInfo = document.querySelector('.payment-info');
						if (paymentInfo) paymentInfo.style.display = 'flex';

						// Update payment info title for points-only option
						const paymentInfoTitle = document.getElementById('payment-info-title');
						if (paymentInfoTitle) paymentInfoTitle.textContent = "You're using Plus Points.";

						// CRITICAL: Show payment-info-points-only message (always visible for points-only)
						const paymentInfoPointsOnly = document.querySelector('.payment-info .info-description');
						if (paymentInfoPointsOnly) paymentInfoPointsOnly.style.display = 'block';

						// Activate toggle state internally for payment processing
						isPointsToggleActive = true;
						if (toggleSwitch) toggleSwitch.classList.add('active');

						// Calculate points redemption - supporting decimals up to 2 places
						const actualPointsAvailable = parseFloat(pointBalance.toFixed(2));
						const exactPointsNeeded = totalAmount / conversionRatio;

						// Helper to calculate worth using Math.round (matching display logic)
						const calculateWorthRounded = (points) => Math.round(points * conversionRatio * 100) / 100;

						let pointsToUse;

						// TEMPORARY ROUND-UP LOGIC (configurable)
						if (CONFIG.useRoundUpLogic) {
							// Simple round-up logic: ceil exact points to 2 decimals
							// Check if rounded-up points are within threshold
							const pointsRoundedUp = Math.ceil(exactPointsNeeded * 100) / 100;
							const worthIfRoundedUp = calculateWorthRounded(pointsRoundedUp);
							const overage = worthIfRoundedUp - totalAmount;

							// Use rounded-up points if within threshold and available
							if (overage <= CONFIG.smartRoundingThreshold && pointsRoundedUp <= actualPointsAvailable) {
								pointsToUse = pointsRoundedUp;
							} else {
								// Fallback to floored value if overage too large
								pointsToUse = Math.floor(exactPointsNeeded * 100) / 100;
							}
						}
						// SMART ROUNDING LOGIC (default)
						else {
							// Start with exact points needed, rounded down to 2 decimals
							let testPoints = Math.floor(exactPointsNeeded * 100) / 100;
							let testWorth = calculateWorthRounded(testPoints);

							// Step back if rounded worth exceeds order amount (shouldn't happen with floor, but safety check)
							while (testWorth > totalAmount && testPoints > 0) {
								testPoints = Math.round((testPoints - 0.01) * 100) / 100;
								testWorth = calculateWorthRounded(testPoints);
							}

							// Now try stepping forward by 0.01 to see if we can fit more points
							let nextPoints = Math.round((testPoints + 0.01) * 100) / 100;
							let nextWorth = calculateWorthRounded(nextPoints);

							// Smart rounding: Try to enable full redemption within threshold
							let useSmartRounding = false;
							if (CONFIG.allowSmartRounding && nextPoints <= actualPointsAvailable) {
								const currentRemaining = totalAmount - testWorth;
								// Use epsilon for floating point comparison (0.001 = 0.1 cents tolerance)
								const epsilon = 0.001;

								// Case 1: Next step achieves exact full redemption
								// CRITICAL: Only apply if testWorth hasn't already achieved full redemption
								// When both testWorth and nextWorth equal totalAmount, prefer testPoints (lower value)
								if (nextWorth === totalAmount && testWorth < totalAmount - epsilon) {
									useSmartRounding = true;
								}
								// Case 2: Next step overshoots slightly, but within threshold
								// CRITICAL: Only apply if testWorth hasn't already achieved full redemption
								// Check testWorth < totalAmount - epsilon to avoid floating point precision issues
								else if (nextWorth > totalAmount && testWorth < totalAmount - epsilon) {
									const overage = nextWorth - totalAmount;
									const overagePrecise = Math.round(overage * 10000) / 10000;
									const currentRemainingPrecise = Math.round(currentRemaining * 10000) / 10000;

									// Allow if both overage and current remaining are within threshold
									if (
										overagePrecise > 0 &&
										overagePrecise <= CONFIG.smartRoundingThreshold &&
										currentRemainingPrecise > 0 &&
										currentRemainingPrecise <= CONFIG.smartRoundingThreshold
									) {
										useSmartRounding = true;
									}
								}
							}

							// Decide final points: use next step only if it provides better value
							// Use epsilon to determine if testWorth already achieved full redemption
							const epsilon = 0.001;
							if (
								(nextWorth <= totalAmount &&
									nextPoints <= actualPointsAvailable &&
									testWorth < totalAmount - epsilon) ||
								(useSmartRounding && nextPoints <= actualPointsAvailable)
							) {
								pointsToUse = nextPoints;
							} else {
								pointsToUse = testPoints;
							}
						}

						// Final cap at available points
						pointsToUse = Math.min(pointsToUse, actualPointsAvailable);
						pointsToUse = parseFloat(pointsToUse.toFixed(2));

						// Calculate final worth amount - round to 2 decimal places for currency precision
						// e.g., 14.97 * 0.83 = 12.4251 should be 12.43
						let worthAmount = Math.round(pointsToUse * conversionRatio * 100) / 100;
						const remainingCash = Math.max(0, totalAmount - worthAmount).toFixed(2);
						const isFullRedemption = parseFloat(remainingCash) < 0.01;

						// Show pay button container
						const payButtonContainer = document.querySelector('.pay-button-container');
						if (payButtonContainer) payButtonContainer.style.display = 'block';

						// Update pay button text - always show breakdown format
						if (finalPayButton) {
							if (isFullRedemption) {
								finalPayButton.textContent = `Pay with ${formatPoints(pointsToUse)} ${order?.additional_info?.point_conversion_details?.source?.currency || 'Plus Points'}`;
							} else {
								// Always show "X Points and Y Currency" format (matching hybrid option behavior)
								finalPayButton.innerHTML = `Pay with ${formatPoints(pointsToUse)} ${order?.additional_info?.point_conversion_details?.source?.currency || 'Plus Points'} and ${formatCurrencyDisplay(currency, remainingCash)}`;
							}
						}

						// Store points to use for payment processing
						usedPoints = pointsToUse;
					} else if (isPointToPointFlow) {
						// Point-to-Point Flow: HIDE toggle but keep state active
						if (plusPointsToggle) {
							plusPointsToggle.style.display = 'none';
							if (pointsInnerRow) pointsInnerRow.style.display = 'flex';
							if (sliderSection) sliderSection.style.display = 'flex';
						}
						// Set toggle to ON (active) by default and show points payment section
						if (toggleSwitch) {
							toggleSwitch.classList.add('active');
						}
						if (pointsPaymentSection) {
							pointsPaymentSection.style.display = 'block';
							pointsPaymentSection.style.opacity = '1';
							pointsPaymentSection.style.transform = 'translateY(0)';
						}

						// Set the toggle state to active
						isPointsToggleActive = true;

						// Show pay button container after balance is fetched
						const payButtonContainer = document.querySelector('.pay-button-container');
						if (payButtonContainer) {
							payButtonContainer.style.display = 'block';
						}
					} else {
						// Regular Flow (Card + Points): Show toggle
						if (plusPointsToggle) {
							plusPointsToggle.style.display = 'flex';
						}
						if (pointsInnerRow) pointsInnerRow.style.display = 'flex';
						if (sliderSection) sliderSection.style.display = 'flex';

						// Update payment info title for hybrid option
						const paymentInfoTitle = document.getElementById('payment-info-title');
						if (paymentInfoTitle)
							paymentInfoTitle.textContent =
								'You are transferring your Emirates NBD Plus Points to the selected partner loyalty program.';

						// Set toggle to ON (active) by default and show points payment section
						if (toggleSwitch) {
							toggleSwitch.classList.add('active');
						}
						if (pointsPaymentSection) {
							pointsPaymentSection.style.display = 'block';
							pointsPaymentSection.style.opacity = '1';
							pointsPaymentSection.style.transform = 'translateY(0)';
						}

						// Set the toggle state to active
						isPointsToggleActive = true;

						// Show pay button container after balance is fetched
						const payButtonContainer = document.querySelector('.pay-button-container');
						if (payButtonContainer) {
							payButtonContainer.style.display = 'block';
						}

						// For Card + Points option: Update pay button text based on full or partial redemption
						// Calculate points needed for full redemption (integers only for tab 3)
						const pointsNeededForFullRedemption = Math.ceil(totalAmount / conversionRatio);

						// Use available points (step-rounded for slider)
						let pointsToUse;
						let isFullRedemption;

						if (availablePoints >= pointsNeededForFullRedemption) {
							// User has enough points - use only what's needed
							pointsToUse = pointsNeededForFullRedemption;
							isFullRedemption = true;
						} else {
							// User has less points - use all available
							pointsToUse = availablePoints;
							isFullRedemption = false;
						}

						// Calculate worth and remaining cash - round to 2 decimal places for currency precision
						// e.g., 14.97 * 0.83 = 12.4251 should be 12.43
						const worthAmount = Math.round(pointsToUse * conversionRatio * 100) / 100;
						const remainingCash = (totalAmount - worthAmount).toFixed(2);

						// Update pay button text
						if (finalPayButton) {
							if (isFullRedemption) {
								// Full redemption: "Pay with X Plus Points"
								finalPayButton.textContent = `Pay with ${pointsToUse.toLocaleString()} ${order?.additional_info?.point_conversion_details?.source?.currency || 'Plus Points'}`;
							} else {
								// Partial redemption: "Pay with X Plus Points and AED Y"
								finalPayButton.innerHTML = `Pay with ${pointsToUse.toLocaleString()} ${order?.additional_info?.point_conversion_details?.source?.currency || 'Plus Points'} and ${formatCurrencyDisplay(currency, remainingCash)}`;
							}
						}

						// Set used points
						usedPoints = pointsToUse;
					}
				}

				// Re-initialize slider with new values (force update to remove old listeners)
				// Only initialize slider if user has sufficient points AND not in points-only option
				if (!hasInsufficientPoints && !isPointsOnlyOption) {
					initializeSlider(true);
					// Note: updatePointsUI inside initializeSlider will set the correct progress
				}

				// Update button states after fetching balance
				updateButtonStates();
			} else {
				const errorText = await response.text();
				console.error('API Error Response:', errorText);

				const cardInfo = document.querySelector('.card-info');
				const cardNumberDisplay = document.querySelector('.card-number');
				const pointsAvailableEl = document.querySelector('.points-available');
				const errorMessageEl = document.querySelector('.card-info .error-message');
				const paymentForm = document.querySelector('.payment-form');
				const plusPointsToggle = document.querySelector('.plus-points-toggle');
				const pointsPayment = document.querySelector('.points-payment');

				// Hide payment form - user needs to retry with different card
				if (paymentForm) {
					paymentForm.style.display = 'none';
				}

				// Hide points-related sections
				if (plusPointsToggle) plusPointsToggle.style.display = 'none';
				if (pointsPayment) pointsPayment.style.display = 'none';

				// Show card info with error message
				if (cardInfo) {
					cardInfo.style.display = 'flex';
				}
				if (cardNumberDisplay && cardNumberInput.value) {
					cardNumberDisplay.textContent = formatCardLabel(cardNumberInput.value);
				}
				// Hide points available display
				if (pointsAvailableEl) {
					pointsAvailableEl.style.display = 'none';
				}
				if (errorMessageEl) {
					errorMessageEl.style.display = 'block';
					errorMessageEl.textContent =
						'Unable to fetch Plus Points right now. Please retry or use a different Emirates NBD card.';
				}

				// Reset payment button to show full order amount
				const finalPayButton = document.getElementById('final-pay-button');
				const { order } = getPaymentData();
				if (finalPayButton && order) {
					const displayCurrency = order.currency || 'AED';
					const displayAmount = order.amount || 0;
					finalPayButton.innerHTML = `Pay with ${formatCurrencyDisplay(displayCurrency, displayAmount)}`;
				}
			}
		} catch (error) {
			console.error('Error fetching balance:', error);

			const cardInfo = document.querySelector('.card-info');
			const cardNumberDisplay = document.querySelector('.card-number');
			const pointsAvailableEl = document.querySelector('.points-available');
			const errorMessageEl = document.querySelector('.card-info .error-message');
			const paymentForm = document.querySelector('.payment-form');
			const plusPointsToggle = document.querySelector('.plus-points-toggle');
			const pointsPayment = document.querySelector('.points-payment');

			// Hide payment form - user needs to retry with different card
			if (paymentForm) {
				paymentForm.style.display = 'none';
			}

			// Hide points-related sections
			if (plusPointsToggle) plusPointsToggle.style.display = 'none';
			if (pointsPayment) pointsPayment.style.display = 'none';

			// Show card info with error message
			if (cardInfo) {
				cardInfo.style.display = 'flex';
			}
			if (cardNumberDisplay && cardNumberInput.value) {
				cardNumberDisplay.textContent = formatCardLabel(cardNumberInput.value);
			}
			// Hide points available display
			if (pointsAvailableEl) {
				pointsAvailableEl.style.display = 'none';
			}
			if (errorMessageEl) {
				errorMessageEl.style.display = 'block';
				errorMessageEl.textContent =
					'Unable to fetch Plus Points right now. Please retry or use a different Emirates NBD card.';
			}

			// Reset payment button to show full order amount
			const finalPayButton = document.getElementById('final-pay-button');
			const { order } = getPaymentData();
			if (finalPayButton && order) {
				const displayCurrency = order.currency || 'AED';
				const displayAmount = order.amount || 0;
				finalPayButton.innerHTML = `Pay with ${formatCurrencyDisplay(displayCurrency, displayAmount)}`;
			}
		} finally {
			// Re-enable button
			checkPointsBtn.disabled = false;
			checkPointsBtn.textContent = 'CHECK PLUS POINTS BALANCE';
		}
	});
}

// Initialize Payment Button Handler
function initializePaymentButton() {
	const payButton = document.getElementById('final-pay-button');
	if (!payButton) {
		console.warn('Payment button not found');
		return;
	}

	payButton.addEventListener('click', async function (e) {
		e.preventDefault();

		// GA4: payment checkout initiated
		GA4.trackPaymentCheckoutClick({ outcome: 'initiated' });

		// Get payment data
		let { acquirer, order, merchant } = getPaymentData();

		acquirer = Array.isArray(acquirer) ? acquirer.find((a) => a.type === 'ngenius.seamless') || {} : acquirer;

		if (!order || !order._id) {
			return;
		}

		// Get card details from form inputs
		const cardNumberInput = document.getElementById('card-number');
		const cardExpiryMonth = document.getElementById('card-expiry-month');
		const cardExpiryYear = document.getElementById('card-expiry-year');
		const cardCvv = document.getElementById('card-cvv');
		const cardHolder = document.getElementById('card-holder');

		// If storedCardDetails is empty, populate it from form inputs
		if (!storedCardDetails.cardNumber || !storedCardDetails.holderName) {
			// Validate form inputs
			if (!cardNumberInput || !cardNumberInput.value.trim()) {
				return;
			}
			if (!cardExpiryMonth || !cardExpiryMonth.value.trim()) {
				return;
			}
			if (!cardExpiryYear || !cardExpiryYear.value.trim()) {
				return;
			}
			if (!cardCvv || !cardCvv.value.trim()) {
				return;
			}
			if (!cardHolder || !cardHolder.value.trim()) {
				return;
			}

			// Store card details from form
			storedCardDetails = {
				cardNumber: cardNumberInput.value,
				expiryMonth: cardExpiryMonth.value,
				expiryYear: cardExpiryYear.value,
				cvv: cardCvv.value,
				holderName: cardHolder.value,
			};
		}

		// Validate BIN before processing payment (only for Pay with Card section)
		const cardNumber = storedCardDetails.cardNumber.replace(/\s/g, '');
		if (cardNumber && cardNumber.length >= 6) {
			try {
				const binValidationResult = await validateBinWithAPI(storedCardDetails.cardNumber);
				if (binValidationResult && binValidationResult.success && binValidationResult.data) {
					// Check if validation failed
					if (binValidationResult.data.isValid === false) {
						displayBinValidationError(binValidationResult);
						return; // Stop payment processing
					}
				}
			} catch (error) {
				console.error('BIN validation error during payment:', error);
				// Continue with payment even if validation API fails
			}
		}

		try {
			// Prepare base payload
			const cardExpiry = `${storedCardDetails.expiryMonth} / ${storedCardDetails.expiryYear}`;

			// Get the amount displayed in the UI
			const remainingAmountElement = document.getElementById('remaining-amount');
			const uiDisplayAmount = remainingAmountElement
				? parseFloat(remainingAmountElement.textContent) || order.amount
				: order.amount;

			// Check if this is point-to-point flow
			const isPointToPointFlow =
				order?.additional_info?.is_point_conversion === true &&
				order?.additional_info?.point_conversion_details?.source?.type === 'points' &&
				order?.additional_info?.point_conversion_details?.destination?.type === 'points';

			// Check if this is points-to-cash flow
			const isPointsToCashFlow =
				order?.additional_info?.is_point_conversion === true &&
				order?.additional_info?.point_conversion_details?.source?.type === 'points' &&
				order?.additional_info?.point_conversion_details?.destination?.type?.includes('points');

			// Determine pointType based on flow and conditions
			let pointType = 'cash'; // Default to cash

			if (order?.additional_info?.is_point_conversion === false) {
				// Case 1: is_point_conversion is false → always cash
				pointType = 'cash';
			} else if (isPointToPointFlow) {
				// Case 2: Point-to-Point flow → always points
				pointType = 'points';
			} else if (isPointsToCashFlow && isPointsToggleActive && usedPoints > 0) {
				// Case 3: Points-to-Cash flow with toggle ON and points being used → points
				pointType = 'points';
			} else {
				// Case 4: All other cases → cash
				pointType = 'cash';
			}

			// Get the selected tab title
			let selectedTabButton = document.querySelector('.tab-button.active');
			let selectedTabTitle = selectedTabButton
				? selectedTabButton.querySelector('.tab-title')?.textContent?.trim()
				: null;

			let payloadData = {
				order: order,
				merchant: merchant,
				acquirer: acquirer,
				payType: 'CARDS',
				saveCard: false,
				cardNumber: cardNumber,
				cardExpiry: cardExpiry,
				cardCvv: storedCardDetails.cvv,
				cardHolder: storedCardDetails.holderName,
				cardType: 'CC',
				pointValue:
					pointType === 'points'
						? Math.floor(usedPoints * pointsMultiplier)
						: Math.round(usedPoints * pointsMultiplier * 100) / 100,
				conversionType: pointType === 'points' ? 'POINT_TO_POINT' : 'POINT_TO_CASH',
				payment_method_details: {
					type: 'CARDS',
					card_details: {
						card_type: 'CC',
						mask_card_number: `**** **** **** ${cardNumber.slice(-4)}`,
						card_holder_name: storedCardDetails.holderName,
						card_number: cardNumber,
						exp_date: cardExpiry,
						card_cvv: storedCardDetails.cvv,
					},
				},
				tabTitle: selectedTabTitle,
			};

			// Determine payment scenario and add pointRedeemption accordingly
			if (isPointsToggleActive && usedPoints > 0) {
				// Scenario: points are being used
				let finalPaymentAmount;
				let convertedDestinationPoints = 0;

				if (isPointToPointFlow) {
					// Point-to-Point Flow: No cash transaction, pure point conversion
					// Calculate destination points: usedPoints * conversion_ratio, floored
					convertedDestinationPoints = Math.floor(usedPoints * pointsMultiplier);
					// Use 1 AED as nominal payment amount (required for transaction processing)
					finalPaymentAmount = 1;
				} else {
					// Points-to-Cash Flow: Calculate based on points deduction from order amount
					// Round pointsDeductionAmount to 2 decimal places for currency precision
					const pointsDeductionAmount = Math.round(usedPoints * pointsMultiplier * 100) / 100;
					finalPaymentAmount = order.amount - pointsDeductionAmount;
					finalPaymentAmount = Math.round(finalPaymentAmount * 100) / 100;

					// Ensure minimum payment amount is 1
					if (finalPaymentAmount <= 0) {
						finalPaymentAmount = 1;
					}
				}

				// Round to 2 decimal places before multiplying by 100 to avoid floating-point precision issues
				const roundedAmount = Math.round(finalPaymentAmount * 100) / 100;

				payloadData.pointRedeemption = {
					points: pointBalance,
					usedPoints: usedPoints,
					multiplier: pointsMultiplier,
					IsRedeem: false,
					IsCancel: false,
					actualAmount: order.amount,
					amount: Math.round(roundedAmount * 100),
					entityid: entityId,
					...(isPointToPointFlow && {
						// Add point-to-point specific fields
						isPointToPoint: true,
						convertedDestinationPoints: convertedDestinationPoints,
						sourceCurrency: order?.additional_info?.point_conversion_details?.source?.currency,
						destinationCurrency: order?.additional_info?.point_conversion_details?.destination?.currency,
						// Include additional conversion ratios for point-to-point flow
						aed_conversion_ratio: parseFloat(
							order.additional_info.point_conversion_details.destination.point_aed_ratio
						),
						partner_landing_cost_ratio: parseFloat(
							order.additional_info.point_conversion_details.destination.partner_landing_cost_ratio
						),
					}),
				};
			}

			// Encrypt the entire payload
			const encryptedPayload = await cryptoUtils.encryptJSON(payloadData, { aud: CheckoutCrypto.AUD.PAYMENT_SEAMLESS, tid: String(order._id) });

			const finalPayload = {
				payload: encryptedPayload,
			};

			// Show loader
			const checkoutContainer = document.getElementById('checkout-container');
			const loaderView = document.getElementById('loader-container');

			if (checkoutContainer) checkoutContainer.style.display = 'none';
			if (loaderView) loaderView.classList.remove('hidden');

			// Disable pay button during processing
			payButton.disabled = true;
			payButton.textContent = 'PROCESSING...';

			toggleLoader(true);

			// 30-second timeout detection
			const controller = new AbortController();
			const timeoutId = setTimeout(() => {
				controller.abort();
			}, 30000);

			// Make the payment API call
			const response = await fetch(`/api/payment/seamless/${order._id}`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
				},
				body: JSON.stringify(finalPayload),
				signal: controller.signal,
			});
			clearTimeout(timeoutId);

			if (response.ok) {
				const responseData = await response.json();

				// Redirect to action_url if present
				if (responseData.data && responseData.data.action_url) {
					// GA4: payment success — about to redirect to 3DS/acquirer
					GA4.trackPaymentCheckoutClick({ outcome: 'success' });
					toggleLoader(false);
					window.location.href = responseData.data.action_url;
					return;
				} else {
					toggleLoader(false);
					// Show checkout form again
					if (checkoutContainer) checkoutContainer.style.display = 'block';
					if (loaderView) loaderView.classList.add('hidden');
					payButton.disabled = false;
					payButton.innerHTML = `Pay with ${formatCurrencyDisplay(order.currency || 'AED', order.amount || 0)}`;
				}
			} else {
				toggleLoader(false);
				const errorText = await response.text();
				console.error('Payment API Error:', errorText);
				// GA4: API returned a non-ok response
				GA4.trackPaymentCheckoutClick({ outcome: 'error', http_status: response.status });

				// Show checkout form again
				if (checkoutContainer) checkoutContainer.style.display = 'block';
				if (loaderView) loaderView.classList.add('hidden');
				payButton.disabled = false;
				payButton.innerHTML = `PAY WITH ${formatCurrencyDisplay(order.currency || 'AED', order.amount || 0)}`;
			}
		} catch (error) {
			toggleLoader(false);
			console.error('Error processing payment:', error);
			// GA4: payment network error
			// Skip if this was an AbortError from the 30s timeout
			if (error.name !== 'AbortError') {
				GA4.trackPaymentCheckoutClick({ outcome: 'error', http_status: 0 });
			}

			// Show checkout form again
			const checkoutContainer = document.getElementById('checkout-container');
			const loaderView = document.getElementById('loader-container');

			if (checkoutContainer) checkoutContainer.style.display = 'block';
			if (loaderView) loaderView.classList.add('hidden');
			payButton.disabled = false;

			const { order } = getPaymentData();
			payButton.innerHTML = `PAY WITH ${formatCurrencyDisplay(order.currency || 'AED', order.amount || 0)}`;
		}
	});
}
