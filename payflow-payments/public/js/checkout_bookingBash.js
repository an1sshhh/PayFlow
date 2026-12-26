// ============================================================
//  HyperPay Seamless Checkout – checkout_hyperpay.js
//  Supports: MADA / VISA / Mastercard | EN + AR (RTL/LTR)
// ============================================================

'use strict';

// ── MADA BINs ────────────────────────────────────────────────────────────────
// Full list from Saudi Payments authority (includes 6-digit and 8-digit ranges)
// Authoritative MADA BINs – sourced from Saudi Payments authority (blackBins.txt)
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

/** Jaywan (UAE local debit network) — BIN prefix 6690 */
function isJaywanBin(cardNumber) {
	const digits = cardNumber.replace(/\s+/g, '');
	return digits.startsWith('6690');
}

/** Visa Electron — specific sub-BIN ranges inside the Visa IIN space */
function isVisaElectronBin(cardNumber) {
	const digits = cardNumber.replace(/\s+/g, '');
	return ['4026', '417500', '4508', '4844', '4913', '4917'].some((p) => digits.startsWith(p));
}

// ── Payment method logo map ──────────────────────────────────────────────────
const METHOD_LOGOS = {
	mada: '/images/png/cards-icons/mada.png',
	visa: '/images/png/cards-icons/Visa.png',
	mastercard: '/images/png/cards-icons/mastercard_PNG7.png',
	amex: '/images/png/cards-icons/AmericanExpress.png',
};

// Fallback if mada logo missing
const MADA_FALLBACK = '/images/png/cards-icons/Visa.png';

// ── i18n strings ─────────────────────────────────────────────────────────────
const I18N = {
	en: {
		'header.title': 'Secure Checkout',
		'header.subtitle': 'Your payment is protected',
		'order.ref': 'Ref:',
		'step.method': 'Method',
		'step.details': 'Card Details',
		'method.choose': 'Choose Payment Method',
		'sar.notice': 'SAR transactions only accept mada cards.',
		'mada.desc': 'Saudi debit card network',
		'visa.desc': 'Credit & Debit cards',
		'mc.desc': 'Credit & Debit cards',
		back: 'Back',
		'section.card': 'Card Information',
		'section.customer': 'Customer Information',
		'section.billing': 'Billing Address',
		'label.cardNumber': 'Card Number',
		'label.expiry': 'Expiry (MM / YY)',
		'label.cvv': 'CVV',
		'label.holder': 'Cardholder Name',
		'label.email': 'Email',
		'label.firstName': 'First Name',
		'label.lastName': 'Last Name',
		'label.phone': 'Phone / Mobile',
		'label.street': 'Street Address',
		'label.city': 'City',
		'label.state': 'State / Region',
		'label.country': 'Country Code',
		'label.postcode': 'Postcode',
		'prefilled.notice': 'Some details have been pre-filled from your order.',
		'footer.warning': 'Do not refresh or close this page during payment.',
		'loader.title': 'Processing Payment',
		'loader.sub': 'Please do not close this window…',
		'bin.mada.ok': '✓ mada card accepted',
		'bin.visa.ok': '✓ Visa card accepted',
		'bin.mc.ok': '✓ Mastercard accepted',
		'bin.amex.ok': '✓ American Express accepted',
		'bin.mada.wrong': '✗ This card is not a mada card. Please use a mada card.',
		'bin.visa.wrong': '✗ This card is not a Visa card. Please use a Visa card.',
		'bin.mc.wrong': '✗ This card is not a Mastercard. Please use a Mastercard.',
		'bin.amex.wrong': '✗ This card is not an Amex card. Please use an Amex card.',
		'bin.checking': 'Verifying card…',
		'err.cardNumber': 'Please enter a valid card number.',
		'err.expiry': 'Please enter a valid expiry date (MM / YY).',
		'err.cvv': 'Please enter a valid CVV.',
		'err.holder': 'Please enter the name on the card.',
		'err.email': 'Please enter a valid email address.',
		'err.firstName': 'Please enter your first name.',
		'err.lastName': 'Please enter your last name.',
		'err.phone': 'Please enter a valid phone number.',
		'err.street': 'Please enter your street address.',
		'err.city': 'Please enter your city.',
		'err.country': 'Please enter a 2-letter country code (e.g. AE).',
		'pay.btn': 'PAY',
		'pay.processing': 'PROCESSING…',
		'mada.name': 'mada',
		'visa.name': 'Visa',
		'mc.name': 'Mastercard',
		'amex.name': 'Amex',
		'sidebar.securePayment': 'Secure Payment',
		'sidebar.orderTotal': 'Order Total',
		'sidebar.reference': 'Reference',
		'sidebar.description': 'Description',
		'sidebar.accepted': 'Accepted Cards',
		'sidebar.ssl': 'Secured by PayFlow',
	},
	ar: {
		'header.title': 'الدفع الآمن',
		'header.subtitle': 'دفعتك محمية',
		'order.ref': 'المرجع:',
		'step.method': 'الطريقة',
		'step.details': 'بيانات البطاقة',
		'method.choose': 'اختر طريقة الدفع',
		'sar.notice': 'تقبل معاملات ريال سعودي بطاقات مدى فقط.',
		'mada.desc': 'شبكة بطاقات مدى البنكية',
		'visa.desc': 'بطاقات ائتمان وخصم',
		'mc.desc': 'بطاقات ائتمان وخصم',
		back: 'رجوع',
		'section.card': 'معلومات البطاقة',
		'section.customer': 'معلومات العميل',
		'section.billing': 'عنوان الفاتورة',
		'label.cardNumber': 'رقم البطاقة',
		'label.expiry': 'تاريخ الانتهاء (شش / سس)',
		'label.cvv': 'رمز CVV',
		'label.holder': 'اسم حامل البطاقة',
		'label.email': 'البريد الإلكتروني',
		'label.firstName': 'الاسم الأول',
		'label.lastName': 'اسم العائلة',
		'label.phone': 'الهاتف / الجوال',
		'label.street': 'عنوان الشارع',
		'label.city': 'المدينة',
		'label.state': 'الولاية / المنطقة',
		'label.country': 'رمز الدولة',
		'label.postcode': 'الرمز البريدي',
		'prefilled.notice': 'تم ملء بعض التفاصيل مسبقاً من طلبك.',
		'footer.warning': 'لا تقم بتحديث أو إغلاق هذه الصفحة أثناء الدفع.',
		'loader.title': 'جارٍ معالجة الدفع',
		'loader.sub': 'الرجاء عدم إغلاق هذه النافذة…',
		'bin.mada.ok': '✓ البطاقة مدى مقبولة',
		'bin.visa.ok': '✓ بطاقة Visa مقبولة',
		'bin.mc.ok': '✓ بطاقة Mastercard مقبولة',
		'bin.amex.ok': '✓ بطاقة American Express مقبولة',
		'bin.mada.wrong': '✗ هذه ليست بطاقة مدى. يرجى استخدام بطاقة مدى.',
		'bin.visa.wrong': '✗ هذه ليست بطاقة Visa. يرجى استخدام بطاقة Visa.',
		'bin.mc.wrong': '✗ هذه ليست بطاقة Mastercard. يرجى استخدام بطاقة Mastercard.',
		'bin.amex.wrong': '✗ هذه ليست بطاقة Amex. يرجى استخدام بطاقة Amex.',
		'bin.checking': 'جارٍ التحقق من البطاقة…',
		'err.cardNumber': 'يرجى إدخال رقم بطاقة صحيح.',
		'err.expiry': 'يرجى إدخال تاريخ انتهاء صحيح (شش / سس).',
		'err.cvv': 'يرجى إدخال رمز CVV صحيح.',
		'err.holder': 'يرجى إدخال الاسم على البطاقة.',
		'err.email': 'يرجى إدخال عنوان بريد إلكتروني صحيح.',
		'err.firstName': 'يرجى إدخال اسمك الأول.',
		'err.lastName': 'يرجى إدخال اسم عائلتك.',
		'err.phone': 'يرجى إدخال رقم هاتف صحيح.',
		'err.street': 'يرجى إدخال عنوان الشارع.',
		'err.city': 'يرجى إدخال مدينتك.',
		'err.country': 'يرجى إدخال رمز الدولة المكون من حرفين (مثل AE).',
		'pay.btn': 'ادفع',
		'pay.processing': 'جارٍ المعالجة…',
		'mada.name': 'مدى',
		'visa.name': 'فيزا',
		'mc.name': 'ماستركارد',
		'amex.name': 'أمريكان إكسبريس',
		'sidebar.securePayment': 'دفع آمن',
		'sidebar.orderTotal': 'إجمالي الطلب',
		'sidebar.reference': 'المرجع',
		'sidebar.description': 'الوصف',
		'sidebar.accepted': 'البطاقات المقبولة',
		'sidebar.ssl': 'مؤمَّن بواسطة PayFlow',
	},
};

// ── State ─────────────────────────────────────────────────────────────────────
let currentLang = 'en';
let currentMethod = null; // 'mada' | 'visa' | 'mastercard'
let isBinValid = true; // BIN validation disabled
let cvvVisible = false;
let billingOpen = false;

// ── VAC (Visa Alias Card) mode ────────────────────────────────────────────────
// When fetch_card=true the card number and expiry come from the server-resolved
// VAC details. The actual PAN is stored here transiently (never persisted).
let _vacActualCardNumber = null;

/**
 * Build a masked display value: first 6 digits visible, last 4 visible,
 * middle digits replaced with *.  Result is formatted in groups of 4.
 * Example: 4242424242424242 → "4242 42** **** 4242"
 */
function maskVacCardNumber(cardNumber) {
	const digits = (cardNumber || '').replace(/\D/g, '');
	if (digits.length < 10) return digits;
	const first6 = digits.substring(0, 6);
	const last4 = digits.substring(digits.length - 4);
	const middleLen = digits.length - 10;
	const masked = first6 + '*'.repeat(middleLen) + last4;
	return masked.match(/.{1,4}/g)?.join(' ') || masked;
}
// Refined HyperPay paymentBrand resolved from BIN detection + API response.
// Falls back to method-level brand when null.
// Possible values: VISA | VISADEBIT | VISAELECTRON | MASTER | MASTERDEBIT | MADA | JAYWAN | AMEX | DISCOVER
let detectedCardBrand = null;

// ── Crypto ────────────────────────────────────────────────────────────────────

// ── Helpers – i18n ────────────────────────────────────────────────────────────
function t(key) {
	return (I18N[currentLang] || I18N.en)[key] || key;
}

function applyTranslations() {
	document.querySelectorAll('[data-i18n]').forEach((el) => {
		const key = el.getAttribute('data-i18n');
		const val = t(key);
		if (val) el.textContent = val;
	});
	// Update dynamic text that isn't data-i18n
	updatePayButtonText();
	updateSelectedMethodBadge();
	updateBinStatus();
}

// ── Language switcher ────────────────────────────────────────────────────────
function switchLang(lang) {
	if (lang === currentLang) return;
	currentLang = lang;

	const html = document.getElementById('hp-html');
	html.setAttribute('lang', lang);
	html.setAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');

	document.getElementById('btn-lang-en').classList.toggle('active', lang === 'en');
	document.getElementById('btn-lang-ar').classList.toggle('active', lang === 'ar');

	applyTranslations();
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
		};
	} catch (e) {
		console.error('Failed to parse payment data:', e);
		return { acquirer: {}, order: {}, merchant: {} };
	}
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

// ── Screen management ────────────────────────────────────────────────────────
function showScreen(id) {
	document.querySelectorAll('.hp-screen').forEach((s) => s.classList.remove('active'));
	document.getElementById(id).classList.add('active');

	// Step indicators removed — single-screen flow
}

// ── Method selection ─────────────────────────────────────────────────────────
function selectMethod(method) {
	const { order } = getPaymentData();
	const currCode = (order.currency || order.curr_code || 'AED').toUpperCase();

	// Block non-MADA for SAR
	if (currCode === 'SAR' && method !== 'mada') return;

	currentMethod = method;

	// Reset form for new method
	resetCardForm();
	isBinValid = false;
	updateBinStatus();

	document.getElementById('hp-selected-method').value = method;
	updateSelectedMethodBadge();
	updatePayButtonText();

	showScreen('screen-card');

	// Scroll to top of card
	document.querySelector('.hp-card').scrollTo({ top: 0, behavior: 'smooth' });
	setTimeout(() => {
		document.getElementById('hp-card-number').focus();
	}, 300);
}

function updateSelectedMethodBadge() {
	if (!currentMethod) return;
	const nameMap = { mada: t('mada.name'), visa: t('visa.name'), mastercard: t('mc.name') };
	const imgEl = document.getElementById('selected-method-logo');
	const nameEl = document.getElementById('selected-method-name');

	if (imgEl) {
		imgEl.src = METHOD_LOGOS[currentMethod] || '';
		imgEl.onerror = () => {
			imgEl.src = MADA_FALLBACK;
		};
	}
	if (nameEl) {
		nameEl.textContent = nameMap[currentMethod] || currentMethod;
	}
}

function goBack() {
	showScreen('screen-method');
	currentMethod = null;
	isBinValid = false;
	resetCardForm();
}

// ── Billing section toggle ───────────────────────────────────────────────────
function toggleBilling() {
	billingOpen = !billingOpen;
	document.getElementById('hp-billing-section').classList.toggle('open', billingOpen);
}

// ── Card number BIN validation ────────────────────────────────────────────────
let binCheckTimer = null;
const BIN_STATUS_EL = () => document.getElementById('hp-bin-status');

function updateBinStatus(state, msg) {
	const el = BIN_STATUS_EL();
	if (!el) return;
	el.className = 'hp-bin-status';
	el.textContent = '';
	if (!state) return;
	el.classList.add(state); // 'valid' | 'invalid' | 'pending'
	el.textContent = msg || '';
}

/**
 * Derive the refined HyperPay brand (including debit sub-brands) purely from BIN digits.
 * The BIN API can later upgrade VISA→VISADEBIT / MASTER→MASTERDEBIT at API response time.
 */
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

/* BIN validation disabled
function validateBinForMethod(cardNumber) {
	const digits = cardNumber.replace(/\s+/g, '');
	if (digits.length < 6) {
		isBinValid = false;
		detectedCardBrand = null;
		updateBinStatus();
		return;
	}

	const isMada = isMadaBin(digits);
	const isJaywan = isJaywanBin(digits);
	const isVisaElec = isVisaElectronBin(digits);
	const isVisa = digits.startsWith('4');
	const isMC = /^(5[1-5]|2[2-7])/.test(digits);
	const isAmex = /^3[47]/.test(digits);

	// Set the refined brand from BIN patterns (API may refine further later)
	detectedCardBrand = brandFromBinDigits(digits);

	// Auto-set currentMethod if not yet set or mismatched
	if (!currentMethod) {
		if (isMada) currentMethod = 'mada';
		else if (isJaywan) currentMethod = 'jaywan';
		else if (isVisaElec || isVisa) currentMethod = 'visa';
		else if (isMC) currentMethod = 'mastercard';
		else if (isAmex) currentMethod = 'amex';
	}

	switch (currentMethod) {
		case 'mada':
			if (isMada) {
				isBinValid = true;
				updateBinStatus('valid', t('bin.mada.ok'));
			} else {
				isBinValid = false;
				updateBinStatus('invalid', t('bin.mada.wrong'));
			}
			break;
		case 'jaywan':
			if (isJaywan) {
				isBinValid = true;
				updateBinStatus('valid', '✓ Jaywan card accepted');
			} else {
				isBinValid = false;
				updateBinStatus('invalid', '✗ This is not a Jaywan card.');
			}
			break;
		case 'visa':
			// MADA/Jaywan starting with 4 must not be accepted as Visa
			if ((isVisa || isVisaElec) && !isMada && !isJaywan) {
				isBinValid = true;
				updateBinStatus('valid', t('bin.visa.ok'));
			} else {
				isBinValid = false;
				updateBinStatus('invalid', t('bin.visa.wrong'));
			}
			break;
		case 'mastercard':
			if (isMC && !isMada) {
				isBinValid = true;
				updateBinStatus('valid', t('bin.mc.ok'));
			} else {
				isBinValid = false;
				updateBinStatus('invalid', t('bin.mc.wrong'));
			}
			break;
		case 'amex':
			if (isAmex) {
				isBinValid = true;
				updateBinStatus('valid', t('bin.amex.ok'));
			} else {
				isBinValid = false;
				updateBinStatus('invalid', t('bin.amex.wrong'));
			}
			break;
		default:
			isBinValid = false;
			updateBinStatus();
	}

	// Update card brand icon
	updateCardBrandIcon(digits);
}
*/

function updateCardBrandIcon(digits) {
	const img = document.getElementById('hp-card-brand-img');
	if (!img) return;
	let src = '';
	if (isMadaBin(digits)) {
		src = METHOD_LOGOS.mada;
	} else if (isJaywanBin(digits)) {
		// Use Jaywan logo if available; fall back to a generic debit icon
		src = METHOD_LOGOS.jaywan || '/images/png/cards-icons/jaywan.png';
	} else if (/^3[47]/.test(digits)) {
		src = METHOD_LOGOS.amex;
	} else if (digits.startsWith('4')) {
		src = METHOD_LOGOS.visa;
	} else if (/^(5[1-5]|2[2-7])/.test(digits)) {
		src = METHOD_LOGOS.mastercard;
	}
	if (src && digits.length >= 4) {
		img.src = src;
		img.onerror = () => {
			img.src = MADA_FALLBACK;
		};
		img.classList.add('visible');
	} else {
		img.classList.remove('visible');
		img.src = '';
	}
}

// ── API-based BIN validation — same pattern as ENBD (/payment/validate-bin) ──
let lastValidatedBin = null;
let isBinApiPending = false;
let lastSeenInputBin = null;

/* BIN API validation disabled
async function validateBinWithAPI(cardNumber) {
	try {
		const { order, merchant } = getPaymentData();
		if (!merchant || !merchant._id) return null;

		const cleanCardNumber = cardNumber.replace(/\s/g, '');
		if (cleanCardNumber.length < 6) return null;

		const currentBin = cleanCardNumber.substring(0, 6);
		isBinApiPending = true;

		const payload = {
			card_number: cleanCardNumber,
			merchant_id: merchant._id,
			order_id: order?._id || null,
		};

		const encryptedPayload = await cryptoUtils.encryptJSON(payload, { aud: CheckoutCrypto.AUD.PAYMENT_VALIDATE_BIN, tid: String(payload.trans_id || payload.order_id || payload.merchant_order_token || '') });

		const response = await fetch('/api/payment/validate-bin', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', mid: merchant._id },
			body: JSON.stringify({ payload: encryptedPayload }),
		});

		const result = await response.json();
		isBinApiPending = false;
		lastValidatedBin = currentBin;

		const latestDigits = (document.getElementById('hp-card-number')?.value || '').replace(/\D/g, '');
		if (latestDigits.length < 6 || latestDigits.substring(0, 6) !== currentBin) {
			return result;
		}

		// ── Auto-detect method + refined card brand from BIN digits ──────────
		// Priority: MADA > JAYWAN > VisaElectron > Visa > Mastercard
		let detectedMethod = null;
		if (isMadaBin(cleanCardNumber)) {
			detectedMethod = 'mada';
			detectedCardBrand = 'MADA';
		} else if (isJaywanBin(cleanCardNumber)) {
			detectedMethod = 'jaywan';
			detectedCardBrand = 'JAYWAN';
		} else if (isVisaElectronBin(cleanCardNumber)) {
			detectedMethod = 'visa';
			detectedCardBrand = 'VISAELECTRON';
		} else if (cleanCardNumber.startsWith('4')) {
			detectedMethod = 'visa';
			detectedCardBrand = 'VISA'; // may be upgraded to VISADEBIT below
		} else if (/^(5[1-5]|2[2-7])/.test(cleanCardNumber)) {
			detectedMethod = 'mastercard';
			detectedCardBrand = 'MASTER'; // may be upgraded to MASTERDEBIT below
		} else if (/^3[47]/.test(cleanCardNumber)) {
			detectedMethod = 'amex';
			detectedCardBrand = 'AMEX';
		}

		if (detectedMethod && currentMethod !== detectedMethod) {
			currentMethod = detectedMethod;
			updateSelectedMethodBadge();
		}

		// ── Upgrade VISA/MASTER to debit sub-brand if API says it's a debit card ──
		// BIN APIs commonly return one of: scheme, type, card_type, funding_type, subtype
		const apiCardType = (result?.card_type || result?.type || result?.funding || result?.subtype || '').toUpperCase();

		const apiScheme = (result?.scheme || result?.brand || result?.network || '').toUpperCase();

		if (apiCardType.includes('DEBIT')) {
			if (detectedCardBrand === 'VISA') detectedCardBrand = 'VISADEBIT';
			if (detectedCardBrand === 'MASTER') detectedCardBrand = 'MASTERDEBIT';
		}

		// If the API explicitly returns MASTERDEBIT/VISADEBIT/JAYWAN/VISAELECTRON trust it directly
		const directBrandMap = {
			VISADEBIT: 'VISADEBIT',
			MASTERDEBIT: 'MASTERDEBIT',
			JAYWAN: 'JAYWAN',
			VISAELECTRON: 'VISAELECTRON',
			MAESTRO: 'MAESTRO',
		};
		if (directBrandMap[apiScheme]) detectedCardBrand = directBrandMap[apiScheme];

		// ── API returns { isValid, bin, validations } ──────────────────────────
		const isValid = result?.isValid;
		const methodKey = currentMethod === 'mastercard' ? 'mc' : currentMethod;

		if (isValid === true) {
			isBinValid = true;
			const brandLabel = detectedCardBrand || methodKey;
			updateBinStatus('valid', t(`bin.${methodKey}.ok`) + (brandLabel !== methodKey ? ` (${brandLabel})` : ''));
			updateCardBrandIcon(cleanCardNumber);
		} else {
			isBinValid = false;
			const validations = result?.validations || {};
			let errorMsg = t(`bin.${methodKey}.wrong`);
			if (validations.cardScheme && !validations.cardScheme.valid) {
				errorMsg = validations.cardScheme.message || 'Card scheme not accepted';
			} else if (validations.binStorage && !validations.binStorage.valid) {
				errorMsg = validations.binStorage.message || errorMsg;
			} else if (validations.cardRestriction && !validations.cardRestriction.valid) {
				errorMsg = validations.cardRestriction.message || errorMsg;
			}
			updateBinStatus('invalid', errorMsg);
		}

		checkPayButtonState();
		return result;
	} catch (error) {
		console.error('BIN API validation error:', error);
		isBinApiPending = false;
		lastValidatedBin = null;
		return null;
	}
}
*/ // end BIN API validation disabled

// ── Card number formatting ────────────────────────────────────────────────────
function formatCardNumber(value) {
	const digits = value.replace(/\D/g, '');
	// Amex: 15 digits, formatted as 4-6-5
	if (/^3[47]/.test(digits)) {
		const d = digits.substring(0, 15);
		return d.replace(/^(\d{1,4})(\d{1,6})?(\d{1,5})?$/, (_, p1, p2, p3) => [p1, p2, p3].filter(Boolean).join(' '));
	}
	// All other cards: 16 digits, formatted as 4-4-4-4
	return digits
		.substring(0, 16)
		.replace(/(.{4})/g, '$1 ')
		.trim();
}

// ── Expiry formatting ────────────────────────────────────────────────────────
function formatExpiry(value) {
	let digits = value.replace(/\D/g, '').substring(0, 4);
	if (digits.length > 2) digits = `${digits.slice(0, 2)} / ${digits.slice(2)}`;
	return digits;
}

// ── Luhn check ───────────────────────────────────────────────────────────────
function luhnCheck(num) {
	let sum = 0;
	let alt = false;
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

// ── Browser fingerprint collection ──────────────────────────────────────────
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

// ── Field validation helpers ─────────────────────────────────────────────────
function showError(inputId, errorId, msg) {
	const input = document.getElementById(inputId);
	const err = document.getElementById(errorId);
	if (input) input.classList.add('error');
	if (err) {
		err.textContent = msg;
		err.classList.add('visible');
	}
}
function clearError(inputId, errorId) {
	const input = document.getElementById(inputId);
	const err = document.getElementById(errorId);
	if (input) input.classList.remove('error');
	if (err) {
		err.textContent = '';
		err.classList.remove('visible');
	}
}

// ── Pay button enable/disable based on field completeness ────────────────────
function checkPayButtonState() {
	const payBtn = document.getElementById('hp-pay-btn');
	if (!payBtn) return;

	const rawCard = (document.getElementById('hp-card-number')?.value || '').replace(/\s+/g, '');
	const expiry = (document.getElementById('hp-card-expiry')?.value || '').trim();
	const cvv = (document.getElementById('hp-card-cvv')?.value || '').trim();
	const holder = (document.getElementById('hp-card-holder')?.value || '').trim();
	// VAC mode: card number & expiry are pre-filled and guaranteed valid — skip luhn
	// BIN validation disabled — isBinValid check removed
	const cardOk = _vacActualCardNumber ? true : rawCard.length >= 13 && luhnCheck(rawCard);
	const expiryOk =
		/^\d{2}\s*\/\s*\d{2}$/.test(expiry) &&
		(() => {
			const m = expiry.match(/(\d{2})\s*\/\s*(\d{2})/);
			if (!m) return false;
			const month = parseInt(m[1]);
			const year = parseInt(`20${m[2]}`);
			const now = new Date();
			return month >= 1 && month <= 12 && new Date(year, month, 0) >= now;
		})();
	const cvvOk = /^\d{3,4}$/.test(cvv);
	const holderOk = holder.length >= 2;

	const allFilled = cardOk && expiryOk && cvvOk && holderOk;

	payBtn.disabled = !allFilled;
	payBtn.style.opacity = allFilled ? '' : '0.5';
	payBtn.style.cursor = allFilled ? '' : 'not-allowed';
}

// ── Per-field blur validators ─────────────────────────────────────────────────
function validateFieldOnBlur(fieldId) {
	switch (fieldId) {
		case 'hp-card-number': {
			const raw = (document.getElementById('hp-card-number')?.value || '').replace(/\s+/g, '');
			if (!raw || raw.length < 13 || !luhnCheck(raw)) {
				showError('hp-card-number', 'hp-card-number-error', t('err.cardNumber'));
			} else {
				clearError('hp-card-number', 'hp-card-number-error');
			}
			break;
		}
		case 'hp-card-expiry': {
			const expiry = (document.getElementById('hp-card-expiry')?.value || '').trim();
			const m = expiry.match(/^(\d{2})\s*\/\s*(\d{2})$/);
			if (!m) {
				showError('hp-card-expiry', 'hp-card-expiry-error', t('err.expiry'));
			} else {
				const month = parseInt(m[1]);
				const year = parseInt(`20${m[2]}`);
				const now = new Date();
				if (month < 1 || month > 12 || new Date(year, month, 0) < now) {
					showError('hp-card-expiry', 'hp-card-expiry-error', t('err.expiry'));
				} else {
					clearError('hp-card-expiry', 'hp-card-expiry-error');
				}
			}
			break;
		}
		case 'hp-card-cvv': {
			const cvv = (document.getElementById('hp-card-cvv')?.value || '').trim();
			if (!/^\d{3,4}$/.test(cvv)) {
				showError('hp-card-cvv', 'hp-card-cvv-error', t('err.cvv'));
			} else {
				clearError('hp-card-cvv', 'hp-card-cvv-error');
			}
			break;
		}
		case 'hp-card-holder': {
			const holder = (document.getElementById('hp-card-holder')?.value || '').trim();
			if (holder.length < 2) {
				showError('hp-card-holder', 'hp-card-holder-error', t('err.holder'));
			} else {
				clearError('hp-card-holder', 'hp-card-holder-error');
			}
			break;
		}
	}
}

function validateForm() {
	let valid = true;

	// Card number — skip luhn for VAC mode (card is pre-validated server-side)
	const rawCard = document.getElementById('hp-card-number').value.replace(/\s+/g, '');
	if (_vacActualCardNumber) {
		clearError('hp-card-number', 'hp-card-number-error');
	} else if (!rawCard || rawCard.length < 13 || !luhnCheck(rawCard)) {
		showError('hp-card-number', 'hp-card-number-error', t('err.cardNumber'));
		valid = false;
	} else {
		clearError('hp-card-number', 'hp-card-number-error');
	}

	// BIN match — disabled
	// if (!isBinValid) {
	// 	const _mk = currentMethod === 'mastercard' ? 'mc' : currentMethod;
	// 	showError('hp-card-number', 'hp-card-number-error', t(`bin.${_mk}.wrong`) || t('err.cardNumber'));
	// 	valid = false;
	// }

	// Expiry
	const expiry = document.getElementById('hp-card-expiry').value;
	const expiryMatch = expiry.match(/^(\d{2})\s*\/\s*(\d{2})$/);
	if (!expiryMatch) {
		showError('hp-card-expiry', 'hp-card-expiry-error', t('err.expiry'));
		valid = false;
	} else {
		const month = parseInt(expiryMatch[1]);
		const year = parseInt(`20${expiryMatch[2]}`);
		const now = new Date();
		const expDate = new Date(year, month, 0);
		if (month < 1 || month > 12 || expDate < now) {
			showError('hp-card-expiry', 'hp-card-expiry-error', t('err.expiry'));
			valid = false;
		} else {
			clearError('hp-card-expiry', 'hp-card-expiry-error');
		}
	}

	// CVV
	const cvv = document.getElementById('hp-card-cvv').value;
	if (!/^\d{3,4}$/.test(cvv)) {
		showError('hp-card-cvv', 'hp-card-cvv-error', t('err.cvv'));
		valid = false;
	} else {
		clearError('hp-card-cvv', 'hp-card-cvv-error');
	}

	// Holder
	const holder = document.getElementById('hp-card-holder').value.trim();
	if (holder.length < 2) {
		showError('hp-card-holder', 'hp-card-holder-error', t('err.holder'));
		valid = false;
	} else {
		clearError('hp-card-holder', 'hp-card-holder-error');
	}

	return valid;
}

// ── Pay button label ─────────────────────────────────────────────────────────
function updatePayButtonText() {
	const { order } = getPaymentData();
	const curr = (order.currency || order.curr_code || '').toUpperCase();
	const amount = order.amount
		? parseFloat(order.amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
		: '';
	const btn = document.getElementById('hp-pay-btn-text');
	if (btn) btn.textContent = `${t('pay.btn')} ${curr} ${amount}`;
}

// ── Reset form ───────────────────────────────────────────────────────────────
function resetCardForm() {
	const ids = [
		'hp-card-number',
		'hp-card-expiry',
		'hp-card-cvv',
		'hp-card-number-error',
		'hp-card-expiry-error',
		'hp-card-cvv-error',
		'hp-card-holder-error',
	];
	ids.forEach((id) => {
		const el = document.getElementById(id);
		if (!el) return;
		if (el.classList.contains('hp-form-input')) {
			// Only reset non-prefilled inputs
			if (!el.readOnly) el.value = '';
			el.classList.remove('error');
		} else if (el.classList.contains('hp-field-error')) {
			el.textContent = '';
			el.classList.remove('visible');
		}
	});
	// Reset card icon
	const img = document.getElementById('hp-card-brand-img');
	if (img) {
		img.src = '';
		img.classList.remove('visible');
	}
	// Clear detected brand so next card entry starts fresh
	detectedCardBrand = null;
	updateBinStatus();
}

// ── Form submission ──────────────────────────────────────────────────────────
async function submitPayment(e) {
	//NOSONAR
	e.preventDefault();

	// If currentMethod wasn't set by card input (e.g. pasted card), derive it now
	if (!currentMethod) {
		const rawDigits = (document.getElementById('hp-card-number')?.value || '').replace(/\s+/g, '');
		const brand = brandFromBinDigits(rawDigits);
		if (brand === 'MADA') currentMethod = 'mada';
		else if (brand === 'JAYWAN') currentMethod = 'jaywan';
		else if (brand === 'AMEX') currentMethod = 'amex';
		else if (brand === 'MASTER' || brand === 'MASTERDEBIT') currentMethod = 'mastercard';
		else currentMethod = 'visa'; // default fallback
		detectedCardBrand = brand;
	}
	if (!validateForm()) {
		// Scroll to first error
		const firstErr = document.querySelector('.hp-field-error.visible, .hp-bin-status.invalid');
		if (firstErr) firstErr.scrollIntoView({ behavior: 'smooth', block: 'center' });
		return;
	}

	const { order, merchant, acquirer } = getPaymentData();
	const payBtn = document.getElementById('hp-pay-btn');

	// Collect values — in VAC mode use the actual PAN stored at pre-fill time
	const cardNumber = _vacActualCardNumber || document.getElementById('hp-card-number').value.replace(/\s+/g, '');
	const cardExpiry = document.getElementById('hp-card-expiry').value.trim();
	const cardCvv = document.getElementById('hp-card-cvv').value.trim();
	const cardHolder = document.getElementById('hp-card-holder').value.trim();

	// Determine the precise HyperPay paymentBrand to send to the backend:
	//   1. Use `detectedCardBrand` if it was set by the BIN API or BIN-range detection
	//      (covers VISADEBIT, MASTERDEBIT, JAYWAN, VISAELECTRON, etc.)
	//   2. Fall back to the coarse method-level mapping when detection hasn't run yet.
	const methodToCardType = { mada: 'MADA', visa: 'VISA', mastercard: 'MASTER', jaywan: 'JAYWAN', amex: 'AMEX' };
	// Re-run BIN-based detection on the final card number as a safety net in case
	// the BIN API call was skipped (e.g., user pasted a card number very fast).
	const finalDigits = cardNumber.replace(/\s+/g, '');
	const binDerivedBrand = brandFromBinDigits(finalDigits);
	const cardType = detectedCardBrand || binDerivedBrand || methodToCardType[currentMethod] || 'VISA';

	// Browser fingerprint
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
		// Real browser fingerprint
		browser_info: browserInfo,
	};

	try {
		// Encrypt payload
		const encryptedPayload = await cryptoUtils.encryptJSON(payloadData, { aud: CheckoutCrypto.AUD.PAYMENT_SEAMLESS, tid: String(order._id) });

		// Show loader + disable button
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

		if (!response.ok) {
			throw new Error(`HTTP ${response.status}`);
		}

		const result = await response.json();

		if (result && result.data && result.data.action_url) {
			// Redirect to 3DS or success URL
			window.location.href = result.data.action_url;
		} else if (result && result.redirect_url) {
			window.location.href = result.redirect_url;
		} else {
			// Unexpected response — re-enable UI
			showLoader(false);
			payBtn.classList.remove('loading');
			payBtn.disabled = false;
			updatePayButtonText();
			console.warn('Unexpected payment response:', result);
		}
	} catch (err) {
		console.error('Payment submission error:', err);
		showLoader(false);
		payBtn.classList.remove('loading');
		payBtn.disabled = false;
		updatePayButtonText();
	}
}

// ── DOM Ready ────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
	const { order } = getPaymentData();
	const fetch_card = order.fetch_card ?? order.additional_info?.card_token?.flag;
	const vac_card_details = order.vac_card_details ?? null;
	const currCode = (order.currency || order.curr_code || 'AED').toUpperCase();

	// ── VAC mode: fetch_card=true → pre-fill card, card-only, no Apple/Samsung Pay ─
	if (fetch_card && vac_card_details && vac_card_details.card_number) {
		_vacActualCardNumber = vac_card_details.card_number;

		// 1. Pre-fill card number with masked display (first 6 + **** + last 4)
		const cardNumEl = document.getElementById('hp-card-number');
		if (cardNumEl) {
			cardNumEl.value = maskVacCardNumber(vac_card_details.card_number);
			cardNumEl.readOnly = true;
			cardNumEl.style.cssText += ';background:#f5f7fa;color:#555;cursor:not-allowed;';
		}

		// 2. Pre-fill expiry — card_exp_month '03', card_exp_year '2029' → '03 / 29'
		const expMonth = String(vac_card_details.card_exp_month || '').padStart(2, '0');
		const expYear = String(vac_card_details.card_exp_year || '').slice(-2);
		const expiryEl = document.getElementById('hp-card-expiry');
		if (expiryEl && expMonth && expYear) {
			expiryEl.value = `${expMonth} / ${expYear}`;
			expiryEl.readOnly = true;
			expiryEl.style.cssText += ';background:#f5f7fa;color:#555;cursor:not-allowed;';
		}

		// 3. Derive card brand / method from actual BIN
		const binDigits = vac_card_details.card_number.replace(/\D/g, '');
		detectedCardBrand = brandFromBinDigits(binDigits);
		currentMethod = isMadaBin(binDigits)
			? 'mada'
			: /^3[47]/.test(binDigits)
				? 'amex'
				: /^(5[1-5]|2[2-7])/.test(binDigits)
					? 'mastercard'
					: 'visa';
		isBinValid = true;
		updateCardBrandIcon(binDigits);
		updateSelectedMethodBadge();

		// 4. Hide Apple Pay / Samsung Pay — card-only mode
		const altPay = document.getElementById('alt-pay-methods');
		if (altPay) altPay.style.display = 'none';

		// 5. Focus CVV immediately so user can pay after entering it
		setTimeout(() => document.getElementById('hp-card-cvv')?.focus(), 150);
		checkPayButtonState();
	} else {
		// Normal (non-VAC) flow
		if (currCode === 'SAR') {
			currentMethod = 'mada';
			updateSelectedMethodBadge();
		}
		setTimeout(() => document.getElementById('hp-card-number')?.focus(), 100);
	}

	updatePayButtonText();

	// ── Card number input ───────────────────────────────────
	const cardNumInput = document.getElementById('hp-card-number');
	if (cardNumInput) {
		cardNumInput.addEventListener('input', (e) => {
			const raw = e.target.value.replace(/\D/g, '');
			e.target.value = formatCardNumber(raw);
			clearError('hp-card-number', 'hp-card-number-error');

			checkPayButtonState();

			if (raw.length >= 6) {
				// Show brand icon immediately (client-side, no API wait)
				updateCardBrandIcon(raw);

				// Auto-detect currentMethod from BIN digits (BIN API disabled)
				const brand = brandFromBinDigits(raw);
				if (brand === 'MADA') currentMethod = 'mada';
				else if (brand === 'JAYWAN') currentMethod = 'jaywan';
				else if (brand === 'AMEX') currentMethod = 'amex';
				else if (brand === 'MASTER' || brand === 'MASTERDEBIT') currentMethod = 'mastercard';
				else if (brand) currentMethod = 'visa';
				detectedCardBrand = brand;
				updateSelectedMethodBadge();

				// BIN validation disabled
				// const enteredBin = raw.substring(0, 6);
				// if (lastSeenInputBin !== enteredBin) {
				// 	lastSeenInputBin = enteredBin;
				// 	lastValidatedBin = null;
				// }
				// if (binCheckTimer !== null || isBinApiPending || lastValidatedBin === enteredBin) {
				// 	return;
				// }
				// updateBinStatus('pending', t('bin.checking'));
				// binCheckTimer = setTimeout(() => {
				// 	binCheckTimer = null;
				// 	validateBinWithAPI(raw);
				// }, 400);
			} else {
				const img = document.getElementById('hp-card-brand-img');
				if (img) {
					img.src = '';
					img.classList.remove('visible');
				}
			}

			// Auto-advance to expiry when 16 digits entered
			if (raw.length >= 16) {
				const expiry = document.getElementById('hp-card-expiry');
				if (expiry) expiry.focus();
			}
		});

		// Prevent copy/paste
		cardNumInput.addEventListener('blur', () => validateFieldOnBlur('hp-card-number'));
		['copy', 'cut', 'paste'].forEach((ev) => cardNumInput.addEventListener(ev, (e) => e.preventDefault()));
	}

	// ── Expiry input ────────────────────────────────────────
	const expiryInput = document.getElementById('hp-card-expiry');
	if (expiryInput) {
		expiryInput.addEventListener('input', (e) => {
			e.target.value = formatExpiry(e.target.value);
			checkPayButtonState();
			// Auto-advance to CVV when MM / YY is complete (7 chars: "MM / YY")
			if (e.target.value.replace(/[^\d]/g, '').length >= 4) {
				const cvv = document.getElementById('hp-card-cvv');
				if (cvv) cvv.focus();
			}
		});
		expiryInput.addEventListener('blur', () => validateFieldOnBlur('hp-card-expiry'));
		['copy', 'cut', 'paste'].forEach((ev) => expiryInput.addEventListener(ev, (e) => e.preventDefault()));
	}

	// ── CVV copy/paste prevention ────────────────────────────
	const cvvInput = document.getElementById('hp-card-cvv');
	if (cvvInput) {
		['copy', 'cut', 'paste'].forEach((ev) => cvvInput.addEventListener(ev, (e) => e.preventDefault()));

		// Only allow digits; auto-advance to cardholder name when complete
		cvvInput.addEventListener('input', (e) => {
			e.target.value = e.target.value.replace(/\D/g, '').substring(0, 4);
			checkPayButtonState();
		});
		cvvInput.addEventListener('blur', () => validateFieldOnBlur('hp-card-cvv'));
	}

	// ── CVV toggle (show/hide) ──────────────────────────────
	const cvvToggle = document.getElementById('hp-cvv-toggle');
	if (cvvToggle && cvvInput) {
		cvvToggle.addEventListener('click', () => {
			cvvVisible = !cvvVisible;
			cvvInput.type = cvvVisible ? 'text' : 'password';
			const icon = document.getElementById('hp-eye-icon');
			if (icon) {
				icon.innerHTML = cvvVisible
					? '<path d="M17.94 12c-.46 1.73-1.69 3.21-3.27 4.18M12 4.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5a11.27 11.27 0 005.94-1.68M1 1l22 22"/>'
					: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>';
			}
		});
	}

	// ── Cardholder name: letters, spaces, hyphens and apostrophes only ──
	const holderInput = document.getElementById('hp-card-holder');
	if (holderInput) {
		holderInput.addEventListener('input', (e) => {
			// Allow letters (including accented/Arabic), spaces, hyphens, apostrophes
			e.target.value = e.target.value.replace(/[^\p{L}\s\-']/gu, '');
			checkPayButtonState();
		});
		holderInput.addEventListener('blur', () => validateFieldOnBlur('hp-card-holder'));
	}

	// ── Country code: force uppercase ──────────────────────
	const countryInput = document.getElementById('hp-country');
	if (countryInput) {
		countryInput.addEventListener('input', (e) => {
			e.target.value = e.target.value
				.toUpperCase()
				.replace(/[^A-Z]/g, '')
				.substring(0, 2);
		});
		countryInput.addEventListener('blur', () => validateFieldOnBlur('hp-country'));
	}

	// ── Phone: numeric + symbols only ──────────────────────
	const phoneInput = document.getElementById('hp-phone');
	if (phoneInput) {
		phoneInput.addEventListener('input', (e) => {
			e.target.value = e.target.value.replace(/[^\d\s\-+()\+]/g, '');
			checkPayButtonState();
		});
		phoneInput.addEventListener('blur', () => validateFieldOnBlur('hp-phone'));
	}

	// ── Email / name blur + input for pay-button state ─────
	['hp-email', 'hp-first-name', 'hp-last-name'].forEach((id) => {
		const el = document.getElementById(id);
		if (el) {
			el.addEventListener('input', () => checkPayButtonState());
			el.addEventListener('blur', () => validateFieldOnBlur(id));
		}
	});

	// ── Billing field blur validators ───────────────────────
	['hp-street', 'hp-city'].forEach((id) => {
		const el = document.getElementById(id);
		if (el) el.addEventListener('blur', () => validateFieldOnBlur(id));
	});

	// ── Form submit ─────────────────────────────────────────
	const form = document.getElementById('hp-card-form');
	if (form) form.addEventListener('submit', submitPayment);

	// ── Initial translation ─────────────────────────────────
	applyTranslations();
	updatePayButtonText();
	checkPayButtonState();

	// Sync billingOpen state with server-rendered open class (set when billing data is prefilled)
	const billingSec = document.getElementById('hp-billing-section');
	if (billingSec && billingSec.classList.contains('open')) {
		billingOpen = true;
	}
});

// Expose globals used by inline onclick handlers in EJS
window.switchLang = switchLang;
window.selectMethod = selectMethod;
window.goBack = goBack;
window.toggleBilling = toggleBilling;

// ══════════════════════════════════════════════════════════════════════════════
//  APPLE PAY — Path A (encrypted token passthrough via HyperPay)
// ══════════════════════════════════════════════════════════════════════════════

/**
 * Check device Apple Pay support:
 * - If supported → attach click handler to <apple-pay-button>
 * - If not supported → hide the native button, show the fallback greyed-out button
 *   so the UI still shows Apple Pay as an option (but disabled).
 *
 * Uses canMakePaymentsWithActiveCard(merchantId) when a merchant identifier is
 * available so we can distinguish "device capable but no card enrolled" from
 * "device not capable at all". Falls back to canMakePayments() when no merchant
 * ID is configured.
 */
async function checkApplePayAvailability() {
	const appleBtn = document.getElementById('apple-pay-btn');
	const fallbackBtn = document.getElementById('apple-pay-fallback-btn');

	// Determine minimum required version (mada supportedNetwork needs version ≥ 5)
	const _apPd = getPaymentData();
	const _apCurrCode = (_apPd?.order?.currency || _apPd?.order?.curr_code || 'AED').toUpperCase();
	const _apMinVersion = _apCurrCode === 'SAR' ? 5 : 3;

	if (typeof window.ApplePaySession === 'undefined' || !ApplePaySession.supportsVersion(_apMinVersion)) {
		// Device/browser does not support Apple Pay (or required API version for this currency)
		if (appleBtn) appleBtn.style.display = 'none';
		if (fallbackBtn) fallbackBtn.style.display = 'block';
		return;
	}

	// Retrieve merchant identifier from acquirer credentials (set in the admin panel)
	const pd = _apPd;
	const merchantId = pd?.acquirer?.APPLE_PAY_MERCHANT_ID || '';

	let isSupported = false;
	try {
		if (merchantId) {
			// More precise check — only true if the user actually has a card enrolled
			isSupported = await ApplePaySession.canMakePaymentsWithActiveCard(merchantId);
		} else {
			// Fallback: device is Apple Pay capable (card may or may not be set up)
			isSupported = ApplePaySession.canMakePayments();
		}
	} catch (err) {
		console.warn('Apple Pay availability check failed:', err);
		isSupported = ApplePaySession.canMakePayments();
	}

	if (isSupported) {
		// Real Apple Pay — hook up the click handler
		if (appleBtn) appleBtn.addEventListener('click', initiateApplePay);
	} else {
		// Non-Apple device or no card enrolled: show greyed-out fallback
		if (appleBtn) appleBtn.style.display = 'none';
		if (fallbackBtn) fallbackBtn.style.display = 'block';
	}
}

/**
 * Kick off an Apple Pay session when the user clicks the button.
 */
async function initiateApplePay() {
	const pd = getPaymentData();
	if (!pd || !pd.order) {
		console.error('Apple Pay: payment data not found');
		return;
	}

	const order = pd.order;
	const currCode = (order.currency || order.curr_code || 'AED').toUpperCase();
	const amount = parseFloat(order.amount || '0').toFixed(2);
	const merchantName = pd.merchant?.name || 'PayFlow';

	// mada (Saudi network) requires Apple Pay JS API version ≥ 5 (per Apple docs).
	// Use version 5 for SAR, version 3 for all other currencies.
	const applePayVersion = currCode === 'SAR' ? 5 : 3;

	const paymentRequest = {
		countryCode: order.country_code || 'AE',
		currencyCode: currCode,
		supportedNetworks: ['visa', 'masterCard', 'amex', ...(currCode === 'SAR' ? ['mada'] : [])],
		merchantCapabilities: ['supports3DS', 'supportsCredit', 'supportsDebit'],
		total: {
			label: merchantName,
			amount: amount,
			type: 'final',
		},
		// Collect email + phone + name from the Apple Pay sheet.
		// Values fall back to pre-filled order data in onpaymentauthorized if not provided.
		requiredShippingContactFields: ['email', 'phone', 'name'],
		// Collect billing postal address for fraud checks and billing.street1 field in HyperPay.
		requiredBillingContactFields: ['postalAddress'],
	};

	let session;
	try {
		session = new ApplePaySession(applePayVersion, paymentRequest);
	} catch (err) {
		console.error('Apple Pay: Failed to create session', err);
		return;
	}

	// ── Phase 3b: Payment Method Selected ───────────────────────────────────
	// Required by Apple Pay JS API spec — must call completePaymentMethodSelection
	// even if amounts haven't changed, otherwise the session can time out.
	session.onpaymentmethodselected = (event) => {
		session.completePaymentMethodSelection({
			newTotal: { label: merchantName, amount, type: 'final' },
		});
	};

	// ── Phase 4: Merchant Validation ─────────────────────────────────────────
	session.onvalidatemerchant = async (event) => {
		try {
			const resp = await fetch('/core/apple-pay/validate-merchant', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ validationURL: event.validationURL }),
			});

			if (!resp.ok) {
				throw new Error(`Merchant validation failed: HTTP ${resp.status}`);
			}

			const result = await resp.json();
			// Our ApiResponse wraps data in result.data
			const merchantSession = result.data || result;
			session.completeMerchantValidation(merchantSession);
		} catch (err) {
			console.error('Apple Pay: Merchant validation error', err);
			session.abort();
		}
	};

	// ── Phase 5: Payment Authorized ──────────────────────────────────────────
	session.onpaymentauthorized = async (event) => {
		const payment = event.payment;
		// event.payment.token IS the full PKPaymentToken object:
		//   { paymentData, paymentMethod, transactionIdentifier }
		// Per HyperPay docs, applePay.paymentToken = full encrypted token created by Apple.
		// We send the entire token so HyperPay can decrypt + verify on their side.
		const applePayToken = payment.token;

		const { order: orderData, merchant, acquirer } = pd;

		// Build payload — same structure as card payment but with Apple Pay data
		const payloadData = {
			order: orderData,
			merchant,
			acquirer,
			// Signal this is an Apple Pay payment
			payment_method: 'APPLEPAY',
			apple_pay: {
				// Full PKPaymentToken — HyperPay decrypts paymentData on their side
				// using their Payment Processing Certificate (Path A passthrough)
				token: applePayToken,
				// Optional per HyperPay API ref (token.paymentMethod fields)
				cardNetwork: applePayToken.paymentMethod?.network || '',
				cardType: applePayToken.paymentMethod?.type || '',
			},
			// Pass billing/shipping contact populated by Apple Pay sheet
			payment_method_details: {
				type: 'APPLEPAY',
				customer_info: {
					email: payment.shippingContact?.emailAddress || orderData.customer_email || '',
					first_name: payment.shippingContact?.givenName || orderData.customer_first_name || '',
					last_name: payment.shippingContact?.familyName || orderData.customer_last_name || '',
					phone: payment.shippingContact?.phoneNumber || orderData.customer_mobile || '',
				},
				billing_address_details: payment.billingContact
					? {
						street1: (payment.billingContact.addressLines || [])[0] || '',
						city: payment.billingContact.locality || '',
						state: payment.billingContact.administrativeArea || '',
						country: (payment.billingContact.countryCode || '').toUpperCase() || 'AE',
						postcode: payment.billingContact.postalCode || '00000',
					}
					: null,
			},
		};

		try {
			showLoader(true);

			// Encrypt payload — same as card payment flow
			const encryptedPayload = await cryptoUtils.encryptJSON(payloadData, { aud: CheckoutCrypto.AUD.PAYMENT_SEAMLESS, tid: String(orderData._id) });

			const resp = await fetch(`/api/payment/seamless/${orderData._id}`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ payload: encryptedPayload }),
			});

			const result = await resp.json();

			// Resolve the redirect URL — priority: server response → order.success_url
			const redirectUrl =
				result?.data?.action_url || result?.redirect_url || result?.data?.success_url || orderData.success_url || null;

			if (result?.success === false || result?.status === false) {
				// Payment declined or failed
				session.completePayment({ status: ApplePaySession.STATUS_FAILURE });
				showLoader(false);
				// Show inline error
				const errMsg = result?.message || 'Apple Pay payment failed. Please try another method.';
				const errEl = document.createElement('div');
				errEl.className = 'hp-field-error apple-pay-error';
				errEl.style.cssText = 'padding:12px; margin-top:8px; text-align:center; background:#fff0f0; border-radius:6px;';
				errEl.textContent = errMsg;
				const appleContainer = document.getElementById('apple-pay-container');
				if (appleContainer) {
					const existing = appleContainer.querySelector('.apple-pay-error');
					if (existing) existing.remove();
					appleContainer.appendChild(errEl);
				}
				// Also redirect to failure_url if provided
				const failUrl = result?.data?.failure_url || orderData.failure_url;
				if (failUrl) {
					setTimeout(() => {
						window.location.href = failUrl;
					}, 1500);
				}
			} else {
				// Payment succeeded (or 3DS redirect)
				session.completePayment({ status: ApplePaySession.STATUS_SUCCESS });
				showLoader(false);
				if (redirectUrl) {
					window.location.href = redirectUrl;
				}
				// If no redirect URL is available the merchant's page handles it
			}
		} catch (err) {
			console.error('Apple Pay: Payment processing error', err);
			session.completePayment({ status: ApplePaySession.STATUS_FAILURE });
			showLoader(false);
		}
	};

	// ── Cancelled ────────────────────────────────────────────────────────────
	session.oncancel = () => {
		showLoader(false);
	};

	session.begin();
}

// Check availability once the Apple Pay SDK has loaded
// The SDK fires a custom event; fall back to a small timeout to be safe
document.addEventListener('DOMContentLoaded', () => {
	// Give the Apple Pay SDK script a moment to register the custom element
	setTimeout(() => checkApplePayAvailability(), 300);
});

// ══════════════════════════════════════════════════════════════════════════════
//  SAMSUNG PAY — S2S Option A (encrypted token passthrough via HyperPay)
// ══════════════════════════════════════════════════════════════════════════════
/* global SamsungPay */

/**
 * Check Samsung Pay availability using the Samsung Pay Web SDK.
 *
 * Strategy:
 *   • If the SDK loaded AND the device/browser supports Samsung Pay → show the
 *     active Samsung Pay button (samsung-pay-btn) inside its container.
 *   • If the SDK is present but isAvailable() returns false → show the greyed-
 *     out fallback button so the UI still surfaces the option.
 *   • If the SDK failed to load entirely → leave the container hidden (no cluttered
 *     "unavailable" button for browsers that never support Samsung Pay anyway).
 */
function checkSamsungPayAvailability() {
	const pd = getPaymentData();
	const serviceId = pd?.acquirer?.SAMSUNG_PAY_SERVICE_ID || '';

	const container = document.getElementById('samsung-pay-container');
	const activeBtn = document.getElementById('samsung-pay-btn');
	const fallbackBtn = document.getElementById('samsung-pay-fallback-btn');

	// Samsung Pay Web SDK exposes window.SamsungPay after loading
	// if (typeof window.SamsungPay === 'undefined' || !serviceId) {
	// 	// SDK not loaded or serviceId not configured — keep container hidden
	// 	return;
	// }

	// Show the container regardless so user sees something
	if (container) container.style.display = 'flex';

	try {
		SamsungPay.isAvailable(
			serviceId,
			// Success: device + browser support Samsung Pay
			function () {
				if (activeBtn) {
					activeBtn.style.display = 'flex';
					activeBtn.addEventListener('click', initiateSamsungPay);
				}
				if (fallbackBtn) fallbackBtn.style.display = 'none';
			},
			// Error: SDK loaded but Samsung Pay Not available (wrong browser, not Samsung device, etc.)
			function (err) {
				console.warn('Samsung Pay not available on this device:', err);
				if (activeBtn) activeBtn.style.display = 'none';
				if (fallbackBtn) fallbackBtn.style.display = 'flex';
			}
		);
	} catch (err) {
		console.warn('Samsung Pay availability check failed:', err);
		if (activeBtn) activeBtn.style.display = 'none';
		if (fallbackBtn) fallbackBtn.style.display = 'flex';
	}
}

/**
 * Initiate Samsung Pay payment when the user clicks the Samsung Pay button.
 *
 * Flow:
 *   1.  Call SamsungPay.connect() to display the Samsung Pay payment sheet.
 *   2.  Receive the encrypted paymentCredential.tokenData from the SDK.
 *   3.  Encrypt the full payload with the shared checkout crypto module (public-key JWE) and POST to the server.
 *   4.  Server calls createSamsungPayOrder() → HyperPay decrypts the token and
 *       charges the underlying card (VISA / MASTER / MADA).
 *   5.  Handle success / 3DS redirect / failure.
 */
async function initiateSamsungPay() {
	const pd = getPaymentData();
	if (!pd || !pd.order) {
		console.error('Samsung Pay: payment data not found');
		return;
	}

	const order = pd.order;
	const serviceId = pd?.acquirer?.SAMSUNG_PAY_SERVICE_ID || '';
	const currCode = (order.currency || order.curr_code || 'AED').toUpperCase();
	const amount = parseFloat(order.amount || '0').toFixed(2);
	const merchantName = pd.merchant?.name || 'PayFlow';

	if (!serviceId) {
		console.error('Samsung Pay: SAMSUNG_PAY_SERVICE_ID not configured in acquirer credentials');
		return;
	}

	// Transaction details sent to the Samsung Pay payment sheet
	const transactionDetails = {
		orderNumber: order._id ? String(order._id) : String(Date.now()),
		protocol: 'PROTOCOL_3DS',
		merchant: {
			name: merchantName,
			url: window.location.origin,
			countryCode: (order.country_code || 'AE').toUpperCase(),
		},
		amount: {
			option: 'FORMAT_TOTAL_PRICE_ONLY',
			currency: currCode,
			total: amount,
		},
		// Collect shipping/billing from the Samsung Pay sheet
		requiredBillingAddressFields: 'BILLING_NAME_AND_ADDRESS',
	};

	try {
		SamsungPay.connect(
			serviceId,
			transactionDetails,
			// Result callback
			async function (res) {
				if (!res || res.status !== 'CardInfo') {
					// User cancelled or error
					showLoader(false);
					return;
				}

				showLoader(true);

				const tokenData = res.paymentCredential?.tokenData;
				if (!tokenData) {
					console.error('Samsung Pay: tokenData missing from paymentCredential');
					showLoader(false);
					return;
				}

				// Extract billing contact if provided by the Samsung Pay sheet
				const billingInfo = res.paymentCredential?.billingAddress || {};

				const payloadData = {
					order,
					merchant: pd.merchant,
					acquirer: pd.acquirer,
					payment_method: 'SAMSUNGPAY',
					samsung_pay: {
						// Full encrypted token — HyperPay decrypts using the CSR configured on BIP
						token: tokenData,
					},
					payment_method_details: {
						type: 'SAMSUNGPAY',
						samsung_pay_token: tokenData,
						customer_info: {
							email: order.customer_email || order.billing_details?.email || '',
							first_name: billingInfo.firstName || order.customer_first_name || '',
							last_name: billingInfo.lastName || order.customer_last_name || '',
							phone: order.customer_mobile || order.billing_details?.phone || '',
						},
						billing_address_details: {
							street1: billingInfo.addressLine1 || order.billing_address || 'N/A',
							city: billingInfo.city || order.billing_city || 'N/A',
							state: billingInfo.state || 'N/A',
							country: (billingInfo.countryCode || order.country_code || 'AE').toUpperCase(),
							postcode: billingInfo.postalCode || '00000',
						},
					},
				};

				try {
					const encryptedPayload = await cryptoUtils.encryptJSON(payloadData, { aud: CheckoutCrypto.AUD.PAYMENT_SEAMLESS, tid: String(order._id) });

					const resp = await fetch(`/api/payment/seamless/${order._id}`, {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({ payload: encryptedPayload }),
					});

					const result = await resp.json();

					if (result && result.data && result.data.action_url) {
						// 3DS redirect
						window.location.href = result.data.action_url;
					} else if (result && result.redirect_url) {
						window.location.href = result.redirect_url;
					} else if (result && result.success !== false) {
						showLoader(false);
					} else {
						showLoader(false);
						const errMsg = result?.message || 'Samsung Pay payment failed. Please try another method.';
						const errEl = document.createElement('div');
						errEl.className = 'hp-field-error samsung-pay-error';
						errEl.style.cssText =
							'padding:12px; margin-top:8px; text-align:center; background:#fff0f0; border-radius:6px;';
						errEl.textContent = errMsg;
						const samsungContainer = document.getElementById('samsung-pay-container');
						if (samsungContainer) {
							const existing = samsungContainer.querySelector('.samsung-pay-error');
							if (existing) existing.remove();
							samsungContainer.appendChild(errEl);
						}
					}
				} catch (err) {
					console.error('Samsung Pay: Payment processing error', err);
					showLoader(false);
				}
			}
		);
	} catch (err) {
		console.error('Samsung Pay: connect() failed', err);
		showLoader(false);
	}
}

// Check Samsung Pay availability after SDK has had time to load
document.addEventListener('DOMContentLoaded', () => {
	setTimeout(checkSamsungPayAvailability, 500);
});
