// ============================================================
//  Booking Bash Seamless Checkout – checkout_bookingBash.js
//  Supports: MADA / VISA / Mastercard | EN + AR (RTL/LTR)
//
//  UI Changes (new design):
//   - Card number: single full-width input with brand logo inside
//   - Expiry: two separate inputs (Month | Year)
//   - CVV: single input with info icon
//   - Inline error messages shown below each field on blur/submit
// ============================================================

'use strict';

// ── MADA BINs ────────────────────────────────────────────────────────────────
const MADA_BINS_6 = new Set([
	'588845',
	'440647',
	'440795',
	'446404',
	'457865',
	'968208',
	'588846',
	'493428',
	'539931',
	'558848',
	'557606',
	'968210',
	'636120',
	'417633',
	'468540',
	'468541',
	'468542',
	'468543',
	'968201',
	'446393',
	'409201',
	'458456',
	'484783',
	'968205',
	'462220',
	'455708',
	'588848',
	'455036',
	'968203',
	'486094',
	'486095',
	'486096',
	'504300',
	'440533',
	'489318',
	'489319',
	'445564',
	'968211',
	'401757',
	'410685',
	'406996',
	'432328',
	'428671',
	'428672',
	'428673',
	'968206',
	'446672',
	'543357',
	'434107',
	'407197',
	'407395',
	'412565',
	'431361',
	'604906',
	'521076',
	'588850',
	'968202',
	'529415',
	'535825',
	'543085',
	'524130',
	'554180',
	'549760',
	'588849',
	'968209',
	'524514',
	'529741',
	'537767',
	'535989',
	'536023',
	'513213',
	'520058',
	'585265',
	'588983',
	'588982',
	'589005',
	'508160',
	'531095',
	'530906',
	'532013',
	'605141',
	'968204',
	'422817',
	'422818',
	'422819',
	'428331',
	'483010',
	'483011',
	'483012',
	'589206',
	'968207',
	'419593',
	'439954',
	'530060',
	'531196',
]);

const MADA_BINS_8 = new Set([
	'45488707',
	'40177800',
	'49098000',
	'40545400',
	'49098001',
	'40719700',
	'40739500',
	'53973776',
	'52166100',
	'22402030',
	'22337902',
	'22337986',
	'45501701',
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
	visa: '/images/png/cards-icons/logo-visa.svg',
	mastercard: '/images/png/cards-icons/mastercard_PNG7.png',
	amex: '/images/png/cards-icons/AmericanExpress.png',
};

const MADA_FALLBACK = '/images/png/cards-icons/Visa.png';

// ── i18n strings ─────────────────────────────────────────────────────────────
const I18N = {
	en: {
		'nav.title': 'Payment',
		'err.cardNumber': 'Enter a valid card number',
		'err.cardUnsupported': "This card isn't supported",
		'err.expiryMonth': 'Enter the expiry month',
		'err.expiryYear': 'Enter the expiry year',
		'err.cvv': 'Enter a valid security code',
		'err.holderFirst': "Enter the cardholder's first name",
		'err.holderLast': "Enter the cardholder's last name",
		'err.cardExpired': 'This card has expired.',
		'bin.checking': 'Verifying card…',
		'pay.btn': 'PAY',
		'pay.processing': 'PROCESSING…',
		'loader.title': 'Processing Payment',
		'loader.sub': 'Please do not close this window…',
		'modal.cancelTitle': 'Cancel Payment?',
		'modal.cancelDesc': 'Are you sure you want to cancel? Your payment will not be processed.',
		'modal.no': 'No, Continue',
		'modal.yes': 'Yes, Cancel',
	},
	ar: {
		'nav.title': 'الدفع',
		'err.cardNumber': 'يرجى إدخال رقم بطاقة صحيح.',
		'err.cardUnsupported': 'هذه البطاقة غير مدعومة.',
		'err.expiryMonth': 'يرجى إدخال الشهر',
		'err.expiryYear': 'يرجى إدخال السنة',
		'err.cvv': 'يرجى إدخال رمز CVV صحيح.',
		'err.holderFirst': 'يرجى إدخال الاسم الأول لحامل البطاقة.',
		'err.holderLast': 'يرجى إدخال اسم العائلة لحامل البطاقة.',
		'err.cardExpired': 'انتهت صلاحية هذه البطاقة.',
		'bin.checking': 'جارٍ التحقق من البطاقة…',
		'pay.btn': 'ادفع',
		'pay.processing': 'جارٍ المعالجة…',
		'loader.title': 'جارٍ معالجة الدفع',
		'loader.sub': 'الرجاء عدم إغلاق هذه النافذة…',
		'modal.cancelTitle': 'إلغاء الدفع؟',
		'modal.cancelDesc': 'هل أنت متأكد أنك تريد الإلغاء؟ لن تتم معالجة دفعتك.',
		'modal.no': 'لا، متابعة',
		'modal.yes': 'نعم، إلغاء',
	},
};

// ── State ─────────────────────────────────────────────────────────────────────
let currentLang = 'en';
let currentMethod = null;
let cvvVisible = false;
let billingOpen = false;
let detectedCardBrand = null;
let hasAttemptedSubmit = false;

// VAC mode
let _vacActualCardNumber = null;

// Session timeout
const DEFAULT_SESSION_TIMEOUT_SECONDS = 180;
let sessionDurationMs = DEFAULT_SESSION_TIMEOUT_SECONDS * 1000;
let sessionTimerInterval = null;
let sessionStartTime = null;
let SESSION_STORAGE_KEY = 'booking_bash_session_start_time';
let sessionExpiryHandled = false;

// ── BIN validation state ──────────────────────────────────────────────────────
let binValidationTimeout = null; // debounce handle
let lastValidatedBin = null; // last 8-digit BIN sent to API (dedup guard)
let binValidationController = null; // AbortController for cancelling stale in-flight requests
let isBinValidationFailed = false; // API returned isValid=false
let isBinValidationPending = false; // API call in-flight
let isBinValidationSuccess = false; // API returned isValid=true
let isBinCheckComplete = false; // API call finished (either result)

// ── Helpers – i18n ────────────────────────────────────────────────────────────
function t(key) {
	return (I18N[currentLang] || I18N.en)[key] || key;
}

function applyTranslations() {
	document.querySelectorAll('[data-i18n]').forEach((el) => {
		const val = (I18N[currentLang] || I18N.en)[el.getAttribute('data-i18n')];
		if (val) el.textContent = val;
	});
	updatePayButtonText();
}

// ── Language switcher ────────────────────────────────────────────────────────
function switchLang(lang) {
	if (lang === currentLang) return;
	currentLang = lang;
	// Sync the inline IIFE's own currentLang (seamless_bookingBash1.ejs inline script)
	if (typeof window._bbSetLang === 'function') window._bbSetLang(lang);
	const html = document.getElementById('hp-html');
	html.setAttribute('lang', lang);
	html.setAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
	document.getElementById('btn-lang-en').classList.toggle('active', lang === 'en');
	document.getElementById('btn-lang-ar').classList.toggle('active', lang === 'ar');
	applyTranslations();
	// Re-render any error messages that are already visible so they appear in the new language
	refreshVisibleErrors();
}

function refreshVisibleErrors() {
	if (document.getElementById('hp-card-number-error')?.classList.contains('visible')) validateCardNumberField();
	if (
		document.getElementById('hp-card-expiry-month-error')?.classList.contains('visible') ||
		document.getElementById('hp-card-expiry-year-error')?.classList.contains('visible')
	)
		validateExpiryField();
	if (document.getElementById('hp-card-cvv-error')?.classList.contains('visible')) validateCvvField();
	if (document.getElementById('hp-card-holder-error')?.classList.contains('visible')) validateHolderField();
}

// ── Payment data parsing ─────────────────────────────────────────────────────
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

async function callCancelAPI(customMessage = null) {
	try {
		const { order, merchant } = getPaymentData();
		if (!order || !merchant) {
			return { success: false };
		}

		const cancelPayload = {
			transaction_id: order.trans_id || order._id || order.merchant_order_token,
			merchant_order_token: order.merchant_order_token,
		};

		if (customMessage) {
			cancelPayload.message = customMessage;
		}

		const response = await fetch(`/api/payment/cancel/byuser/${order.trans_id || order.merchant_order_token || ''}`, {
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
				cancelUrl: getCancelRedirectUrl(order),
			};
		}

		return {
			success: false,
			message: result.message || 'Failed to cancel transaction',
		};
	} catch (error) {
		console.error('Error cancelling transaction:', error);
		return {
			success: false,
			message: 'An error occurred while cancelling the transaction',
		};
	}
}

function cleanupSessionTimer() {
	if (sessionTimerInterval) {
		clearInterval(sessionTimerInterval);
		sessionTimerInterval = null;
	}

	if (SESSION_STORAGE_KEY) {
		sessionStorage.removeItem(SESSION_STORAGE_KEY);
	}

	sessionStartTime = null;
}

function initializeSessionTimer() {
	const { acquirer, order } = getPaymentData();

	// Resolve session timeout from acquirer credential (in minutes), convert to milliseconds
	const timeoutMinutes = Number(acquirer?.credential?.session_timeout ?? DEFAULT_SESSION_TIMEOUT_SECONDS / 60);
	const timeoutSeconds =
		Number.isFinite(timeoutMinutes) && timeoutMinutes > 0
			? Math.floor(timeoutMinutes * 60)
			: DEFAULT_SESSION_TIMEOUT_SECONDS;
	sessionDurationMs = timeoutSeconds * 1000;

	const transactionId = order?.trans_id || order?.merchant_order_token || order?._id || Date.now();
	SESSION_STORAGE_KEY = `booking_bash_session_start_time_${transactionId}`;
	const timerDisplay = document.getElementById('timer-display');
	const timerContainer = document.getElementById('session-timer');

	Object.keys(sessionStorage).forEach((key) => {
		if (key.startsWith('booking_bash_session_start_time_') && key !== SESSION_STORAGE_KEY) {
			sessionStorage.removeItem(key);
		}
	});

	const storedStartTime = Number(sessionStorage.getItem(SESSION_STORAGE_KEY));
	sessionStartTime = Number.isFinite(storedStartTime) && storedStartTime > 0 ? storedStartTime : Date.now();
	sessionStorage.setItem(SESSION_STORAGE_KEY, String(sessionStartTime));
	sessionExpiryHandled = false;

	const getRemainingSeconds = () => {
		const elapsedMs = Date.now() - sessionStartTime;
		const remainingMs = sessionDurationMs - elapsedMs;
		return Math.max(0, Math.floor(remainingMs / 1000));
	};

	const formatTime = (seconds) => {
		const minutes = Math.floor(seconds / 60);
		const secs = seconds % 60;
		return `${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
	};

	const renderTimer = () => {
		const remainingSeconds = getRemainingSeconds();
		if (timerDisplay) {
			timerDisplay.textContent = formatTime(remainingSeconds);
		}
		if (timerContainer) {
			timerContainer.classList.remove('warning', 'danger');
			if (remainingSeconds <= 60) {
				timerContainer.classList.add('danger');
			} else if (remainingSeconds <= 120) {
				timerContainer.classList.add('warning');
			}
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
			window.location.href = cancelUrl;
			return;
		}

		window.history.back();
	};

	const initialRemaining = renderTimer();
	if (initialRemaining <= 0) {
		handleSessionExpiry();
		return;
	}

	sessionTimerInterval = setInterval(() => {
		if (renderTimer() <= 0) {
			handleSessionExpiry();
		}
	}, 1000);

	const handleVisibilityChange = () => {
		if (!document.hidden && renderTimer() <= 0) {
			handleSessionExpiry();
		}
	};

	const handlePageShow = (event) => {
		if (event.persisted && renderTimer() <= 0) {
			handleSessionExpiry();
		}
	};

	document.addEventListener('visibilitychange', handleVisibilityChange);
	window.addEventListener('pageshow', handlePageShow);
}

// ── Loader ───────────────────────────────────────────────────────────────────
function showLoader(show) {
	const loader = document.getElementById('hp-loader');
	const checkout = document.getElementById('hp-checkout-container');
	if (show) {
		loader.classList.add('active');
		checkout.style.opacity = '0.4';
		checkout.style.pointerEvents = 'none';
	} else {
		loader.classList.remove('active');
		checkout.style.opacity = '';
		checkout.style.pointerEvents = '';
	}
}

// ── Screen management ─────────────────────────────────────────────────────────
function showScreen(id) {
	document.querySelectorAll('.hp-screen').forEach((s) => s.classList.remove('active'));
	const screen = document.getElementById(id);
	if (screen) screen.classList.add('active');
}

// ── Error helpers ─────────────────────────────────────────────────────────────
function showError(inputOrWrapperId, errorId, msg) {
	// Mark the input/wrapper with has-error class
	const el = document.getElementById(inputOrWrapperId);
	if (el) {
		if (el.tagName === 'INPUT') el.classList.add('error');
		else el.classList.add('has-error');
	}
	const errEl = document.getElementById(errorId);
	if (errEl) {
		errEl.textContent = msg;
		errEl.classList.add('visible');
	}
}

function clearError(inputOrWrapperId, errorId) {
	const el = document.getElementById(inputOrWrapperId);
	if (el) {
		if (el.tagName === 'INPUT') el.classList.remove('error');
		else el.classList.remove('has-error');
	}
	const errEl = document.getElementById(errorId);
	if (errEl) {
		errEl.textContent = '';
		errEl.classList.remove('visible');
	}
}

// ── BIN / card brand detection ───────────────────────────────────────────────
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

// ── Update the card brand logo inside the card number input ──────────────────
function updateCardBrandIcon(digits) {
	const img = document.getElementById('hp-card-brand-img');
	const slot = document.getElementById('hp-card-brand-slot');
	if (!img) return;

	let src = '';
	if (digits.length >= 4) {
		if (isMadaBin(digits)) src = METHOD_LOGOS.mada;
		else if (/^3[47]/.test(digits)) src = METHOD_LOGOS.amex;
		else if (digits.startsWith('4')) src = METHOD_LOGOS.visa;
		else if (/^(5[1-5]|2[2-7])/.test(digits)) src = METHOD_LOGOS.mastercard;
	}

	if (src) {
		img.src = src;
		img.style.display = 'block';
		img.onerror = () => {
			img.style.display = 'none';
		};
	} else {
		img.style.display = 'none';
		img.src = '';
	}
}

// ── BIN status display ────────────────────────────────────────────────────────
function updateBinStatus(state, msg) {
	const el = document.getElementById('hp-bin-status');
	if (!el) return;
	el.className = 'hp-bin-status';
	el.textContent = '';
	if (!state) return;
	el.classList.add(state);
	el.textContent = msg || '';
}

// ── Card number formatting ────────────────────────────────────────────────────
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

// ── Luhn check ────────────────────────────────────────────────────────────────
function luhnCheck(num) {
	let sum = 0,
		alt = false;
	for (let i = num.length - 1; i >= 0; i--) {
		let d = parseInt(num[i]);
		if (alt) {
			d *= 2;
			if (d > 9) d -= 9;
		}
		sum += d;
		alt = !alt;
	}
	return sum % 10 === 0;
}

// ── VAC card masking ──────────────────────────────────────────────────────────
function maskVacCardNumber(cardNumber) {
	const digits = (cardNumber || '').replace(/\D/g, '');
	if (digits.length < 10) return digits;
	const first6 = digits.substring(0, 6);
	const last4 = digits.substring(digits.length - 4);
	const middle = '*'.repeat(digits.length - 10);
	return (first6 + middle + last4).match(/.{1,4}/g)?.join(' ') || '';
}

// ── Browser fingerprint ───────────────────────────────────────────────────────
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

// ── Crypto ────────────────────────────────────────────────────────────────────

// ── BIN validation API ────────────────────────────────────────────────────────
// BookingBash1 has a single payment flow (no tab/radio selection), so we always
// allow any card type. Pass null to let the backend apply its own filtering.
function getCurrentPaymentType() {
	return null;
}

async function validateBinWithAPI(cardNumber) {
	try {
		const { order, merchant } = getPaymentData();

		if (!merchant || !merchant._id) {
			console.error('[BIN] Merchant ID not found');
			return null;
		}

		const cleanCardNumber = cardNumber.replace(/\s/g, '');

		// Only validate if we have at least 6 digits (BIN)
		if (cleanCardNumber.length < 6) return null;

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
		isBinValidationPending = true;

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

		const encryptedPayload = await cryptoUtils.encryptJSON(payload, { aud: CheckoutCrypto.AUD.PAYMENT_NEW_VALIDATE_BIN, tid: String(payload.trans_id || payload.order_id || payload.merchant_order_token || '') });

		const response = await fetch('/api/payment/new-validate-bin', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				mid: merchant._id,
			},
			body: JSON.stringify({ payload: encryptedPayload }),
			signal: binValidationController.signal,
		});

		const result = await response.json();
		isBinValidationPending = false;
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
		isBinValidationPending = false;
		lastValidatedBin = null; // allow retry
		return null;
	}
}

function displayBinValidationResult(result) {
	const cardNumberErrorEl = document.getElementById('hp-card-number-error');
	if (!cardNumberErrorEl) return;

	// Clear previous error
	cardNumberErrorEl.textContent = '';
	cardNumberErrorEl.classList.remove('visible');

	if (!result) {
		console.warn('[BIN] No result to display');
		return;
	}

	// The API wraps the payload in result.data (ApiResponse shape):
	// { success, data: { isValid, bin, validations: { binRange, cardRestriction, binStorage } } }
	const validationData = result.data ?? result; // fallback to top-level for safety

	if (validationData.isValid === false) {
		// ── Validation FAILED ──
		isBinValidationFailed = true;
		isBinValidationSuccess = false;
		isBinCheckComplete = true;

		const validations = validationData.validations || {};
		let errorMessage = 'Invalid card BIN';

		// Priority: cardScheme (card network not allowed for merchant)
		//        → binStorage (BIN not registered / not in merchant allow-list)
		//        → cardRestriction (specific card blocked by merchant)
		//        → binRange (merchant-level BIN range rule)
		if (validations.cardScheme && !validations.cardScheme.valid) {
			errorMessage = validations.cardScheme.message || 'Card scheme not accepted';
		} else if (validations.binStorage && !validations.binStorage.valid) {
			errorMessage = validations.binStorage.message || 'Invalid card BIN';
		} else if (validations.cardRestriction && !validations.cardRestriction.valid) {
			errorMessage = validations.cardRestriction.message || 'Invalid card BIN';
		} else if (validations.binRange && !validations.binRange.valid) {
			errorMessage = validations.binRange.message || 'Invalid card BIN';
		}

		// Show error on card number field (consistent for both VAC and normal flow)
		showError('hp-card-number-wrapper', 'hp-card-number-error', errorMessage);

		// Hide brand icon on BIN failure — but keep it visible for card scheme
		// blocks so the user can see which network was detected and rejected.
		if (!validations.cardScheme || validations.cardScheme.valid !== false) {
			const img = document.getElementById('hp-card-brand-img');
			if (img) {
				img.style.display = 'none';
				img.src = '';
			}
		}

		// Gate the pay button
		updatePayButtonGate();
	} else {
		// ── Validation PASSED ──
		isBinValidationFailed = false;
		isBinValidationSuccess = true;
		isBinCheckComplete = true;

		clearError('hp-card-number-wrapper', 'hp-card-number-error');

		// Show brand icon now that BIN is confirmed
		const raw = getCardNumberDigits();
		if (raw.length >= 4) updateCardBrandIcon(raw);

		// Re-gate pay button (may now enable it if all other fields are filled)
		updatePayButtonGate();
	}
}

// ── Pay button gate ───────────────────────────────────────────────────────────
// Enables/disables #hp-pay-btn based on BIN validation state.
// Called on every card-number input/blur and after BIN API returns.
function updatePayButtonGate() {
	const payBtn = document.getElementById('hp-pay-btn');
	if (!payBtn) return;

	// Block if BIN validation explicitly failed (applies to both VAC and normal flow)
	const shouldBlock = isBinValidationFailed || !isBinValidationSuccess;

	if (shouldBlock) {
		payBtn.disabled = true;
		payBtn.classList.add('disabled');
	} else {
		payBtn.disabled = false;
		payBtn.classList.remove('disabled');
	}
}

// ── Pay button state ──────────────────────────────────────────────────────────
function checkPayButtonState() {
	// After first submit attempt, re-run validation to clear resolved errors live
	if (!hasAttemptedSubmit) return;
	validateForm();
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

function isAcceptedBrand(brand) {
	return !brand || ACCEPTED_BRANDS.has(brand);
}

// ── Per-field validators (called on blur & submit) ────────────────────────────
function validateCardNumberField() {
	const raw = getCardNumberDigits();
	if (_vacActualCardNumber) {
		clearError('hp-card-number-wrapper', 'hp-card-number-error');
		return true;
	}
	// Basic length / Luhn check — but skip Luhn while BIN check is still pending
	// (we don't want to flash a Luhn error while the API is in-flight)
	if (!raw || raw.length < 13) {
		showError('hp-card-number-wrapper', 'hp-card-number-error', t('err.cardNumber'));
		return false;
	}
	// If BIN validation explicitly failed, keep that error showing and block submit
	if (isBinValidationFailed) {
		return false;
	}
	// If BIN check has not completed yet (in-flight or not triggered), run Luhn
	if (!isBinCheckComplete) {
		if (!luhnCheck(raw)) {
			showError('hp-card-number-wrapper', 'hp-card-number-error', t('err.cardNumber'));
			return false;
		}
		const brand = detectedCardBrand || brandFromBinDigits(raw);
		if (brand && !ACCEPTED_BRANDS.has(brand)) {
			showError('hp-card-number-wrapper', 'hp-card-number-error', t('err.cardUnsupported'));
			return false;
		}
		clearError('hp-card-number-wrapper', 'hp-card-number-error');
		return true;
	}
	// BIN check completed — must have succeeded to reach here (failed case caught above)
	if (!luhnCheck(raw)) {
		showError('hp-card-number-wrapper', 'hp-card-number-error', t('err.cardNumber'));
		return false;
	}
	const brand = detectedCardBrand || brandFromBinDigits(raw);
	if (brand && !ACCEPTED_BRANDS.has(brand)) {
		showError('hp-card-number-wrapper', 'hp-card-number-error', t('err.cardUnsupported'));
		return false;
	}
	clearError('hp-card-number-wrapper', 'hp-card-number-error');
	return true;
}

function validateExpiryField() {
	const month = (document.getElementById('hp-card-expiry-month')?.value || '').trim();
	const year = (document.getElementById('hp-card-expiry-year')?.value || '').trim();
	let valid = true;
	if (!month || month.length < 1) {
		showError('hp-card-expiry-month', 'hp-card-expiry-month-error', t('err.expiryMonth'));
		valid = false;
	} else {
		clearError('hp-card-expiry-month', 'hp-card-expiry-month-error');
	}
	if (!year || year.length < 2) {
		showError('hp-card-expiry-year', 'hp-card-expiry-year-error', t('err.expiryYear'));
		valid = false;
	} else {
		clearError('hp-card-expiry-year', 'hp-card-expiry-year-error');
	}
	if (!valid) return false;
	if (!isExpiryValid(month, year)) {
		showError('hp-card-expiry-month', 'hp-card-expiry-month-error', t('err.cardExpired'));
		return false;
	}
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
	if (!pattern.test(cvv)) {
		showError('hp-cvv-box', 'hp-card-cvv-error', t('err.cvv'));
		return false;
	}
	clearError('hp-cvv-box', 'hp-card-cvv-error');
	return true;
}

function validateHolderField() {
	// Skip validation in VAC mode (cardholder name is pre-filled and hidden)
	if (_vacActualCardNumber) {
		return true;
	}

	const firstName = (document.getElementById('hp-card-holder-first')?.value || '').trim();
	const lastName = (document.getElementById('hp-card-holder-last')?.value || '').trim();
	let valid = true;
	if (firstName.length < 1) {
		showError('hp-card-holder-first', 'hp-card-holder-first-error', t('err.holderFirst'));
		valid = false;
	} else {
		clearError('hp-card-holder-first', 'hp-card-holder-first-error');
	}
	if (lastName.length < 1) {
		showError('hp-card-holder-last', 'hp-card-holder-last-error', t('err.holderLast'));
		valid = false;
	} else {
		clearError('hp-card-holder-last', 'hp-card-holder-last-error');
	}
	return valid;
}

function validateForm() {
	const r1 = validateCardNumberField();
	const r2 = validateExpiryField();
	const r3 = validateCvvField();
	const r4 = validateHolderField();
	return r1 && r2 && r3 && r4;
}

// ── Pay button label ──────────────────────────────────────────────────────────
function updatePayButtonText() {
	const { order } = getPaymentData();
	const curr = (order.currency || order.curr_code || '').toUpperCase();
	const amount = order.amount
		? parseFloat(order.amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
		: '';
	const btn = document.getElementById('hp-pay-btn-text');
	if (btn) btn.textContent = `${t('pay.btn')} ${curr} ${amount}`.trim();
}

// ── Reset form ────────────────────────────────────────────────────────────────
function resetCardForm() {
	const ids = ['hp-card-number', 'hp-card-expiry-month', 'hp-card-expiry-year', 'hp-card-cvv'];
	ids.forEach((id) => {
		const el = document.getElementById(id);
		if (el && !el.readOnly) el.value = '';
	});
	['hp-card-number-error', 'hp-card-expiry-error', 'hp-card-cvv-error', 'hp-card-holder-error'].forEach((id) => {
		clearError(null, id);
	});
	clearError('hp-card-number-wrapper', null);
	clearError('hp-cvv-box', null);
	const img = document.getElementById('hp-card-brand-img');
	if (img) {
		img.src = '';
		img.style.display = 'none';
	}
	detectedCardBrand = null;
	updateBinStatus();
}

// ── Form submission ───────────────────────────────────────────────────────────
async function submitPayment(e) {
	e.preventDefault();

	// Derive currentMethod if not yet set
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

	// ── BIN validation gate ──────────────────────────────────────────────────
	// If BIN validation has not run yet (e.g. user typed fast and submitted
	// before the 800 ms debounce fired), run it now synchronously.
	if (!_vacActualCardNumber) {
		const digits = getCardNumberDigits();
		if (digits.length >= 6 && !isBinCheckComplete) {
			// Cancel any pending debounce so we don't double-fire
			if (binValidationTimeout) {
				clearTimeout(binValidationTimeout);
				binValidationTimeout = null;
			}
			const result = await validateBinWithAPI(digits);
			if (result) displayBinValidationResult(result);
		}
		// Block if BIN explicitly failed
		if (isBinValidationFailed) {
			const firstErr = document.querySelector('.hp-field-error.visible');
			if (firstErr) firstErr.scrollIntoView({ behavior: 'smooth', block: 'center' });
			return;
		}
		// Block if BIN check never completed (API error / network issue on a 6+ digit card)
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

	// Card values
	const cardNumber = _vacActualCardNumber || getCardNumberDigits();
	const expMonth = (document.getElementById('hp-card-expiry-month')?.value || '').trim();
	const expYear = (document.getElementById('hp-card-expiry-year')?.value || '').trim();
	const cardExpiry = `${expMonth} / ${expYear}`;
	const cardCvv = (document.getElementById('hp-card-cvv')?.value || '').trim();
	const cardHolder = (document.getElementById('hp-card-holder')?.value || '').trim();

	const methodToCardType = { mada: 'MADA', visa: 'VISA', mastercard: 'MASTER', jaywan: 'JAYWAN', amex: 'AMEX' };
	const binDerivedBrand = brandFromBinDigits(cardNumber.replace(/\s+/g, ''));
	const cardType = detectedCardBrand || binDerivedBrand || methodToCardType[currentMethod] || 'VISA';

	const browserInfo = collectBrowserInfo();

	const payloadData = {
		order,
		merchant,
		acquirer,
		payType: 'CARDS',
		saveCard: false,
		cardNumber,
		cardExpiry,
		cardCvv,
		cardHolder,
		cardType,
		payment_method_details: {
			type: 'CARDS',
			card_details: {
				card_type: cardType,
				mask_card_number: `**** **** **** ${cardNumber.slice(-4)}`,
				card_holder_name: cardHolder,
				card_number: cardNumber,
				exp_date: cardExpiry,
				card_cvv: cardCvv,
			},
		},
		browser_info: browserInfo,
	};

	try {
		const encryptedPayload = await cryptoUtils.encryptJSON(payloadData, { aud: CheckoutCrypto.AUD.PAYMENT_SEAMLESS, tid: String(order._id) });

		const btnText = document.getElementById('hp-pay-btn-text');
		if (btnText) btnText.textContent = t('pay.processing');
		payBtn.classList.add('loading');
		payBtn.disabled = true;
		showLoader(true);

		const response = await fetch(`/api/payment/seamless/${order._id}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ payload: encryptedPayload }),
		});

		if (!response.ok) throw new Error(`HTTP ${response.status}`);

		const result = await response.json();

		if (result?.data?.action_url) {
			window.location.href = result.data.action_url;
		} else if (result?.redirect_url) {
			window.location.href = result.redirect_url;
		} else {
			// ── Error response handling ──
			// Check for error responses (e.g., BIN validation failed, velocity check, etc.)
			if (result?.statusCode === 400 || result?.data?.statusCode === 400 || result?.success === false) {
				showLoader(false);
				payBtn.classList.remove('loading');
				payBtn.disabled = false;
				updatePayButtonText();

				// Get error message from response
				const errorMsg = result?.data?.message || result?.data?.details || result?.message || 'Payment processing failed';
				console.warn('Payment error:', errorMsg);
				alert(errorMsg);
			} else {
				showLoader(false);
				payBtn.classList.remove('loading');
				payBtn.disabled = false;
				updatePayButtonText();
				console.warn('Unexpected payment response:', result);
			}
		}
	} catch (err) {
		console.error('Payment submission error:', err);
		showLoader(false);
		payBtn.classList.remove('loading');
		payBtn.disabled = false;
		updatePayButtonText();
	}
}

// ── DOM Ready ─────────────────────────────────────────────────────────────────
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

		// Pre-fill expiry month/year inputs
		const expMonth = String(vac_card_details.card_exp_month || '').padStart(2, '0');
		const expYear = String(vac_card_details.card_exp_year || '').slice(-2);
		const monthEl = document.getElementById('hp-card-expiry-month');
		const yearEl = document.getElementById('hp-card-expiry-year');
		if (monthEl && expMonth) {
			monthEl.value = expMonth;
			monthEl.readOnly = true;
			monthEl.style.cssText += ';background:#f5f7fa;color:#555;cursor:not-allowed;';
		}
		if (yearEl && expYear) {
			yearEl.value = expYear;
			yearEl.readOnly = true;
			yearEl.maxLength = 2;
			yearEl.style.cssText += ';background:#f5f7fa;color:#555;cursor:not-allowed;';
		}

		// Sync hidden expiry
		const hiddenExpiry = document.getElementById('hp-card-expiry');
		if (hiddenExpiry) hiddenExpiry.value = `${expMonth} / ${expYear}`;

		// Brand detection
		const binDigits = vac_card_details.card_number.replace(/\D/g, '');
		detectedCardBrand = brandFromBinDigits(binDigits);
		if (isMadaBin(binDigits)) {
			currentMethod = 'mada';
		} else if (/^3[47]/.test(binDigits)) {
			currentMethod = 'amex';
		} else if (/^(5[1-5]|2[2-7])/.test(binDigits)) {
			currentMethod = 'mastercard';
		} else {
			currentMethod = 'visa';
		}
		updateCardBrandIcon(binDigits);

		// Hide Apple/Samsung Pay
		const altPay = document.getElementById('alt-pay-methods');
		if (altPay) altPay.style.display = 'none';

		// Validate BIN on page load (don't pre-mark as valid, validate via API)
		(async () => {
			try {
				const result = await validateBinWithAPI(vac_card_details.card_number);
				if (result) {
					displayBinValidationResult(result);
				}
			} catch (err) {
				console.error('VAC BIN validation error:', err);
				// On error, allow the payment to proceed (fail-safe)
				isBinValidationSuccess = true;
				isBinCheckComplete = true;
			}
			updatePayButtonGate();
		})();

		setTimeout(() => document.getElementById('hp-card-cvv')?.focus(), 150);
		checkPayButtonState();
	} else {
		// Normal flow
		if (currCode === 'SAR') currentMethod = 'mada';
		// In normal flow the pay button starts disabled until BIN is validated.
		// Initialise the gate so it reflects the current (empty) state.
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

			// ── BIN change detection ──
			// Reset all BIN flags whenever the BIN prefix changes so we
			// don't keep stale validation state from a previous BIN.
			// Compare up to 8 digits to support both 6 and 8 digit BIN rules.
			if (lastValidatedBin && !currentBin.startsWith(lastValidatedBin) && !lastValidatedBin.startsWith(currentBin)) {
				console.log('[BIN] BIN prefix changed — resetting state. Old:', lastValidatedBin, '| New:', currentBin);
				isBinValidationFailed = false;
				isBinValidationPending = false;
				isBinValidationSuccess = false;
				isBinCheckComplete = false;
				lastValidatedBin = null;

				// Clear any existing BIN error message
				const errEl = document.getElementById('hp-card-number-error');
				if (errEl && errEl.classList.contains('visible')) {
					errEl.textContent = '';
					errEl.classList.remove('visible');
					document.getElementById('hp-card-number-wrapper')?.classList.remove('has-error');
				}

				// Hide brand icon until new BIN is validated
				const img = document.getElementById('hp-card-brand-img');
				if (img) {
					img.style.display = 'none';
					img.src = '';
				}
			}

			// Re-gate pay button immediately while debounce is pending
			updatePayButtonGate();
			checkPayButtonState();

			if (raw.length >= 4) {
				// Show brand icon immediately on pattern recognition (even before BIN API validates)
				updateCardBrandIcon(raw);
				const brand = brandFromBinDigits(raw);
				detectedCardBrand = brand;
				if (ACCEPTED_BRANDS.has(brand)) {
					if (brand === 'AMEX') currentMethod = 'amex';
					else if (brand === 'MASTER') currentMethod = 'mastercard';
					else currentMethod = 'visa';
				} else {
					currentMethod = null;
				}
				// Update CVV input constraints based on detected brand
				const cvvInput = document.getElementById('hp-card-cvv');
				if (cvvInput) {
					const isAmex = brand === 'AMEX';
					cvvInput.maxLength = isAmex ? 4 : 3;
					cvvInput.placeholder = isAmex ? '••••' : '•••';
				}
			} else {
				// < 4 digits: clear brand icon, reset BIN check flag
				isBinCheckComplete = false;
				lastValidatedBin = null;
				const img = document.getElementById('hp-card-brand-img');
				if (img) {
					img.style.display = 'none';
					img.src = '';
				}
			}

			// ── BIN API call ──
			// Fire immediately at exactly 6 and exactly 8 digits (the two BIN
			// checkpoints — 6-digit legacy BINs and 8-digit Visa 2022+ BINs).
			// A plain debounce resets on every keystroke, so typing at normal
			// speed blows through 6 -> 7 -> 8 digits inside the 800ms window and
			// the 6-digit check gets cancelled before it ever fires. Debounce is
			// kept only for other lengths (e.g. 7, or 9+ on longer cards).
			// validateBinWithAPI() dedupes by BIN prefix and aborts stale
			// in-flight requests, so the 8-digit (more specific) response always
			// wins the UI even if 6 and 8 fire back-to-back.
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
					if (result) {
						displayBinValidationResult(result);
						checkPayButtonState();
					}
				}, 800);
			} else {
				// Reset BIN check flag so Luhn runs cleanly for short inputs
				isBinCheckComplete = false;
				const errEl = document.getElementById('hp-card-number-error');
				if (errEl) {
					errEl.textContent = '';
					errEl.classList.remove('visible');
				}
			}

			// Auto-advance to month when 16 digits complete
			if (raw.replace(/\s/g, '').length >= 16) {
				document.getElementById('hp-card-expiry-month')?.focus();
			}
		});

		// ── Blur: fire BIN validation immediately (no debounce) ──
		cardNumInput.addEventListener('blur', async () => {
			// Skip BIN check entirely in VAC mode — card is pre-validated
			if (_vacActualCardNumber) return;
			const digits = getCardNumberDigits();
			if (digits.length >= 6) {
				if (binValidationTimeout) {
					clearTimeout(binValidationTimeout);
					binValidationTimeout = null;
				}
				const result = await validateBinWithAPI(cardNumInput.value);
				if (result) {
					displayBinValidationResult(result);
					checkPayButtonState();
				}
			} else {
				updatePayButtonGate();
			}
		});

		// Prevent copy/paste (security)
		['copy', 'cut', 'paste'].forEach((ev) => cardNumInput.addEventListener(ev, (e) => e.preventDefault()));
	}

	// ── Expiry month input ────────────────────────────────────────────────────
	const monthInput = document.getElementById('hp-card-expiry-month');
	const yearInput = document.getElementById('hp-card-expiry-year');

	if (monthInput) {
		monthInput.addEventListener('input', (e) => {
			e.target.value = e.target.value.replace(/\D/g, '').substring(0, 2);
			syncExpiryHidden();
			clearError('hp-card-expiry-month', 'hp-card-expiry-month-error');
			checkPayButtonState();
			if (e.target.value.length === 2) yearInput?.focus();
		});
		monthInput.addEventListener('keydown', (e) => {
			if (e.key === 'Backspace' && monthInput.value.length === 0) {
				// nothing to do — first field
			}
		});
	}

	if (yearInput) {
		yearInput.addEventListener('input', (e) => {
			e.target.value = e.target.value.replace(/\D/g, '').substring(0, 2);
			syncExpiryHidden();
			clearError('hp-card-expiry-year', 'hp-card-expiry-year-error');
			checkPayButtonState();
			// Auto-advance to CVV when 2 digit year complete
			if (e.target.value.length === 2) {
				document.getElementById('hp-card-cvv')?.focus();
			}
		});
		yearInput.addEventListener('keydown', (e) => {
			if (e.key === 'Backspace' && yearInput.value.length === 0) {
				monthInput?.focus();
			}
		});
	}

	function syncExpiryHidden() {
		const month = (monthInput?.value || '').trim();
		const year = (yearInput?.value || '').trim();
		const hiddenField = document.getElementById('hp-card-expiry');
		if (hiddenField && month && year) {
			hiddenField.value = `${month} / ${year}`;
		}
	}

	// ── CVV input ─────────────────────────────────────────────────────────────
	const cvvInput = document.getElementById('hp-card-cvv');
	const cvvToggle = document.getElementById('hp-cvv-toggle');

	if (cvvToggle && cvvInput) {
		cvvToggle.addEventListener('click', (e) => {
			e.preventDefault();
			cvvVisible = !cvvVisible;
			cvvInput.type = cvvVisible ? 'text' : 'password';
		});
	}

	if (cvvInput) {
		cvvInput.addEventListener('input', (e) => {
			e.target.value = e.target.value.replace(/\D/g, '').substring(0, 4);
			clearError('hp-cvv-box', 'hp-card-cvv-error');
			checkPayButtonState();
		});
		['copy', 'cut', 'paste'].forEach((ev) => cvvInput.addEventListener(ev, (e) => e.preventDefault()));
	}

	// ── Cardholder name inputs (first + last) ────────────────────────────────
	// Only set up event listeners in normal flow (not in VAC mode)
	if (!_vacActualCardNumber) {
		const firstInput = document.getElementById('hp-card-holder-first');
		const lastInput = document.getElementById('hp-card-holder-last');
		const holderHidden = document.getElementById('hp-card-holder');

		function syncHolderName() {
			const full = [firstInput?.value.trim(), lastInput?.value.trim()].filter(Boolean).join(' ');
			if (holderHidden) holderHidden.value = full;
			checkPayButtonState();
		}

		if (firstInput) {
			firstInput.addEventListener('input', (e) => {
				e.target.value = e.target.value.replace(/[^\p{L}\s\-']/gu, '');
				syncHolderName();
				if ((firstInput.value || '').trim().length >= 1) {
					clearError('hp-card-holder-first', 'hp-card-holder-first-error');
				}
			});
		}
		if (lastInput) {
			lastInput.addEventListener('input', (e) => {
				e.target.value = e.target.value.replace(/[^\p{L}\s\-']/gu, '');
				syncHolderName();
				if ((lastInput.value || '').trim().length >= 1) {
					clearError('hp-card-holder-last', 'hp-card-holder-last-error');
				}
			});
		}
		syncHolderName();
	}

	// ── Form submit ───────────────────────────────────────────────────────────
	const form = document.getElementById('hp-card-form');
	if (form) form.addEventListener('submit', submitPayment);

	// ── Initial setup ─────────────────────────────────────────────────────────
	applyTranslations();
	updatePayButtonText();
	checkPayButtonState();

	const billingSec = document.getElementById('hp-billing-section');
	if (billingSec?.classList.contains('open')) billingOpen = true;
});

// Expose globals for EJS inline onclick handlers
window.switchLang = switchLang;
// Allow inline IIFE to sync this scope's currentLang on language switch
window._bbExternalSetLang = function (lang) {
	currentLang = lang;
};
// Allow inline IIFE to trigger holder validation (which only lives in this scope)
window._bbValidateHolder = validateHolderField;
window.selectMethod = function (method) {
	const { order } = getPaymentData();
	const curr = (order.currency || order.curr_code || 'AED').toUpperCase();
	if (curr === 'SAR' && method !== 'mada') return;
	currentMethod = method;
	resetCardForm();
	document.getElementById('hp-selected-method').value = method;
	showScreen('screen-card');
	setTimeout(() => document.getElementById('hp-card-number')?.focus(), 300);
};
window.goBack = function () {
	showScreen('screen-method');
	currentMethod = null;
	resetCardForm();
};
window.toggleBilling = function () {
	billingOpen = !billingOpen;
	document.getElementById('hp-billing-section')?.classList.toggle('open', billingOpen);
};

// ══════════════════════════════════════════════════════════════════════════════
//  APPLE PAY  ─  HyperPay Copy & Pay widget
//
//  paymentWidgets.js is loaded as a STATIC <script> tag in the EJS (per docs).
//  wpwlOptions (with createCheckout + applePay config) is defined BEFORE it.
//  The widget handles everything: availability check, button rendering,
//  Apple Pay session, merchant validation, token decryption, redirect.
//
//  wpwlOptions.onReady (defined in EJS) shows/hides the OR divider and
//  alt-pay section based on whether the widget rendered a button.
//
//  This fallback catches edge cases where the widget script fails to load
//  entirely (network error) or onReady doesn't fire — hides empty section.
// ══════════════════════════════════════════════════════════════════════════════
document.addEventListener('DOMContentLoaded', () => {
	setTimeout(function () {
		const container = document.getElementById('apple-pay-container');
		const hasApplePay = container && container.children.length > 0;
		if (!hasApplePay) {
			console.warn('[ApplePay] 10 s fallback — no Apple Pay button rendered, hiding empty container');
			if (container) container.style.display = 'none';
			const altPay = document.getElementById('alt-pay-methods');
			const samsung = document.getElementById('samsung-pay-container');
			const hasSamsung = samsung && samsung.style.display !== 'none';
			if (!hasSamsung && altPay) altPay.style.display = 'none';
		}
	}, 10000);
});

// ══════════════════════════════════════════════════════════════════════════════
//  SAMSUNG PAY
// ══════════════════════════════════════════════════════════════════════════════
function checkSamsungPayAvailability() {
	const pd = getPaymentData();
	const serviceId = pd?.acquirer?.SAMSUNG_PAY_SERVICE_ID || '';

	// Respect the showSamsungPay credential flag — empty / 'false' / false means disabled
	const showSamsungPayFlag = pd?.acquirer?.showSamsungPay;
	if (!showSamsungPayFlag || showSamsungPayFlag === 'false' || showSamsungPayFlag === false) {
		return;
	}

	if (typeof window.SamsungPay === 'undefined' || !serviceId) {
		// SDK not loaded or not configured — keep everything hidden
		return;
	}

	try {
		SamsungPay.isAvailable(
			serviceId,
			function () {
				// SDK confirmed — show Samsung Pay container, button, and the OR section
				const container = document.getElementById('samsung-pay-container');
				if (container) container.style.display = 'flex';
				const altPay = document.getElementById('alt-pay-methods');
				if (altPay) altPay.style.display = 'block';
				const orDiv = document.getElementById('hp-or-divider');
				if (orDiv) orDiv.style.display = 'flex';
				const activeBtn = document.getElementById('samsung-pay-btn');
				if (activeBtn) {
					activeBtn.style.display = 'flex';
					activeBtn.addEventListener('click', initiateSamsungPay);
				}
			},
			function (err) {
				console.warn('Samsung Pay not available:', err);
				// Not available — keep everything hidden (no fallback shown)
			}
		);
	} catch (err) {
		console.warn('Samsung Pay availability check failed:', err);
		// Exception — keep everything hidden
	}
}

async function initiateSamsungPay() {
	const pd = getPaymentData();
	if (!pd?.order) return;
	const order = pd.order;
	const serviceId = pd?.acquirer?.SAMSUNG_PAY_SERVICE_ID || '';
	const currCode = (order.currency || order.curr_code || 'AED').toUpperCase();
	const amount = parseFloat(order.amount || '0').toFixed(2);
	const merchantNm = pd.merchant?.name || 'PayFlow';

	if (!serviceId) {
		console.error('Samsung Pay: SAMSUNG_PAY_SERVICE_ID not configured');
		return;
	}

	const transactionDetails = {
		orderNumber: order._id ? String(order._id) : String(Date.now()),
		protocol: 'PROTOCOL_3DS',
		merchant: {
			name: merchantNm,
			url: window.location.origin,
			countryCode: (order.country_code || 'AE').toUpperCase(),
		},
		amount: { option: 'FORMAT_TOTAL_PRICE_ONLY', currency: currCode, total: amount },
		requiredBillingAddressFields: 'BILLING_NAME_AND_ADDRESS',
	};

	try {
		SamsungPay.connect(serviceId, transactionDetails, async function (res) {
			if (!res || res.status !== 'CardInfo') {
				showLoader(false);
				return;
			}
			showLoader(true);
			const tokenData = res.paymentCredential?.tokenData;
			if (!tokenData) {
				console.error('Samsung Pay: tokenData missing');
				showLoader(false);
				return;
			}

			const billing = res.paymentCredential?.billingAddress || {};
			const payloadData = {
				order,
				merchant: pd.merchant,
				acquirer: pd.acquirer,
				payment_method: 'SAMSUNGPAY',
				samsung_pay: { token: tokenData },
				payment_method_details: {
					type: 'SAMSUNGPAY',
					samsung_pay_token: tokenData,
					customer_info: {
						email: order.customer_email || '',
						first_name: billing.firstName || order.customer_first_name || '',
						last_name: billing.lastName || order.customer_last_name || '',
						phone: order.customer_mobile || '',
					},
					billing_address_details: {
						street1: billing.addressLine1 || order.billing_address || 'N/A',
						city: billing.city || order.billing_city || 'N/A',
						state: billing.state || 'N/A',
						country: (billing.countryCode || order.country_code || 'AE').toUpperCase(),
						postcode: billing.postalCode || '00000',
					},
				},
			};
			try {
				const enc = await cryptoUtils.encryptJSON(payloadData, { aud: CheckoutCrypto.AUD.PAYMENT_SEAMLESS, tid: String(order._id) });
				const resp = await fetch(`/api/payment/seamless/${order._id}`, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ payload: enc }),
				});
				const result = await resp.json();
				if (result?.data?.action_url) window.location.href = result.data.action_url;
				else if (result?.redirect_url) window.location.href = result.redirect_url;
				else showLoader(false);
			} catch (err) {
				console.error('Samsung Pay processing error', err);
				showLoader(false);
			}
		});
	} catch (err) {
		console.error('Samsung Pay connect() failed', err);
		showLoader(false);
	}
}

// ══════════════════════════════════════════════════════════════════════════════
//  CANCEL PAYMENT MODAL
// ══════════════════════════════════════════════════════════════════════════════

function showCancelModal() {
	const modal = document.getElementById('hp-cancel-modal');
	if (!modal) return;
	// Apply current i18n translations to modal elements
	modal.querySelectorAll('[data-i18n]').forEach(function (el) {
		const key = el.getAttribute('data-i18n');
		const val = (I18N[currentLang] || I18N.en)[key];
		if (val) el.textContent = val;
	});
	modal.classList.add('active');
	// Default focus on "No, Continue" button
	setTimeout(function () {
		document.getElementById('hp-cancel-modal-no')?.focus();
	}, 50);
}

function closeCancelModal() {
	const modal = document.getElementById('hp-cancel-modal');
	if (modal) modal.classList.remove('active');
}

function confirmCancelPayment() {
	const pd = getPaymentData();
	const cancelUrl = getCancelRedirectUrl(pd?.order);
	closeCancelModal();
	if (cancelUrl) {
		cleanupSessionTimer();
		window.location.href = cancelUrl;
	} else {
		// Fallback: go back in browser history if no cancel_url is set
		window.history.back();
	}
}

// Close modal on overlay click (clicking outside the box)
document.addEventListener('DOMContentLoaded', function () {
	const modal = document.getElementById('hp-cancel-modal');
	if (modal) {
		modal.addEventListener('click', function (e) {
			if (e.target === modal) closeCancelModal();
		});
	}
	// Close on Escape key
	document.addEventListener('keydown', function (e) {
		if (e.key === 'Escape') closeCancelModal();
	});
});

// Expose globally for EJS onclick handlers
window.showCancelModal = showCancelModal;
window.closeCancelModal = closeCancelModal;
window.confirmCancelPayment = confirmCancelPayment;

document.addEventListener('DOMContentLoaded', () => {
	setTimeout(checkSamsungPayAvailability, 500);
});
