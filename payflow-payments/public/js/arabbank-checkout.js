// ============================================================
//  Arab Bank Checkout – arabbank-checkout.js
//  Standalone JS for views/arabbank.ejs (forked from nexus-checkout.js).
//  All business logic: MADA, BIN validation, session timer,
//  Samsung Pay, VAC mode, encryption, form submit.
// ============================================================

'use strict';

// ── MADA BINs ────────────────────────────────────────────────────────────────
const MADA_BINS_6 = new Set([
	'588845', '440647', '440795', '446404', '457865', '968208',
	'588846', '493428', '539931', '558848', '557606', '968210',
	'636120', '417633', '468540', '468541', '468542', '468543',
	'968201', '446393', '409201', '458456', '484783', '968205',
	'462220', '455708', '588848', '455036', '968203', '486094',
	'486095', '486096', '504300', '440533', '489318', '489319',
	'445564', '968211', '401757', '410685', '406996', '432328',
	'428671', '428672', '428673', '968206', '446672', '543357',
	'434107', '407197', '407395', '412565', '431361', '604906',
	'521076', '588850', '968202', '529415', '535825', '543085',
	'524130', '554180', '549760', '588849', '968209', '524514',
	'529741', '537767', '535989', '536023', '513213', '520058',
	'585265', '588983', '588982', '589005', '508160', '531095',
	'530906', '532013', '605141', '968204', '422817', '422818',
	'422819', '428331', '483010', '483011', '483012', '589206',
	'968207', '419593', '439954', '530060', '531196',
]);

const MADA_BINS_8 = new Set([
	'45488707', '40177800', '49098000', '40545400', '49098001',
	'40719700', '40739500', '53973776', '52166100', '22402030',
	'22337902', '22337986', '45501701',
]);

function isMadaBin(cardNumber) {
	const digits = cardNumber.replace(/\s+/g, '');
	if (digits.length >= 8 && MADA_BINS_8.has(digits.substring(0, 8))) return true;
	if (digits.length >= 6 && MADA_BINS_6.has(digits.substring(0, 6))) return true;
	return false;
}

function isJaywanBin(cardNumber) {
	return cardNumber.replace(/\s+/g, '').startsWith('6690');
}

function isVisaElectronBin(cardNumber) {
	const d = cardNumber.replace(/\s+/g, '');
	return ['4026', '417500', '4508', '4844', '4913', '4917'].some((p) => d.startsWith(p));
}

// ── Payment method logo map ──────────────────────────────────────────────────
const METHOD_LOGOS = {
	mada: '/images/png/cards-icons/mada.png',
	visa: '/images/template_icons/visa-logo.svg',
	mastercard: '/images/template_icons/Mastercard.svg',
	amex: '/images/template_icons/Amex.svg',
};

// ── i18n strings ─────────────────────────────────────────────────────────────
const I18N = {
	en: {
		'err.cardNumber': 'Enter a valid card number',
		'err.cardUnsupported': "This card isn't supported",
		'err.expiryMonth': 'Enter the expiry month',
		'err.expiryYear': 'Enter the expiry year',
		'err.cvv': 'Enter a valid security code',
		'err.holderName': "Enter the cardholder's name",
		'err.cardExpired': 'This card has expired.',
		'bin.checking': 'Verifying card\u2026',
		'pay.btn': 'Pay',
		'pay.processing': 'Processing\u2026',
		'loader.title': 'Processing Payment',
		'loader.sub': 'Please do not close this window\u2026',
		'modal.cancelTitle': 'Cancel Payment?',
		'modal.cancelDesc': 'Are you sure you want to cancel? Your payment will not be processed.',
		'modal.no': 'No, Continue',
		'modal.yes': 'Yes, Cancel',
		'err.binInvalid': 'Invalid card BIN',
		'err.schemeNotAccepted': 'Card scheme not accepted',
		'err.paymentFailed': 'Payment processing failed',
		'loader.status': 'Processing Payment...',
	},
	ar: {
		'err.cardNumber': 'أدخل رقم بطاقة صحيحًا',
		'err.cardUnsupported': 'هذه البطاقة غير مدعومة',
		'err.expiryMonth': 'أدخل شهر الانتهاء',
		'err.expiryYear': 'أدخل سنة الانتهاء',
		'err.cvv': 'أدخل رمز تحقق صحيحًا',
		'err.holderName': 'أدخل اسم حامل البطاقة',
		'err.cardExpired': 'انتهت صلاحية هذه البطاقة.',
		'bin.checking': 'جارٍ التحقق من البطاقة\u2026',
		'pay.btn': 'ادفع',
		'pay.processing': 'جارٍ المعالجة\u2026',
		'loader.title': 'جارٍ معالجة الدفعة',
		'loader.sub': 'يرجى عدم إغلاق هذه النافذة\u2026',
		'modal.cancelTitle': 'إلغاء الدفع؟',
		'modal.cancelDesc': 'هل أنت متأكد من رغبتك في الإلغاء؟ لن تتم معالجة الدفعة.',
		'modal.no': 'لا، متابعة',
		'modal.yes': 'نعم، إلغاء',
		'err.binInvalid': 'رقم البطاقة غير صالح',
		'err.schemeNotAccepted': 'نوع البطاقة غير مقبول',
		'err.paymentFailed': 'تعذّرت معالجة الدفعة',
		'loader.status': 'جارٍ معالجة الدفعة\u2026',
	},
};

// Page language is decided server-side in views/arabbank.ejs from
// additional_info.exchange_details.page_language and written to <html lang>.
const PAGE_LANG = document.documentElement.lang === 'ar' ? 'ar' : 'en';

// ── State ─────────────────────────────────────────────────────────────────────
let currentMethod = null;
let cvvVisible = false;
let detectedCardBrand = null;
let hasAttemptedSubmit = false;

// VAC mode
let _vacActualCardNumber = null;

// Session timeout — taken from the acquirer credential (session_timeout, in
// minutes). Missing, 0 or invalid falls back to 5 minutes. Same rule renders
// the initial text in views/arabbank.ejs.
const DEFAULT_SESSION_TIMEOUT_SECONDS = 300;
let sessionDurationMs = DEFAULT_SESSION_TIMEOUT_SECONDS * 1000;
let sessionTimerInterval = null;
let sessionStartTime = null;
let SESSION_STORAGE_KEY = 'nexus_session_start_time';
let sessionExpiryHandled = false;

// ── BIN validation state ──────────────────────────────────────────────────────
let binValidationTimeout = null;
let lastValidatedBin = null;
let binValidationController = null;
let isBinValidationFailed = false;
let isBinValidationPending = false;
let isBinValidationSuccess = false;
let isBinCheckComplete = false;

// ═══════════════════════════════════════════════════════════════════════════════
//  HELPERS
// ═══════════════════════════════════════════════════════════════════════════════

function t(key) {
	return I18N[PAGE_LANG][key] || I18N.en[key] || key;
}

// Server messages (BIN check, payment errors) are English-only. On the
// Arabic page show our translated message instead of mixing languages.
function localisedServerMessage(serverMessage, fallbackKey) {
	return PAGE_LANG === 'en' && serverMessage ? serverMessage : t(fallbackKey);
}

// Formats an amount the way the Arab Bank design shows it: "JOD 614.00",
// "$360.40". Up to 3 fraction digits so 3-decimal currencies (JOD, KWD,
// BHD, OMR) never get rounded on display. Must stay in sync with
// formatMoney() in views/arabbank.ejs.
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

function getPaymentData() {
	try {
		const el = document.getElementById('payment-data');
		if (!el) return { acquirer: {}, order: {}, merchant: {} };
		const parsed = JSON.parse(el.textContent || el.innerText);
		return {
			acquirer: parsed.acquirer || {},
			order: parsed.order || {},
			merchant: parsed.merchant || {},
			fetch_card: parsed.fetch_card ?? false,
			vac_card_details: parsed.vac_card_details ?? null,
		};
	} catch (e) {
		console.error('Failed to parse payment data:', e);
		return { acquirer: {}, order: {}, merchant: {} };
	}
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
	if (sessionTimerInterval) { clearInterval(sessionTimerInterval); sessionTimerInterval = null; }
	if (SESSION_STORAGE_KEY) sessionStorage.removeItem(SESSION_STORAGE_KEY);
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
	SESSION_STORAGE_KEY = `nexus_session_start_time_${transactionId}`;
	const timerDisplay = document.getElementById('timer-display');
	const timerContainer = document.getElementById('session-timer');

	Object.keys(sessionStorage).forEach((key) => {
		if (key.startsWith('nexus_session_start_time_') && key !== SESSION_STORAGE_KEY) sessionStorage.removeItem(key);
		// Clean up legacy storage keys from before the premium → nexus rename
		if (key.startsWith('premium_session_start_time_')) sessionStorage.removeItem(key);
	});
	const storedStartTime = Number(sessionStorage.getItem(SESSION_STORAGE_KEY));
	sessionStartTime = Number.isFinite(storedStartTime) && storedStartTime > 0 ? storedStartTime : Date.now();
	sessionStorage.setItem(SESSION_STORAGE_KEY, String(sessionStartTime));
	sessionExpiryHandled = false;

	const getRemainingSeconds = () => Math.max(0, Math.floor((sessionDurationMs - (Date.now() - sessionStartTime)) / 1000));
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
		if (cancelUrl) { window.location.href = cancelUrl; return; }
		window.history.back();
	};

	if (renderTimer() <= 0) { handleSessionExpiry(); return; }
	sessionTimerInterval = setInterval(() => { if (renderTimer() <= 0) handleSessionExpiry(); }, 1000);

	document.addEventListener('visibilitychange', () => {
		if (!document.hidden && renderTimer() <= 0) handleSessionExpiry();
	});
	window.addEventListener('pageshow', (event) => {
		if (event.persisted && renderTimer() <= 0) handleSessionExpiry();
	});
}

// ═══════════════════════════════════════════════════════════════════════════════
//  LOADER & SCREEN
// ═══════════════════════════════════════════════════════════════════════════════

function showLoader(show) {
	const loader = document.getElementById('hp-loader');
	const checkout = document.getElementById('hp-checkout-container');
	if (show) {
		// loaders/credit-card.js (shared with other templates) writes an
		// English status line on page load; replace it with the page language.
		const statusText = document.getElementById('status-text');
		if (statusText) statusText.textContent = t('loader.status');
		loader.classList.add('active');
		checkout.style.opacity = '0.4';
		checkout.style.pointerEvents = 'none';
	} else {
		loader.classList.remove('active');
		checkout.style.opacity = '';
		checkout.style.pointerEvents = '';
	}
}

function showScreen(id) {
	document.querySelectorAll('.hp-screen').forEach((s) => s.classList.remove('active'));
	const screen = document.getElementById(id);
	if (screen) screen.classList.add('active');
}

// ═══════════════════════════════════════════════════════════════════════════════
//  ERROR HELPERS
// ═══════════════════════════════════════════════════════════════════════════════

function showError(inputOrWrapperId, errorId, msg) {
	const el = document.getElementById(inputOrWrapperId);
	if (el) {
		if (el.tagName === 'INPUT') el.classList.add('error');
		else el.classList.add('has-error');
	}
	const errEl = document.getElementById(errorId);
	if (errEl) { errEl.textContent = msg; errEl.classList.add('visible'); }
}

function clearError(inputOrWrapperId, errorId) {
	const el = document.getElementById(inputOrWrapperId);
	if (el) {
		if (el.tagName === 'INPUT') el.classList.remove('error');
		else el.classList.remove('has-error');
	}
	const errEl = document.getElementById(errorId);
	if (errEl) { errEl.textContent = ''; errEl.classList.remove('visible'); }
}

// ═══════════════════════════════════════════════════════════════════════════════
//  BIN / CARD BRAND
// ═══════════════════════════════════════════════════════════════════════════════

function brandFromBinDigits(digits) {
	if (isMadaBin(digits)) return 'MADA';
	if (isJaywanBin(digits)) return 'JAYWAN';
	if (isVisaElectronBin(digits)) return 'VISAELECTRON';
	if (digits.startsWith('4')) return 'VISA';
	if (/^(5[1-5]|2[2-7])/.test(digits)) return 'MASTER';
	if (/^3[47]/.test(digits)) return 'AMEX';
	if (digits.startsWith('6011') || digits.startsWith('65')) return 'DISCOVER';
	return null;
}

function updateCardBrandIcon(digits) {
	const img = document.getElementById('hp-card-brand-img');
	if (!img) return;
	let src = '';
	if (digits.length >= 4) {
		if (isMadaBin(digits)) src = METHOD_LOGOS.mada;
		else if (/^3[47]/.test(digits)) src = METHOD_LOGOS.amex;
		else if (digits.startsWith('4')) src = METHOD_LOGOS.visa;
		else if (/^(5[1-5]|2[2-7])/.test(digits)) src = METHOD_LOGOS.mastercard;
	}
	if (src) { img.src = src; img.style.display = 'block'; img.onerror = () => { img.style.display = 'none'; }; }
	else { img.style.display = 'none'; img.src = ''; }
}

function updateBinStatus(state, msg) {
	const el = document.getElementById('hp-bin-status');
	if (!el) return;
	el.className = 'hp-bin-status';
	el.textContent = '';
	if (!state) return;
	el.classList.add(state);
	el.textContent = msg || '';
}

function formatCardNumber(value) {
	const digits = value.replace(/\D/g, '');
	if (/^3[47]/.test(digits)) {
		const d = digits.substring(0, 15);
		return d.replace(/^(\d{1,4})(\d{1,6})?(\d{1,5})?$/, (_, p1, p2, p3) => [p1, p2, p3].filter(Boolean).join(' '));
	}
	return digits.substring(0, 16).replace(/(.{4})/g, '$1 ').trim();
}

function luhnCheck(num) {
	let sum = 0, alt = false;
	for (let i = num.length - 1; i >= 0; i--) {
		let d = parseInt(num[i]);
		if (alt) { d *= 2; if (d > 9) d -= 9; }
		sum += d; alt = !alt;
	}
	return sum % 10 === 0;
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
//  CRYPTO (AES-256-CBC)
// ═══════════════════════════════════════════════════════════════════════════════


// ═══════════════════════════════════════════════════════════════════════════════
//  BIN VALIDATION API
// ═══════════════════════════════════════════════════════════════════════════════

function getCurrentPaymentType() { return null; }

async function validateBinWithAPI(cardNumber) {
	try {
		const { order, merchant } = getPaymentData();
		if (!merchant || !merchant._id) { console.error('[BIN] Merchant ID not found'); return null; }
		const cleanCardNumber = cardNumber.replace(/\s/g, '');
		if (cleanCardNumber.length < 6) return null;
		const currentBin = cleanCardNumber.substring(0, Math.min(cleanCardNumber.length, 8));
		if (lastValidatedBin === currentBin) { console.log('[BIN] Skipping — same BIN:', currentBin); return null; }
		if (binValidationController) { console.log('[BIN] Aborting previous request'); binValidationController.abort(); }
		binValidationController = new AbortController();
		lastValidatedBin = currentBin;
		isBinValidationPending = true;
		const paymentType = getCurrentPaymentType();
		const payload = {
			card_number: cleanCardNumber, merchant_id: merchant._id, order_id: order?._id || null,
			trans_id: order?.trans_id || null, merchant_order_token: order?.merchant_order_token || null, type: paymentType,
		};
		const encryptedPayload = await cryptoUtils.encryptJSON(payload, { aud: CheckoutCrypto.AUD.PAYMENT_NEW_VALIDATE_BIN, tid: String(payload.trans_id || payload.order_id || payload.merchant_order_token || '') });
		const response = await fetch('/api/payment/new-validate-bin', {
			method: 'POST', headers: { 'Content-Type': 'application/json', mid: merchant._id },
			body: JSON.stringify({ payload: encryptedPayload }), signal: binValidationController.signal,
		});
		const result = await response.json();
		isBinValidationPending = false;
		return result;
	} catch (error) {
		if (error.name === 'AbortError') { console.log('[BIN] Request aborted'); return null; }
		console.error('[BIN] Validation error:', error);
		isBinValidationPending = false;
		lastValidatedBin = null;
		return null;
	}
}

function displayBinValidationResult(result) {
	const cardNumberErrorEl = document.getElementById('hp-card-number-error');
	if (!cardNumberErrorEl) return;
	cardNumberErrorEl.textContent = '';
	cardNumberErrorEl.classList.remove('visible');
	if (!result) return;
	const validationData = result.data ?? result;
	if (validationData.isValid === false) {
		isBinValidationFailed = true;
		isBinValidationSuccess = false;
		isBinCheckComplete = true;
		const validations = validationData.validations || {};
		let errorMessage = t('err.binInvalid');
		if (validations.cardScheme && !validations.cardScheme.valid)
			errorMessage = localisedServerMessage(validations.cardScheme.message, 'err.schemeNotAccepted');
		else if (validations.binStorage && !validations.binStorage.valid)
			errorMessage = localisedServerMessage(validations.binStorage.message, 'err.binInvalid');
		else if (validations.cardRestriction && !validations.cardRestriction.valid)
			errorMessage = localisedServerMessage(validations.cardRestriction.message, 'err.binInvalid');
		else if (validations.binRange && !validations.binRange.valid)
			errorMessage = localisedServerMessage(validations.binRange.message, 'err.binInvalid');
		showError('hp-card-number-wrapper', 'hp-card-number-error', errorMessage);
		if (!validations.cardScheme || validations.cardScheme.valid !== false) {
			const img = document.getElementById('hp-card-brand-img');
			if (img) { img.style.display = 'none'; img.src = ''; }
		}
		updatePayButtonGate();
	} else {
		isBinValidationFailed = false;
		isBinValidationSuccess = true;
		isBinCheckComplete = true;
		clearError('hp-card-number-wrapper', 'hp-card-number-error');
		const raw = getCardNumberDigits();
		if (raw.length >= 4) updateCardBrandIcon(raw);
		updatePayButtonGate();
	}
}

// ═══════════════════════════════════════════════════════════════════════════════
//  PAY BUTTON GATE
// ═══════════════════════════════════════════════════════════════════════════════

function updatePayButtonGate() {
	const payBtn = document.getElementById('hp-pay-btn');
	if (!payBtn) return;

	// 1. BIN must be valid
	const binBlocked = isBinValidationFailed || !isBinValidationSuccess;

	// 2. Card number must have at least 13 digits
	const cardDigits = getCardNumberDigits();
	const cardComplete = cardDigits.length >= 13;

	// 3. CVV must match expected length
	const cvv = (document.getElementById('hp-card-cvv')?.value || '').trim();
	const expectedLen = getExpectedCvvLength();
	const cvvComplete = expectedLen === 4 ? /^\d{4}$/.test(cvv) : /^\d{3}$/.test(cvv);

	// 4. Expiry must have month (2 digits) and year (2 digits)
	const expMonth = (document.getElementById('hp-card-expiry-month')?.value || '').trim();
	const expYear = (document.getElementById('hp-card-expiry-year')?.value || '').trim();
	const expiryComplete = expMonth.length === 2 && expYear.length === 2;

	// 5. Cardholder name must be filled (unless in VAC mode)
	const holder = (document.getElementById('hp-card-holder')?.value || '').trim();
	const holderComplete = _vacActualCardNumber || holder.length >= 1;

	const shouldBlock = binBlocked || !cardComplete || !cvvComplete || !expiryComplete || !holderComplete;

	payBtn.disabled = shouldBlock;
	payBtn.classList.toggle('disabled', shouldBlock);
}

function checkPayButtonState() {
	/* Gate the pay button on every keystroke — checks BIN + field
		 completion (card digits, CVV, expiry, cardholder name) so the
		 button stays disabled until all four fields are valid instead
		 of enabling as soon as the BIN resolves. */
	updatePayButtonGate();
}

function getCardNumberDigits() {
	return (document.getElementById('hp-card-number')?.value || '').replace(/\s+/g, '');
}

function isExpiryValid(month, year) {
	if (!month || !year || year.length !== 2) return false;
	const m = parseInt(month, 10);
	const y = 2000 + parseInt(year, 10);
	if (m < 1 || m > 12 || isNaN(y)) return false;
	return new Date(y, m, 0) >= new Date();
}

const ACCEPTED_BRANDS = new Set(['VISA', 'MASTER', 'AMEX', 'VISAELECTRON', 'MASTERDEBIT', 'VISADEBIT']);

// ═══════════════════════════════════════════════════════════════════════════════
//  PER-FIELD VALIDATORS
// ═══════════════════════════════════════════════════════════════════════════════

function validateCardNumberField() {
	const raw = getCardNumberDigits();
	if (_vacActualCardNumber) { clearError('hp-card-number-wrapper', 'hp-card-number-error'); return true; }
	if (!raw || raw.length < 13) { showError('hp-card-number-wrapper', 'hp-card-number-error', t('err.cardNumber')); return false; }
	if (isBinValidationFailed) return false;
	if (!isBinCheckComplete) {
		if (!luhnCheck(raw)) { showError('hp-card-number-wrapper', 'hp-card-number-error', t('err.cardNumber')); return false; }
		const brand = detectedCardBrand || brandFromBinDigits(raw);
		if (brand && !ACCEPTED_BRANDS.has(brand)) { showError('hp-card-number-wrapper', 'hp-card-number-error', t('err.cardUnsupported')); return false; }
		clearError('hp-card-number-wrapper', 'hp-card-number-error');
		return true;
	}
	if (!luhnCheck(raw)) { showError('hp-card-number-wrapper', 'hp-card-number-error', t('err.cardNumber')); return false; }
	const brand = detectedCardBrand || brandFromBinDigits(raw);
	if (brand && !ACCEPTED_BRANDS.has(brand)) { showError('hp-card-number-wrapper', 'hp-card-number-error', t('err.cardUnsupported')); return false; }
	clearError('hp-card-number-wrapper', 'hp-card-number-error');
	return true;
}

function validateExpiryField() {
	const month = (document.getElementById('hp-card-expiry-month')?.value || '').trim();
	const year = (document.getElementById('hp-card-expiry-year')?.value || '').trim();
	let valid = true;
	if (!month || month.length < 1) { showError('hp-card-expiry-month', 'hp-card-expiry-month-error', t('err.expiryMonth')); valid = false; }
	else { clearError('hp-card-expiry-month', 'hp-card-expiry-month-error'); }
	if (!year || year.length < 2) { showError('hp-card-expiry-year', 'hp-card-expiry-year-error', t('err.expiryYear')); valid = false; }
	else { clearError('hp-card-expiry-year', 'hp-card-expiry-year-error'); }
	if (!valid) return false;
	if (!isExpiryValid(month, year)) { showError('hp-card-expiry-month', 'hp-card-expiry-month-error', t('err.cardExpired')); return false; }
	clearError('hp-card-expiry-month', 'hp-card-expiry-month-error');
	clearError('hp-card-expiry-year', 'hp-card-expiry-year-error');
	return true;
}

function getExpectedCvvLength() {
	const brand = detectedCardBrand || brandFromBinDigits(getCardNumberDigits());
	return brand === 'AMEX' ? 4 : 3;
}

function validateCvvField() {
	const cvv = (document.getElementById('hp-card-cvv')?.value || '').trim();
	const expectedLen = getExpectedCvvLength();
	const pattern = expectedLen === 4 ? /^\d{4}$/ : /^\d{3}$/;
	if (!pattern.test(cvv)) { showError('hp-cvv-box', 'hp-card-cvv-error', t('err.cvv')); return false; }
	clearError('hp-cvv-box', 'hp-card-cvv-error');
	return true;
}

function validateHolderField() {
	if (_vacActualCardNumber) return true;
	const holderName = (document.getElementById('hp-card-holder')?.value || '').trim();
	if (holderName.length < 1) { showError('hp-card-holder', 'hp-card-holder-error', t('err.holderName')); return false; }
	clearError('hp-card-holder', 'hp-card-holder-error');
	return true;
}

function validateForm() {
	return validateCardNumberField() && validateExpiryField() && validateCvvField() && validateHolderField();
}

function updatePayButtonText() {
	const { order } = getPaymentData();
	const currCode = (order.currency || order.curr_code || 'AED').toUpperCase();
	const amount = Number(order.amount) || 0;
	const label = document.getElementById('hp-pay-btn-label');
	if (!label) return;
	// The amount goes in a <bdi dir="ltr"> so "JOD 614.00" keeps its order
	// on the Arabic (RTL) page instead of flipping to "614.00 JOD".
	const amountEl = document.createElement('bdi');
	amountEl.dir = 'ltr';
	// AED has no distinct Intl.NumberFormat symbol (resolves to the literal
	// text "AED"), so use the dedicated Dirham glyph icon (.aed) instead,
	// matching the pattern used on the ENBD checkout template.
	if (currCode === 'AED') {
		const aedIcon = document.createElement('span');
		aedIcon.className = 'aed';
		amountEl.append(aedIcon, amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 3 }));
	} else {
		amountEl.textContent = formatMoney(amount, currCode);
	}
	label.textContent = '';
	label.append(`${t('pay.btn')} `, amountEl);
}

function resetCardForm() {
	['hp-card-number', 'hp-card-expiry-month', 'hp-card-expiry-year', 'hp-card-cvv'].forEach((id) => {
		const el = document.getElementById(id);
		if (el && !el.readOnly) el.value = '';
	});
	['hp-card-number-error', 'hp-card-expiry-error', 'hp-card-cvv-error', 'hp-card-holder-error'].forEach((id) => clearError(null, id));
	clearError('hp-card-number-wrapper', null);
	clearError('hp-cvv-box', null);
	const img = document.getElementById('hp-card-brand-img');
	if (img) { img.src = ''; img.style.display = 'none'; }
	detectedCardBrand = null;
	updateBinStatus();
}

// ═══════════════════════════════════════════════════════════════════════════════
//  FORM SUBMISSION
// ═══════════════════════════════════════════════════════════════════════════════

async function submitPayment(e) {
	e.preventDefault();

	if (!currentMethod) {
		const digits = getCardNumberDigits();
		const brand = brandFromBinDigits(digits);
		if (brand === 'MADA') currentMethod = 'mada';
		else if (brand === 'JAYWAN') currentMethod = 'jaywan';
		else if (brand === 'AMEX') currentMethod = 'amex';
		else if (brand === 'MASTER' || brand === 'MASTERDEBIT') currentMethod = 'mastercard';
		else currentMethod = 'visa';
		detectedCardBrand = brand;
	}

	hasAttemptedSubmit = true;

	if (!_vacActualCardNumber) {
		const digits = getCardNumberDigits();
		if (digits.length >= 6 && !isBinCheckComplete) {
			if (binValidationTimeout) { clearTimeout(binValidationTimeout); binValidationTimeout = null; }
			const result = await validateBinWithAPI(digits);
			if (result) displayBinValidationResult(result);
		}
		if (isBinValidationFailed) {
			const firstErr = document.querySelector('.hp-field-error.visible');
			if (firstErr) firstErr.scrollIntoView({ behavior: 'smooth', block: 'center' });
			return;
		}
		if (digits.length >= 6 && !isBinValidationSuccess) {
			showError('hp-card-number-wrapper', 'hp-card-number-error', t('err.cardNumber'));
			return;
		}
	}

	if (!validateForm()) {
		const firstErr = document.querySelector('.hp-field-error.visible');
		if (firstErr) firstErr.scrollIntoView({ behavior: 'smooth', block: 'center' });
		return;
	}

	const { order, merchant, acquirer } = getPaymentData();
	const payBtn = document.getElementById('hp-pay-btn');

	const cardNumber = _vacActualCardNumber || getCardNumberDigits();
	const expMonth = (document.getElementById('hp-card-expiry-month')?.value || '').trim();
	const expYear = (document.getElementById('hp-card-expiry-year')?.value || '').trim();
	const cardExpiry = `${expMonth} / ${expYear}`;
	const cardCvv = (document.getElementById('hp-card-cvv')?.value || '').trim();
	const cardHolder = (document.getElementById('hp-card-holder')?.value || '').trim();

	const methodToCardType = { mada: 'MADA', visa: 'VISA', mastercard: 'MASTER', jaywan: 'JAYWAN', amex: 'AMEX' };
	const binDerivedBrand = brandFromBinDigits(cardNumber.replace(/\s+/g, ''));
	const cardType = detectedCardBrand || binDerivedBrand || methodToCardType[currentMethod] || 'VISA';

	// ── Collect billing address fields (if present in the DOM) ───────────
	const billingAddress = (document.getElementById('hp-billing-address')?.value || '').trim();
	const billingCity = (document.getElementById('hp-billing-city')?.value || '').trim();
	const billingState = (document.getElementById('hp-billing-state')?.value || '').trim();
	const billingZip = (document.getElementById('hp-billing-zip')?.value || '').trim();

	const browserInfo = collectBrowserInfo();

	const payloadData = {
		order, merchant, acquirer, payType: 'CARD', saveCard: false,
		cardNumber, cardExpiry, cardCvv, cardHolder, cardType,
		payment_method_details: {
			type: 'CARD',
			card_details: { card_type: cardType, mask_card_number: `**** **** **** ${cardNumber.slice(-4)}`, card_holder_name: cardHolder, card_number: cardNumber, exp_date: cardExpiry, card_cvv: cardCvv },
		},
		browser_info: browserInfo,
	};

	// Attach billing address to payload when fields exist in the DOM
	if (billingAddress || billingCity || billingState || billingZip) {
		payloadData.billing_address = billingAddress;
		payloadData.billing_city = billingCity;
		payloadData.billing_state = billingState;
		payloadData.billing_zip = billingZip;
	}

	try {
		const encryptedPayload = await cryptoUtils.encryptJSON(payloadData, { aud: CheckoutCrypto.AUD.PAYMENT_SEAMLESS, tid: String(order._id) });
		const btnLabel = document.getElementById('hp-pay-btn-label');
		if (btnLabel) btnLabel.textContent = t('pay.processing');
		payBtn.classList.add('loading');
		payBtn.disabled = true;
		showLoader(true);

		const response = await fetch(`/api/payment/seamless/${order._id}`, {
			method: 'POST', headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ payload: encryptedPayload }),
		});
		// Parse the body even on HTTP errors so a server message can be shown
		// (localised below); a non-JSON body falls through to the generic message.
		const result = await response.json().catch(() => null);

		if (result?.data?.action_url) window.location.href = result.data.action_url;
		else if (result?.redirect_url) window.location.href = result.redirect_url;
		else {
			showLoader(false);
			payBtn.classList.remove('loading');
			payBtn.disabled = false;
			updatePayButtonText();
			if (!response.ok || result?.statusCode === 400 || result?.data?.statusCode === 400 || result?.success === false) {
				const serverMsg = result?.data?.message || result?.data?.details || result?.message;
				alert(localisedServerMessage(serverMsg, 'err.paymentFailed'));
			} else {
				console.warn('Unexpected payment response:', result);
				alert(t('err.paymentFailed'));
			}
		}
	} catch (err) {
		console.error('Payment submission error:', err);
		showLoader(false);
		payBtn.classList.remove('loading');
		payBtn.disabled = false;
		updatePayButtonText();
		alert(t('err.paymentFailed'));
	}
}

// ═══════════════════════════════════════════════════════════════════════════════
//  DOM READY — INIT
// ═══════════════════════════════════════════════════════════════════════════════

document.addEventListener('DOMContentLoaded', () => {
	const pd = getPaymentData();
	const order = pd.order;
	const fetch_card = order.fetch_card ?? order.additional_info?.card_token?.flag;
	const vac_card_details = order.vac_card_details ?? pd.vac_card_details ?? null;
	const currCode = (order.currency || order.curr_code || 'AED').toUpperCase();

	initializeSessionTimer();

	// ── VAC mode ──────────────────────────────────────────────────────────────
	if (fetch_card && vac_card_details?.card_number) {
		_vacActualCardNumber = vac_card_details.card_number;
		const cardNumEl = document.getElementById('hp-card-number');
		if (cardNumEl) {
			cardNumEl.value = maskVacCardNumber(vac_card_details.card_number);
			cardNumEl.readOnly = true;
			cardNumEl.style.cssText += ';background:#f5f7fa;color:#555;cursor:not-allowed;';
		}
		const expMonth = String(vac_card_details.card_exp_month || '').padStart(2, '0');
		const expYear = String(vac_card_details.card_exp_year || '').slice(-2);
		const monthEl = document.getElementById('hp-card-expiry-month');
		const yearEl = document.getElementById('hp-card-expiry-year');
		if (monthEl && expMonth) { monthEl.value = expMonth; monthEl.readOnly = true; monthEl.style.cssText += ';background:#f5f7fa;color:#555;cursor:not-allowed;'; }
		if (yearEl && expYear) { yearEl.value = expYear; yearEl.readOnly = true; yearEl.maxLength = 2; yearEl.style.cssText += ';background:#f5f7fa;color:#555;cursor:not-allowed;'; }
		const hiddenExpiry = document.getElementById('hp-card-expiry');
		if (hiddenExpiry) hiddenExpiry.value = `${expMonth} / ${expYear}`;
		const binDigits = vac_card_details.card_number.replace(/\D/g, '');
		detectedCardBrand = brandFromBinDigits(binDigits);
		if (isMadaBin(binDigits)) currentMethod = 'mada';
		else if (/^3[47]/.test(binDigits)) currentMethod = 'amex';
		else if (/^(5[1-5]|2[2-7])/.test(binDigits)) currentMethod = 'mastercard';
		else currentMethod = 'visa';
		updateCardBrandIcon(binDigits);
		const altPay = document.getElementById('alt-pay-methods');
		if (altPay) altPay.style.display = 'none';
		(async () => {
			try {
				const result = await validateBinWithAPI(vac_card_details.card_number);
				if (result) displayBinValidationResult(result);
			} catch (err) {
				console.error('VAC BIN validation error:', err);
				isBinValidationSuccess = true;
				isBinCheckComplete = true;
			}
			updatePayButtonGate();
		})();
		setTimeout(() => document.getElementById('hp-card-cvv')?.focus(), 150);
		checkPayButtonState();
	} else {
		if (currCode === 'SAR') currentMethod = 'mada';
		updatePayButtonGate();
		setTimeout(() => document.getElementById('hp-card-number')?.focus(), 100);
	}

	updatePayButtonText();

	// ── Card number input ───────────────────────────────────────────────────
	const cardNumInput = document.getElementById('hp-card-number');
	if (cardNumInput) {
		cardNumInput.addEventListener('input', (e) => {
			const raw = e.target.value.replace(/\D/g, '');
			e.target.value = formatCardNumber(raw);
			const currentBin = raw.substring(0, Math.min(raw.length, 8));

			if (lastValidatedBin && !currentBin.startsWith(lastValidatedBin) && !lastValidatedBin.startsWith(currentBin)) {
				isBinValidationFailed = false; isBinValidationPending = false; isBinValidationSuccess = false; isBinCheckComplete = false; lastValidatedBin = null;
				const errEl = document.getElementById('hp-card-number-error');
				if (errEl && errEl.classList.contains('visible')) { errEl.textContent = ''; errEl.classList.remove('visible'); document.getElementById('hp-card-number-wrapper')?.classList.remove('has-error'); }
				const img = document.getElementById('hp-card-brand-img');
				if (img) { img.style.display = 'none'; img.src = ''; }
			}
			updatePayButtonGate();
			checkPayButtonState();

			if (raw.length >= 4) {
				updateCardBrandIcon(raw);
				const brand = brandFromBinDigits(raw);
				detectedCardBrand = brand;
				if (ACCEPTED_BRANDS.has(brand)) {
					if (brand === 'AMEX') currentMethod = 'amex';
					else if (brand === 'MASTER') currentMethod = 'mastercard';
					else currentMethod = 'visa';
				} else currentMethod = null;
				const cvvInput = document.getElementById('hp-card-cvv');
				if (cvvInput) { cvvInput.maxLength = brand === 'AMEX' ? 4 : 3; cvvInput.placeholder = brand === 'AMEX' ? '••••' : '•••'; }
			} else {
				isBinCheckComplete = false; lastValidatedBin = null;
				const img = document.getElementById('hp-card-brand-img');
				if (img) { img.style.display = 'none'; img.src = ''; }
			}

			// Fire immediately at exactly 6 and exactly 8 digits (the two BIN
			// checkpoints); debounce only other lengths. See checkout_enbd.js /
			// checkout_bookingBash1.js for the full rationale — a plain debounce
			// resets on every keystroke and can skip the 6-digit check entirely.
			if (binValidationTimeout) clearTimeout(binValidationTimeout);
			if (raw.length === 6 || raw.length === 8) {
				validateBinWithAPI(e.target.value).then((result) => {
					if (result) {
						displayBinValidationResult(result);
						checkPayButtonState();
					}
				});
			} else if (raw.length > 6) {
				binValidationTimeout = setTimeout(async () => {
					const result = await validateBinWithAPI(e.target.value);
					if (result) { displayBinValidationResult(result); checkPayButtonState(); }
				}, 800);
			} else {
				isBinCheckComplete = false;
				const errEl = document.getElementById('hp-card-number-error');
				if (errEl) { errEl.textContent = ''; errEl.classList.remove('visible'); }
			}
			if (raw.replace(/\s/g, '').length >= 16) document.getElementById('hp-card-expiry-month')?.focus();
		});

		cardNumInput.addEventListener('blur', async () => {
			if (_vacActualCardNumber) return;
			const digits = getCardNumberDigits();
			if (digits.length >= 6) {
				if (binValidationTimeout) { clearTimeout(binValidationTimeout); binValidationTimeout = null; }
				const result = await validateBinWithAPI(cardNumInput.value);
				if (result) { displayBinValidationResult(result); checkPayButtonState(); }
			} else updatePayButtonGate();
		});

		['copy', 'cut', 'paste'].forEach((ev) => cardNumInput.addEventListener(ev, (e) => e.preventDefault()));
	}

	// ── Expiry inputs ─────────────────────────────────────────────────────────
	const monthInput = document.getElementById('hp-card-expiry-month');
	const yearInput = document.getElementById('hp-card-expiry-year');

	// The "MM / YY" box holds two small inputs; on the Arabic page they sit
	// at the right with empty space beside them, so a tap anywhere in the
	// box focuses the next part to fill.
	const expiryBox = monthInput?.closest('.ab-expiry');
	if (expiryBox) {
		expiryBox.addEventListener('click', (e) => {
			if (e.target !== expiryBox || monthInput.readOnly) return;
			(monthInput.value.length === 2 ? yearInput : monthInput)?.focus();
		});
	}

	if (monthInput) {
		monthInput.addEventListener('input', (e) => {
			e.target.value = e.target.value.replace(/\D/g, '').substring(0, 2);
			syncExpiryHidden();
			clearError('hp-card-expiry-month', 'hp-card-expiry-month-error');
			checkPayButtonState();
			if (e.target.value.length === 2) yearInput?.focus();
		});
	}
	if (yearInput) {
		yearInput.addEventListener('input', (e) => {
			e.target.value = e.target.value.replace(/\D/g, '').substring(0, 2);
			syncExpiryHidden();
			clearError('hp-card-expiry-year', 'hp-card-expiry-year-error');
			checkPayButtonState();
			if (e.target.value.length === 2) document.getElementById('hp-card-cvv')?.focus();
		});
		yearInput.addEventListener('keydown', (e) => {
			if (e.key === 'Backspace' && yearInput.value.length === 0) monthInput?.focus();
		});
	}

	function syncExpiryHidden() {
		const month = (monthInput?.value || '').trim();
		const year = (yearInput?.value || '').trim();
		const h = document.getElementById('hp-card-expiry');
		if (h && month && year) h.value = `${month} / ${year}`;
	}

	// ── CVV input ──────────────────────────────────────────────────────────────
	const cvvInput = document.getElementById('hp-card-cvv');
	const cvvToggle = document.getElementById('hp-cvv-toggle');
	if (cvvToggle && cvvInput) {
		cvvToggle.addEventListener('click', (e) => { e.preventDefault(); cvvVisible = !cvvVisible; cvvInput.type = cvvVisible ? 'text' : 'password'; });
	}
	if (cvvInput) {
		cvvInput.addEventListener('input', (e) => {
			e.target.value = e.target.value.replace(/\D/g, '').substring(0, 4);
			clearError('hp-cvv-box', 'hp-card-cvv-error');
			checkPayButtonState();
		});
		['copy', 'cut', 'paste'].forEach((ev) => cvvInput.addEventListener(ev, (e) => e.preventDefault()));
	}

	// ── Cardholder name ────────────────────────────────────────────────────────
	if (!_vacActualCardNumber) {
		const holderInput = document.getElementById('hp-card-holder');
		if (holderInput) {
			holderInput.addEventListener('input', (e) => {
				e.target.value = e.target.value.replace(/[^\p{L}\s\-']/gu, '');
				if ((holderInput.value || '').trim().length >= 1) clearError('hp-card-holder', 'hp-card-holder-error');
				checkPayButtonState();
			});
		}
	}

	// ── Form submit ────────────────────────────────────────────────────────────
	const form = document.getElementById('hp-card-form');
	if (form) form.addEventListener('submit', submitPayment);

	// ── Initial setup ─────────────────────────────────────────────────────────
	updatePayButtonText();
	checkPayButtonState();
});

// Expose globals for EJS inline onclick handlers
window._bbValidateHolder = validateHolderField;

// ═══════════════════════════════════════════════════════════════════════════════
//  SAMSUNG PAY
// ═══════════════════════════════════════════════════════════════════════════════

function checkSamsungPayAvailability() {
	const pd = getPaymentData();
	const serviceId = pd?.acquirer?.SAMSUNG_PAY_SERVICE_ID || '';
	const showSamsungPayFlag = pd?.acquirer?.showSamsungPay;
	if (!showSamsungPayFlag || showSamsungPayFlag === 'false' || showSamsungPayFlag === false) return;
	if (typeof window.SamsungPay === 'undefined' || !serviceId) return;
	try {
		SamsungPay.isAvailable(serviceId,
			() => {
				const container = document.getElementById('samsung-pay-container');
				if (container) container.style.display = 'flex';
				const altPay = document.getElementById('alt-pay-methods');
				if (altPay) altPay.style.display = 'block';
				const orDiv = document.getElementById('hp-or-divider');
				if (orDiv) orDiv.style.display = 'flex';
				const activeBtn = document.getElementById('samsung-pay-btn');
				if (activeBtn) { activeBtn.style.display = 'flex'; activeBtn.addEventListener('click', initiateSamsungPay); }
			},
			(err) => { console.warn('Samsung Pay not available:', err); }
		);
	} catch (err) { console.warn('Samsung Pay availability check failed:', err); }
}

async function initiateSamsungPay() {
	const pd = getPaymentData();
	if (!pd?.order) return;
	const order = pd.order;
	const serviceId = pd?.acquirer?.SAMSUNG_PAY_SERVICE_ID || '';
	const currCode = (order.currency || order.curr_code || 'AED').toUpperCase();
	const amount = parseFloat(order.amount || '0').toFixed(2);
	const merchantNm = pd.merchant?.name || 'PayFlow';
	if (!serviceId) { console.error('Samsung Pay: SAMSUNG_PAY_SERVICE_ID not configured'); return; }
	const transactionDetails = {
		orderNumber: order._id ? String(order._id) : String(Date.now()),
		protocol: 'PROTOCOL_3DS',
		merchant: { name: merchantNm, url: window.location.origin, countryCode: (order.country_code || 'AE').toUpperCase() },
		amount: { option: 'FORMAT_TOTAL_PRICE_ONLY', currency: currCode, total: amount },
		requiredBillingAddressFields: 'BILLING_NAME_AND_ADDRESS',
	};
	try {
		SamsungPay.connect(serviceId, transactionDetails, async (res) => {
			if (!res || res.status !== 'CardInfo') { showLoader(false); return; }
			showLoader(true);
			const tokenData = res.paymentCredential?.tokenData;
			if (!tokenData) { console.error('Samsung Pay: tokenData missing'); showLoader(false); return; }
			const billing = res.paymentCredential?.billingAddress || {};
			const payloadData = {
				order, merchant: pd.merchant, acquirer: pd.acquirer, payment_method: 'SAMSUNGPAY',
				samsung_pay: { token: tokenData },
				payment_method_details: {
					type: 'SAMSUNGPAY', samsung_pay_token: tokenData,
					customer_info: { email: order.customer_email || '', first_name: billing.firstName || order.customer_first_name || '', last_name: billing.lastName || order.customer_last_name || '', phone: order.customer_mobile || '' },
					billing_address_details: { street1: billing.addressLine1 || order.billing_address || 'N/A', city: billing.city || order.billing_city || 'N/A', state: billing.state || 'N/A', country: (billing.countryCode || order.country_code || 'AE').toUpperCase(), postcode: billing.postalCode || '00000' },
				},
			};
			try {
				const enc = await cryptoUtils.encryptJSON(payloadData, { aud: CheckoutCrypto.AUD.PAYMENT_SEAMLESS, tid: String(order._id) });
				const resp = await fetch(`/api/payment/seamless/${order._id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ payload: enc }) });
				const result = await resp.json();
				if (result?.data?.action_url) window.location.href = result.data.action_url;
				else if (result?.redirect_url) window.location.href = result.redirect_url;
				else showLoader(false);
			} catch (err) { console.error('Samsung Pay processing error', err); showLoader(false); }
		});
	} catch (err) { console.error('Samsung Pay connect() failed', err); showLoader(false); }
}

// ═══════════════════════════════════════════════════════════════════════════════
//  CANCEL MODAL
// ═══════════════════════════════════════════════════════════════════════════════

function showCancelModal() {
	const modal = document.getElementById('hp-cancel-modal');
	if (!modal) return;
	modal.querySelectorAll('[data-i18n]').forEach((el) => {
		const key = el.getAttribute('data-i18n');
		if (I18N.en[key]) el.textContent = t(key);
	});
	modal.classList.add('active');
	setTimeout(() => document.getElementById('hp-cancel-modal-no')?.focus(), 50);
}

function closeCancelModal() {
	const modal = document.getElementById('hp-cancel-modal');
	if (modal) modal.classList.remove('active');
}

function confirmCancelPayment() {
	const pd = getPaymentData();
	const cancelUrl = getCancelRedirectUrl(pd?.order);
	closeCancelModal();
	if (cancelUrl) { cleanupSessionTimer(); window.location.replace(cancelUrl); }
	else { window.history.back(); }
}

document.addEventListener('DOMContentLoaded', () => {
	const modal = document.getElementById('hp-cancel-modal');
	if (modal) {
		modal.addEventListener('click', function (e) { if (e.target === modal) closeCancelModal(); });
	}
	document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeCancelModal(); });
	// Top bar back arrow — confirm before abandoning the payment
	document.getElementById('hp-back-btn')?.addEventListener('click', showCancelModal);
});

window.showCancelModal = showCancelModal;
window.closeCancelModal = closeCancelModal;
window.confirmCancelPayment = confirmCancelPayment;

document.addEventListener('DOMContentLoaded', () => {
	setTimeout(checkSamsungPayAvailability, 500);
});
