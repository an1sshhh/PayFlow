// ============================================================
//  VP Bank Checkout – vpbank-checkout.js  (VP-3528)
//  Based on nexus-checkout.js. Card-only checkout with:
//   - page strings supplied by the server (exchangeDetails.page_language)
//   - 10-minute default session timer
//   - generic BIN validation (/api/payment/new-validate-bin, same as BookingBash)
//   - VAC mode, encryption, form submit
// ============================================================

'use strict';

// ── Payment method logo map ──────────────────────────────────────────────────
const METHOD_LOGOS = {
	visa: '/images/template_icons/visa-logo.svg',
	mastercard: '/images/template_icons/Mastercard.svg',
	amex: '/images/template_icons/Amex.svg',
};

// ── State ─────────────────────────────────────────────────────────────────────
let detectedCardBrand = null;

// VAC mode
let _vacActualCardNumber = null;

// Session timeout — taken from the acquirer credential (session_timeout, in minutes).
// Missing, 0 or invalid falls back to 10 minutes (VP-3528).
const DEFAULT_SESSION_TIMEOUT_SECONDS = 600;
const SESSION_STORAGE_PREFIX = 'vpbank_session_start_time_';
let sessionDurationMs = DEFAULT_SESSION_TIMEOUT_SECONDS * 1000;
let sessionTimerInterval = null;
let sessionStartTime = null;
let SESSION_STORAGE_KEY = null;
let sessionExpiryHandled = false;

// ── BIN validation state ──────────────────────────────────────────────────────
let binValidationTimeout = null;
let lastValidatedBin = null;
let binValidationController = null;
let isBinValidationFailed = false;
let isBinValidationSuccess = false;
let isBinCheckComplete = false;

// ═══════════════════════════════════════════════════════════════════════════════
//  HELPERS
// ═══════════════════════════════════════════════════════════════════════════════

let _paymentDataCache = null;

function getPaymentData() {
	if (_paymentDataCache) return _paymentDataCache;
	try {
		const el = document.getElementById('payment-data');
		if (!el) return { acquirer: {}, order: {}, merchant: {}, i18n: {} };
		const parsed = JSON.parse(el.textContent || el.innerText);
		_paymentDataCache = {
			acquirer: parsed.acquirer || {},
			order: parsed.order || {},
			merchant: parsed.merchant || {},
			fetch_card: parsed.fetch_card ?? false,
			vac_card_details: parsed.vac_card_details ?? null,
			lang: parsed.lang || 'en',
			i18n: parsed.i18n || {},
		};
		return _paymentDataCache;
	} catch (e) {
		console.error('Failed to parse payment data:', e);
		return { acquirer: {}, order: {}, merchant: {}, i18n: {} };
	}
}

// Strings are rendered server-side in the page language; the same set is
// passed here so messages raised by JS match the rest of the page.
function t(key) {
	return getPaymentData().i18n[key] || key;
}
// Server messages (BIN check, payment errors) are English-only. On a
// non-English page show our translated message instead of mixing languages.
function localisedServerMessage(serverMessage, fallbackKey) {
	return getPaymentData().lang === 'en' && serverMessage ? serverMessage : t(fallbackKey);
}

function getCancelRedirectUrl(order) {
	return order?.pg_cancel_url || order?.cancel_url || order?.cancelUrl || null;
}

async function callCancelAPI(customMessage) {
	try {
		const { order, merchant } = getPaymentData();
		if (!order || !merchant) return { success: false };
		const cancelPayload = {
			transaction_id: order.trans_id || order._id || order.merchant_order_token,
			merchant_order_token: order.merchant_order_token,
		};
		if (customMessage) cancelPayload.message = customMessage;
		const response = await fetch('/api/payment/cancel/byuser', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', mid: merchant.mid, password: merchant.password },
			body: JSON.stringify(cancelPayload),
		});
		const result = await response.json();
		if (response.ok && result.status) return { success: true, cancelUrl: getCancelRedirectUrl(order) };
		return { success: false, message: result.message || 'Failed to cancel transaction' };
	} catch (error) {
		console.error('Error cancelling transaction:', error);
		return { success: false, message: 'An error occurred while cancelling the transaction' };
	}
}

// ═══════════════════════════════════════════════════════════════════════════════
//  SESSION TIMER
// ═══════════════════════════════════════════════════════════════════════════════

function cleanupSessionTimer() {
	if (sessionTimerInterval) {
		clearInterval(sessionTimerInterval);
		sessionTimerInterval = null;
	}
	if (SESSION_STORAGE_KEY) {
		try {
			sessionStorage.removeItem(SESSION_STORAGE_KEY);
		} catch (_) {
			/* storage unavailable */
		}
	}
	sessionStartTime = null;
}

function getSessionTimeoutSeconds(acquirer) {
	const minutes = Number(acquirer?.credential?.session_timeout);
	return Number.isFinite(minutes) && minutes > 0 ? Math.floor(minutes * 60) : DEFAULT_SESSION_TIMEOUT_SECONDS;
}

function initializeSessionTimer() {
	const { order, acquirer } = getPaymentData();
	sessionDurationMs = getSessionTimeoutSeconds(acquirer) * 1000;
	const transactionId = order?.trans_id || order?.merchant_order_token || order?._id || Date.now();
	SESSION_STORAGE_KEY = `${SESSION_STORAGE_PREFIX}${transactionId}`;
	const timerDisplay = document.getElementById('timer-display');
	const timerContainer = document.getElementById('session-timer');

	// Keep the start time across reloads of the same transaction so a refresh
	// can't reset the countdown.
	let storedStartTime = 0;
	try {
		Object.keys(sessionStorage).forEach((key) => {
			if (key.startsWith(SESSION_STORAGE_PREFIX) && key !== SESSION_STORAGE_KEY) sessionStorage.removeItem(key);
		});
		storedStartTime = Number(sessionStorage.getItem(SESSION_STORAGE_KEY));
	} catch (_) {
		/* storage unavailable — timer still runs from page load */
	}
	sessionStartTime = Number.isFinite(storedStartTime) && storedStartTime > 0 ? storedStartTime : Date.now();
	try {
		sessionStorage.setItem(SESSION_STORAGE_KEY, String(sessionStartTime));
	} catch (_) {
		/* storage unavailable */
	}
	sessionExpiryHandled = false;

	const getRemainingSeconds = () =>
		Math.max(0, Math.floor((sessionDurationMs - (Date.now() - sessionStartTime)) / 1000));
	const formatTime = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

	const renderTimer = () => {
		const remainingSeconds = getRemainingSeconds();
		if (timerDisplay) timerDisplay.textContent = formatTime(remainingSeconds);
		if (timerContainer) {
			timerContainer.classList.remove('warning', 'danger');
			if (remainingSeconds <= 60) timerContainer.classList.add('danger');
			else if (remainingSeconds <= 120) timerContainer.classList.add('warning');
		}
		return remainingSeconds;
	};

	const handleSessionExpiry = async () => {
		if (sessionExpiryHandled) return;
		sessionExpiryHandled = true;
		cleanupSessionTimer();
		const result = await callCancelAPI('session timeout');
		const cancelUrl = result.success && result.cancelUrl ? result.cancelUrl : getCancelRedirectUrl(order);
		if (cancelUrl) {
			window.location.replace(cancelUrl);
			return;
		}
		window.history.back();
	};

	if (renderTimer() <= 0) {
		handleSessionExpiry();
		return;
	}
	sessionTimerInterval = setInterval(() => {
		if (renderTimer() <= 0) handleSessionExpiry();
	}, 1000);

	document.addEventListener('visibilitychange', () => {
		if (!document.hidden && renderTimer() <= 0) handleSessionExpiry();
	});
	window.addEventListener('pageshow', (event) => {
		if (event.persisted && renderTimer() <= 0) handleSessionExpiry();
	});
}

// ═══════════════════════════════════════════════════════════════════════════════
//  LOADER
// ═══════════════════════════════════════════════════════════════════════════════

function showLoader(show) {
	const loader = document.getElementById('hp-loader');
	const checkout = document.getElementById('hp-checkout-container');
	if (show) {
		loader?.classList.add('active');
		if (checkout) {
			checkout.style.opacity = '0.4';
			checkout.style.pointerEvents = 'none';
		}
	} else {
		loader?.classList.remove('active');
		if (checkout) {
			checkout.style.opacity = '';
			checkout.style.pointerEvents = '';
		}
	}
}

// ═══════════════════════════════════════════════════════════════════════════════
//  ERROR HELPERS
// ═══════════════════════════════════════════════════════════════════════════════

function showError(inputOrWrapperId, errorId, msg) {
	const el = document.getElementById(inputOrWrapperId);
	if (el) el.classList.add('has-error');
	const errEl = document.getElementById(errorId);
	if (errEl) {
		errEl.textContent = msg;
		errEl.classList.add('visible');
	}
}

function clearError(inputOrWrapperId, errorId) {
	const el = document.getElementById(inputOrWrapperId);
	if (el) el.classList.remove('has-error');
	const errEl = document.getElementById(errorId);
	if (errEl) {
		errEl.textContent = '';
		errEl.classList.remove('visible');
	}
}

function scrollToFirstError() {
	const firstErr = document.querySelector('.vpb-error.visible');
	if (firstErr) firstErr.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

// ═══════════════════════════════════════════════════════════════════════════════
//  CARD BRAND
// ═══════════════════════════════════════════════════════════════════════════════

function isVisaElectronBin(digits) {
	return ['4026', '417500', '4508', '4844', '4913', '4917'].some((p) => digits.startsWith(p));
}

function brandFromBinDigits(digits) {
	if (isVisaElectronBin(digits)) return 'VISAELECTRON';
	if (digits.startsWith('4')) return 'VISA';
	if (/^(5[1-5]|2[2-7])/.test(digits)) return 'MASTER';
	if (/^3[47]/.test(digits)) return 'AMEX';
	if (digits.startsWith('6011') || digits.startsWith('65')) return 'DISCOVER';
	return null;
}

const ACCEPTED_BRANDS = new Set(['VISA', 'MASTER', 'AMEX', 'VISAELECTRON', 'MASTERDEBIT', 'VISADEBIT']);

function hideCardBrandIcon() {
	const img = document.getElementById('hp-card-brand-img');
	if (img) {
		img.style.display = 'none';
		img.src = '';
	}
}

function updateCardBrandIcon(digits) {
	const img = document.getElementById('hp-card-brand-img');
	if (!img) return;
	let src = '';
	if (digits.length >= 4) {
		if (/^3[47]/.test(digits)) src = METHOD_LOGOS.amex;
		else if (digits.startsWith('4')) src = METHOD_LOGOS.visa;
		else if (/^(5[1-5]|2[2-7])/.test(digits)) src = METHOD_LOGOS.mastercard;
	}
	if (src) {
		img.src = src;
		img.style.display = 'block';
		img.onerror = () => {
			img.style.display = 'none';
		};
	} else hideCardBrandIcon();
}

function formatCardNumber(value) {
	const digits = value.replace(/\D/g, '');
	if (/^3[47]/.test(digits)) {
		const d = digits.substring(0, 15);
		return d.replace(/^(\d{1,4})(\d{1,6})?(\d{1,5})?$/, (_, p1, p2, p3) => [p1, p2, p3].filter(Boolean).join(' '));
	}
	return digits
		.substring(0, 16)
		.replace(/(.{4})/g, '$1 ')
		.trim();
}

function luhnCheck(num) {
	let sum = 0;
	let alt = false;
	for (let i = num.length - 1; i >= 0; i--) {
		let d = parseInt(num[i], 10);
		if (alt) {
			d *= 2;
			if (d > 9) d -= 9;
		}
		sum += d;
		alt = !alt;
	}
	return sum % 10 === 0;
}

function getCardNumberDigits() {
	return (document.getElementById('hp-card-number')?.value || '').replace(/\s+/g, '');
}

// ═══════════════════════════════════════════════════════════════════════════════
//  VAC CARD MASKING
// ═══════════════════════════════════════════════════════════════════════════════

function maskVacCardNumber(cardNumber) {
	const digits = (cardNumber || '').replace(/\D/g, '');
	if (digits.length < 10) return digits;
	const first6 = digits.substring(0, 6);
	const last4 = digits.substring(digits.length - 4);
	const middle = '*'.repeat(digits.length - 10);
	return (first6 + middle + last4).match(/.{1,4}/g)?.join(' ') || '';
}

// ═══════════════════════════════════════════════════════════════════════════════
//  BROWSER FINGERPRINT
// ═══════════════════════════════════════════════════════════════════════════════

function collectBrowserInfo() {
	return {
		acceptHeader: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
		challengeWindow: '4',
		javaEnabled: String(navigator.javaEnabled ? navigator.javaEnabled() : false),
		javascriptEnabled: 'true',
		language: navigator.language || 'en',
		screenColorDepth: String(screen.colorDepth || 24),
		screenHeight: String(screen.height || 900),
		screenWidth: String(screen.width || 1440),
		timezone: String(new Date().getTimezoneOffset()),
		userAgent: navigator.userAgent || '',
	};
}

// ═══════════════════════════════════════════════════════════════════════════════
//  CRYPTO (AES-256-CBC) — same key/format as the other checkout templates
// ═══════════════════════════════════════════════════════════════════════════════


// ═══════════════════════════════════════════════════════════════════════════════
//  BIN VALIDATION API (generic — same endpoint and policy as BookingBash)
// ═══════════════════════════════════════════════════════════════════════════════

function resetBinState() {
	isBinValidationFailed = false;
	isBinValidationSuccess = false;
	isBinCheckComplete = false;
	lastValidatedBin = null;
}

async function validateBinWithAPI(cardNumber) {
	try {
		const { order, merchant } = getPaymentData();
		if (!merchant || !merchant._id) {
			console.error('[BIN] Merchant ID not found');
			return null;
		}
		const cleanCardNumber = cardNumber.replace(/\s/g, '');
		if (cleanCardNumber.length < 6) return null;
		// Dedup on the 8-digit prefix (supports both 6- and 8-digit BIN rules)
		const currentBin = cleanCardNumber.substring(0, Math.min(cleanCardNumber.length, 8));
		if (lastValidatedBin === currentBin) return null;
		// Abort any in-flight request so a stale 6-digit answer can't overwrite the 8-digit one
		if (binValidationController) binValidationController.abort();
		binValidationController = new AbortController();
		lastValidatedBin = currentBin;
		const payload = {
			card_number: cleanCardNumber,
			merchant_id: merchant._id,
			order_id: order?._id || null,
			trans_id: order?.trans_id || null,
			merchant_order_token: order?.merchant_order_token || null,
			type: null,
		};
		const encryptedPayload = await cryptoUtils.encryptJSON(payload, { aud: CheckoutCrypto.AUD.PAYMENT_NEW_VALIDATE_BIN, tid: String(payload.trans_id || payload.order_id || payload.merchant_order_token || '') });
		const response = await fetch('/api/payment/new-validate-bin', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', mid: merchant._id },
			body: JSON.stringify({ payload: encryptedPayload }),
			signal: binValidationController.signal,
		});
		return await response.json();
	} catch (error) {
		if (error.name === 'AbortError') return null;
		console.error('[BIN] Validation error:', error);
		lastValidatedBin = null; // allow retry
		return null;
	}
}

function displayBinValidationResult(result) {
	if (!result) return;
	const validationData = result.data ?? result;
	if (validationData.isValid === false) {
		isBinValidationFailed = true;
		isBinValidationSuccess = false;
		isBinCheckComplete = true;
		const validations = validationData.validations || {};
		let errorMessage = t('err.cardBin');
		if (validations.cardScheme && !validations.cardScheme.valid)
			errorMessage = localisedServerMessage(validations.cardScheme.message, 'err.cardUnsupported');
		else if (validations.binStorage && !validations.binStorage.valid)
			errorMessage = localisedServerMessage(validations.binStorage.message, 'err.cardBin');
		else if (validations.cardRestriction && !validations.cardRestriction.valid)
			errorMessage = localisedServerMessage(validations.cardRestriction.message, 'err.cardBin');
		else if (validations.binRange && !validations.binRange.valid)
			errorMessage = localisedServerMessage(validations.binRange.message, 'err.cardBin');
		showError('hp-card-number-wrapper', 'hp-card-number-error', errorMessage);
		// Keep the brand icon for scheme blocks so the user sees which network was rejected
		if (!validations.cardScheme || validations.cardScheme.valid !== false) hideCardBrandIcon();
	} else {
		isBinValidationFailed = false;
		isBinValidationSuccess = true;
		isBinCheckComplete = true;
		clearError('hp-card-number-wrapper', 'hp-card-number-error');
		const raw = getCardNumberDigits();
		if (raw.length >= 4) updateCardBrandIcon(raw);
	}
	updatePayButtonGate();
}

// ═══════════════════════════════════════════════════════════════════════════════
//  EXPIRY (single "MM / YY" field)
// ═══════════════════════════════════════════════════════════════════════════════

function formatExpiryInput(value, isDeleting) {
	let digits = value.replace(/\D/g, '').substring(0, 4);
	// "4" → "04" so single-digit months don't need a leading zero
	if (digits.length === 1 && Number(digits) > 1) digits = `0${digits}`;
	if (digits.length >= 3) return `${digits.substring(0, 2)} / ${digits.substring(2)}`;
	if (digits.length === 2 && !isDeleting) return `${digits} / `;
	return digits;
}

function getExpiryParts() {
	const digits = (document.getElementById('hp-card-expiry')?.value || '').replace(/\D/g, '');
	return { month: digits.substring(0, 2), year: digits.substring(2, 4) };
}

function isExpiryValid(month, year) {
	if (!month || !year || month.length !== 2 || year.length !== 2) return false;
	const m = parseInt(month, 10);
	const y = 2000 + parseInt(year, 10);
	if (m < 1 || m > 12 || isNaN(y)) return false;
	return new Date(y, m, 0, 23, 59, 59) >= new Date();
}

// ═══════════════════════════════════════════════════════════════════════════════
//  PAY BUTTON GATE
// ═══════════════════════════════════════════════════════════════════════════════

function getExpectedCvvLength() {
	const brand = detectedCardBrand || brandFromBinDigits(getCardNumberDigits());
	return brand === 'AMEX' ? 4 : 3;
}

function updatePayButtonGate() {
	const payBtn = document.getElementById('hp-pay-btn');
	if (!payBtn || payBtn.classList.contains('loading')) return;

	const binBlocked = isBinValidationFailed || !isBinValidationSuccess;
	const cardComplete = _vacActualCardNumber || getCardNumberDigits().length >= 13;
	const cvv = (document.getElementById('hp-card-cvv')?.value || '').trim();
	const cvvComplete = new RegExp(`^\\d{${getExpectedCvvLength()}}$`).test(cvv);
	const { month, year } = getExpiryParts();
	const expiryComplete = month.length === 2 && year.length === 2;
	const holder = (document.getElementById('hp-card-holder')?.value || '').trim();
	const holderComplete = _vacActualCardNumber || holder.length >= 1;

	const shouldBlock = binBlocked || !cardComplete || !cvvComplete || !expiryComplete || !holderComplete;
	payBtn.disabled = shouldBlock;
	payBtn.classList.toggle('disabled', shouldBlock);
}

// ═══════════════════════════════════════════════════════════════════════════════
//  PER-FIELD VALIDATORS
// ═══════════════════════════════════════════════════════════════════════════════

function validateCardNumberField() {
	if (_vacActualCardNumber) {
		clearError('hp-card-number-wrapper', 'hp-card-number-error');
		return true;
	}
	const raw = getCardNumberDigits();
	if (!raw || raw.length < 13 || !luhnCheck(raw)) {
		showError('hp-card-number-wrapper', 'hp-card-number-error', t('err.cardNumber'));
		return false;
	}
	if (isBinValidationFailed) return false;
	const brand = detectedCardBrand || brandFromBinDigits(raw);
	if (brand && !ACCEPTED_BRANDS.has(brand)) {
		showError('hp-card-number-wrapper', 'hp-card-number-error', t('err.cardUnsupported'));
		return false;
	}
	clearError('hp-card-number-wrapper', 'hp-card-number-error');
	return true;
}

function validateExpiryField() {
	const { month, year } = getExpiryParts();
	if (month.length !== 2 || year.length !== 2 || Number(month) < 1 || Number(month) > 12) {
		showError('hp-card-expiry', 'hp-card-expiry-error', t('err.expiry'));
		return false;
	}
	if (!isExpiryValid(month, year)) {
		showError('hp-card-expiry', 'hp-card-expiry-error', t('err.cardExpired'));
		return false;
	}
	clearError('hp-card-expiry', 'hp-card-expiry-error');
	return true;
}

function validateCvvField() {
	const cvv = (document.getElementById('hp-card-cvv')?.value || '').trim();
	if (!new RegExp(`^\\d{${getExpectedCvvLength()}}$`).test(cvv)) {
		showError('hp-cvv-box', 'hp-card-cvv-error', t('err.cvv'));
		return false;
	}
	clearError('hp-cvv-box', 'hp-card-cvv-error');
	return true;
}

function validateHolderField() {
	if (_vacActualCardNumber) return true;
	const holderName = (document.getElementById('hp-card-holder')?.value || '').trim();
	if (holderName.length < 1) {
		showError('hp-card-holder', 'hp-card-holder-error', t('err.holderName'));
		return false;
	}
	clearError('hp-card-holder', 'hp-card-holder-error');
	return true;
}

function validateForm() {
	// Run every validator so all field errors show at once
	const results = [validateCardNumberField(), validateExpiryField(), validateCvvField(), validateHolderField()];
	return results.every(Boolean);
}

// Formats an amount with the order currency's symbol: "$360.40", "€360.40",
// "JOD 614.00". Up to 3 fraction digits so 3-decimal currencies (JOD, KWD,
// BHD, OMR) never get rounded on display. Must stay in sync with
// formatMoney() in views/vpbank-checkout.ejs.
function formatMoney(amount, currencyCode) {
	try {
		return new Intl.NumberFormat('en-US', {
			style: 'currency',
			currency: currencyCode,
			minimumFractionDigits: 2,
			maximumFractionDigits: 3,
		}).format(amount);
	} catch {
		return `${currencyCode} ${amount.toFixed(2)}`;
	}
}

function updatePayButtonText() {
	const { order } = getPaymentData();
	const currCode = String(order.currency || order.curr_code || 'USD')
		.trim()
		.toUpperCase();
	const amount = Number(order.amount) || 0;
	const label = document.getElementById('hp-pay-btn-label');
	if (!label) return;
	label.textContent = '';
	// AED has no distinct Intl.NumberFormat symbol (resolves to the literal
	// text "AED"), so use the dedicated Dirham glyph icon (.aed) instead.
	if (currCode === 'AED') {
		const aedIcon = document.createElement('span');
		aedIcon.className = 'aed';
		label.append(
			`${t('pay.btn')} `,
			aedIcon,
			amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 3 })
		);
	} else {
		label.append(`${t('pay.btn')} ${formatMoney(amount, currCode)}`);
	}
}

function resetPayButton() {
	const payBtn = document.getElementById('hp-pay-btn');
	showLoader(false);
	if (payBtn) payBtn.classList.remove('loading');
	updatePayButtonText();
	updatePayButtonGate();
}

// ═══════════════════════════════════════════════════════════════════════════════
//  FORM SUBMISSION
// ═══════════════════════════════════════════════════════════════════════════════

async function submitPayment(e) {
	e.preventDefault();
	const payBtn = document.getElementById('hp-pay-btn');
	if (payBtn?.classList.contains('loading')) return; // guard against double submit

	if (!_vacActualCardNumber) {
		const digits = getCardNumberDigits();
		if (digits.length >= 6 && !isBinCheckComplete) {
			if (binValidationTimeout) {
				clearTimeout(binValidationTimeout);
				binValidationTimeout = null;
			}
			const result = await validateBinWithAPI(digits);
			if (result) displayBinValidationResult(result);
		}
		if (isBinValidationFailed) {
			scrollToFirstError();
			return;
		}
		if (digits.length >= 6 && !isBinValidationSuccess) {
			showError('hp-card-number-wrapper', 'hp-card-number-error', t('err.cardNumber'));
			return;
		}
	}

	if (!validateForm()) {
		scrollToFirstError();
		return;
	}

	const { order, merchant, acquirer } = getPaymentData();

	const cardNumber = _vacActualCardNumber || getCardNumberDigits();
	const { month, year } = getExpiryParts();
	const cardExpiry = `${month} / ${year}`;
	const cardCvv = (document.getElementById('hp-card-cvv')?.value || '').trim();
	const cardHolder = (document.getElementById('hp-card-holder')?.value || '').trim();
	const cardType = detectedCardBrand || brandFromBinDigits(cardNumber.replace(/\s+/g, '')) || 'VISA';

	const payloadData = {
		order,
		merchant,
		acquirer,
		payType: 'CARD',
		saveCard: false,
		cardNumber,
		cardExpiry,
		cardCvv,
		cardHolder,
		cardType,
		payment_method_details: {
			type: 'CARD',
			card_details: {
				card_type: cardType,
				mask_card_number: `**** **** **** ${cardNumber.slice(-4)}`,
				card_holder_name: cardHolder,
				card_number: cardNumber,
				exp_date: cardExpiry,
				card_cvv: cardCvv,
			},
		},
		browser_info: collectBrowserInfo(),
	};

	try {
		const encryptedPayload = await cryptoUtils.encryptJSON(payloadData, { aud: CheckoutCrypto.AUD.PAYMENT_SEAMLESS, tid: String(order._id) });
		const btnLabel = document.getElementById('hp-pay-btn-label');
		if (btnLabel) btnLabel.textContent = t('pay.processing');
		payBtn.classList.add('loading');
		payBtn.disabled = true;
		showLoader(true);

		const response = await fetch(`/api/payment/seamless/${order._id}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ payload: encryptedPayload }),
		});
		const result = await response.json().catch(() => null);

		if (result?.data?.action_url) {
			cleanupSessionTimer();
			window.location.href = result.data.action_url;
		} else if (result?.redirect_url) {
			cleanupSessionTimer();
			window.location.href = result.redirect_url;
		} else {
			resetPayButton();
			const errorMsg = localisedServerMessage(
				result?.data?.message || result?.data?.details || result?.message,
				'err.paymentFailed'
			);
			alert(errorMsg);
		}
	} catch (err) {
		console.error('Payment submission error:', err);
		resetPayButton();
		alert(t('err.paymentFailed'));
	}
}

// ═══════════════════════════════════════════════════════════════════════════════
//  CANCEL MODAL
// ═══════════════════════════════════════════════════════════════════════════════

function showCancelModal() {
	const modal = document.getElementById('hp-cancel-modal');
	if (!modal) return;
	modal.classList.add('active');
	setTimeout(() => document.getElementById('hp-cancel-modal-no')?.focus(), 50);
}

function closeCancelModal() {
	document.getElementById('hp-cancel-modal')?.classList.remove('active');
}

async function confirmCancelPayment() {
	closeCancelModal();
	showLoader(true);
	cleanupSessionTimer();
	const { order } = getPaymentData();
	const result = await callCancelAPI('cancelled by user');
	const cancelUrl = result.success && result.cancelUrl ? result.cancelUrl : getCancelRedirectUrl(order);
	if (cancelUrl) window.location.replace(cancelUrl);
	else window.history.back();
}

// ═══════════════════════════════════════════════════════════════════════════════
//  DOM READY — INIT
// ═══════════════════════════════════════════════════════════════════════════════

document.addEventListener('DOMContentLoaded', () => {
	const pd = getPaymentData();
	const order = pd.order;
	const fetchCard = order.fetch_card ?? order.additional_info?.card_token?.flag;
	const vacCardDetails = order.vac_card_details ?? pd.vac_card_details ?? null;

	initializeSessionTimer();

	const cardNumInput = document.getElementById('hp-card-number');
	const expiryInput = document.getElementById('hp-card-expiry');
	const cvvInput = document.getElementById('hp-card-cvv');

	// ── VAC mode: card number + expiry prefilled and locked ──────────────────
	if (fetchCard && vacCardDetails?.card_number) {
		_vacActualCardNumber = vacCardDetails.card_number;
		if (cardNumInput) {
			cardNumInput.value = maskVacCardNumber(vacCardDetails.card_number);
			cardNumInput.readOnly = true;
			cardNumInput.classList.add('is-locked');
		}
		const expMonth = String(vacCardDetails.card_exp_month || '').padStart(2, '0');
		const expYear = String(vacCardDetails.card_exp_year || '').slice(-2);
		if (expiryInput && expMonth && expYear) {
			expiryInput.value = `${expMonth} / ${expYear}`;
			expiryInput.readOnly = true;
			expiryInput.classList.add('is-locked');
		}
		const binDigits = vacCardDetails.card_number.replace(/\D/g, '');
		detectedCardBrand = brandFromBinDigits(binDigits);
		updateCardBrandIcon(binDigits);
		(async () => {
			const result = await validateBinWithAPI(vacCardDetails.card_number);
			if (result) displayBinValidationResult(result);
			else {
				// BIN service unreachable — the server re-validates on submit
				isBinValidationSuccess = true;
				isBinCheckComplete = true;
				updatePayButtonGate();
			}
		})();
		setTimeout(() => cvvInput?.focus(), 150);
	} else {
		setTimeout(() => cardNumInput?.focus(), 100);
	}

	updatePayButtonText();
	updatePayButtonGate();

	// ── Card number ──────────────────────────────────────────────────────────
	if (cardNumInput && !_vacActualCardNumber) {
		cardNumInput.addEventListener('input', (e) => {
			const raw = e.target.value.replace(/\D/g, '');
			e.target.value = formatCardNumber(raw);
			const currentBin = raw.substring(0, Math.min(raw.length, 8));

			// BIN prefix changed → previous result no longer applies
			if (lastValidatedBin && !currentBin.startsWith(lastValidatedBin) && !lastValidatedBin.startsWith(currentBin)) {
				resetBinState();
				clearError('hp-card-number-wrapper', 'hp-card-number-error');
				hideCardBrandIcon();
			}

			if (raw.length >= 4) {
				updateCardBrandIcon(raw);
				detectedCardBrand = brandFromBinDigits(raw);
				if (cvvInput) {
					cvvInput.maxLength = detectedCardBrand === 'AMEX' ? 4 : 3;
					cvvInput.placeholder = detectedCardBrand === 'AMEX' ? '••••' : '•••';
				}
			} else {
				detectedCardBrand = null;
				hideCardBrandIcon();
			}

			// Fire immediately at exactly 6 and 8 digits (the two BIN checkpoints);
			// debounce other lengths so a plain debounce can't skip the 6-digit check.
			if (binValidationTimeout) clearTimeout(binValidationTimeout);
			if (raw.length === 6 || raw.length === 8) {
				validateBinWithAPI(raw).then(displayBinValidationResult);
			} else if (raw.length > 6) {
				binValidationTimeout = setTimeout(async () => {
					displayBinValidationResult(await validateBinWithAPI(raw));
				}, 800);
			} else {
				resetBinState();
				clearError('hp-card-number-wrapper', 'hp-card-number-error');
			}

			updatePayButtonGate();
			const maxLen = detectedCardBrand === 'AMEX' ? 15 : 16;
			if (raw.length >= maxLen) expiryInput?.focus();
		});

		cardNumInput.addEventListener('blur', async () => {
			const digits = getCardNumberDigits();
			if (digits.length >= 6) {
				if (binValidationTimeout) {
					clearTimeout(binValidationTimeout);
					binValidationTimeout = null;
				}
				displayBinValidationResult(await validateBinWithAPI(digits));
			}
			updatePayButtonGate();
		});

		['copy', 'cut', 'paste'].forEach((ev) => cardNumInput.addEventListener(ev, (e) => e.preventDefault()));
	}

	// ── Expiry (MM / YY) ─────────────────────────────────────────────────────
	if (expiryInput && !expiryInput.readOnly) {
		expiryInput.addEventListener('input', (e) => {
			const isDeleting = e.inputType && e.inputType.startsWith('delete');
			e.target.value = formatExpiryInput(e.target.value, isDeleting);
			clearError('hp-card-expiry', 'hp-card-expiry-error');
			updatePayButtonGate();
			if (getExpiryParts().year.length === 2) cvvInput?.focus();
		});
		expiryInput.addEventListener('blur', () => {
			if (expiryInput.value) validateExpiryField();
		});
	}

	// ── CVV ──────────────────────────────────────────────────────────────────
	if (cvvInput) {
		cvvInput.addEventListener('input', (e) => {
			e.target.value = e.target.value.replace(/\D/g, '').substring(0, getExpectedCvvLength());
			clearError('hp-cvv-box', 'hp-card-cvv-error');
			updatePayButtonGate();
		});
		['copy', 'cut', 'paste'].forEach((ev) => cvvInput.addEventListener(ev, (e) => e.preventDefault()));
	}

	// ── Cardholder name ──────────────────────────────────────────────────────
	const holderInput = document.getElementById('hp-card-holder');
	if (holderInput && !_vacActualCardNumber) {
		holderInput.addEventListener('input', (e) => {
			e.target.value = e.target.value.replace(/[^\p{L}\s\-']/gu, '');
			if (e.target.value.trim().length >= 1) clearError('hp-card-holder', 'hp-card-holder-error');
			updatePayButtonGate();
		});
	}

	// ── Form submit ──────────────────────────────────────────────────────────
	document.getElementById('hp-card-form')?.addEventListener('submit', submitPayment);

	// ── Back button + cancel modal ───────────────────────────────────────────
	document.getElementById('hp-back-btn')?.addEventListener('click', showCancelModal);
	document.getElementById('hp-cancel-modal-no')?.addEventListener('click', closeCancelModal);
	document.getElementById('hp-cancel-modal-yes')?.addEventListener('click', confirmCancelPayment);
	const modal = document.getElementById('hp-cancel-modal');
	modal?.addEventListener('click', (e) => {
		if (e.target === modal) closeCancelModal();
	});
	document.addEventListener('keydown', (e) => {
		if (e.key === 'Escape') closeCancelModal();
	});
});
