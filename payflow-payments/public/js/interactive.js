/* ==========================================================================
	 PayFlow Interactive Checkout — interactive.js
	 Live 3D card preview layer for views/interactive.ejs.

	 Depends on the shared nexus-checkout.js payment controller (loaded
	 first, and deliberately left untouched — it also backs nexus/horizon),
	 which provides: getPaymentData(), showLoader(), formatCardNumber(),
	 getCardNumberDigits(), brandFromBinDigits(), checkPayButtonState(), the
	 per-field validators (validateCardNumberField / validateCvvField /
	 validateHolderField) and the session timer / cancel modal.

	 This file owns everything specific to interactive.ejs's DOM shape:
		 1. Mirrors the form inputs onto the 3D card preview (number, name,
				expiry, CVV) and flips the card when it is clicked — front
				(card UI) to back (CVV UI) and back again.
		 2. Bridges interactive.ejs's single combined "MM/YY" expiry field
				(#hp-card-expiry-input) to the split hp-card-expiry-month/
				hp-card-expiry-year field IDs that nexus-checkout.js's pay-button
				gate, submitPayment(), and VAC prefill expect, via a pair of
				hidden shim inputs kept in sync locally (see getExpiryParts()
				below) — nexus-checkout.js's own expiry validator/gate code is
				never modified.
		 3. Adds visual feedback (icon swap) to the CVV show/hide toggle.
		 4. When the page is rendered WITHOUT a real order (standalone design
				preview / demo), intercepts form submission (capture phase, before
				nexus-checkout.js's real submit handler) and runs a local demo flow
				so the page remains fully interactive. With a real order the real
				seamless payment flow in nexus-checkout.js takes over untouched.
	 ========================================================================== */

/* globals defined in public/js/nexus-checkout.js (loaded before this file) */
/* global getPaymentData:false, showLoader:false, getCardNumberDigits:false, getExpectedCvvLength:false, brandFromBinDigits:false, validateCardNumberField:false, validateCvvField:false, validateHolderField:false, checkPayButtonState:false */

(function () {
	'use strict';

	// ----------------------------------------------------------------------
	// Preview element refs
	// ----------------------------------------------------------------------
	var previewCard = document.getElementById('preview-card');
	var previewNumber = document.getElementById('preview-number');
	var previewName = document.getElementById('preview-name');
	var previewExpiry = document.getElementById('preview-expiry');
	var previewCvv = document.getElementById('preview-cvv');
	var previewBrandImgs = document.querySelectorAll('.vp-preview-brand-img');
	var successBanner = document.getElementById('success-banner');

	var state = { processing: false };

	// ----------------------------------------------------------------------
	// Expiry shim — interactive.ejs has a single combined "MM/YY" field
	// (#hp-card-expiry-input), but the shared nexus-checkout.js controller
	// (intentionally left untouched — it also backs nexus/horizon, which use
	// split hp-card-expiry-month / hp-card-expiry-year inputs) reads/writes
	// expiry through those two split field IDs everywhere: updatePayButtonGate(),
	// validateExpiryField(), submitPayment(), and the VAC-mode prefill.
	//
	// Rather than change that shared contract, create two hidden inputs with
	// those exact IDs and keep them mirrored to the visible combined field.
	// nexus-checkout.js's own DOMContentLoaded handler (which runs before this
	// file's, since this script loads after) attaches its input listeners to
	// them harmlessly (never fired, since we set .value directly instead of
	// simulating keystrokes) and treats them as the source of truth for
	// gating/validation/submission — exactly like it does on nexus/horizon.
	//
	// This block must run synchronously, before DOMContentLoaded fires, so
	// the shim inputs already exist by the time nexus-checkout.js's own
	// DOMContentLoaded handler (registered first, since its script tag runs
	// first) looks for them — e.g. for VAC-mode prefill.
	// ----------------------------------------------------------------------
	var expiryVisibleInput = document.getElementById('hp-card-expiry-input');
	var expiryShimMonth = document.getElementById('hp-card-expiry-month');
	var expiryShimYear = document.getElementById('hp-card-expiry-year');
	if (expiryVisibleInput && !expiryShimMonth && !expiryShimYear) {
		expiryShimMonth = document.createElement('input');
		expiryShimMonth.type = 'hidden';
		expiryShimMonth.id = 'hp-card-expiry-month';
		expiryShimYear = document.createElement('input');
		expiryShimYear.type = 'hidden';
		expiryShimYear.id = 'hp-card-expiry-year';
		expiryVisibleInput.insertAdjacentElement('afterend', expiryShimYear);
		expiryVisibleInput.insertAdjacentElement('afterend', expiryShimMonth);
	}

	// Single read path for the current expiry value, sourced from the shim
	// (kept in sync with the visible field below and, in VAC mode, prefilled
	// directly by nexus-checkout.js's own DOMContentLoaded handler).
	function getExpiryParts() {
		return { month: (expiryShimMonth?.value || '').trim(), year: (expiryShimYear?.value || '').trim() };
	}

	// Mirrors nexus-checkout.js's isExpiryValid() — duplicated locally so this
	// file owns all interactive-template-specific logic without editing the
	// shared controller.
	function isExpiryValidLocal(month, year) {
		if (!month || !year || year.length !== 2) return false;
		var m = parseInt(month, 10);
		var y = 2000 + parseInt(year, 10);
		if (m < 1 || m > 12 || isNaN(y)) return false;
		return new Date(y, m, 0) >= new Date();
	}

	// Validates the combined field and shows/clears its own error element
	// (hp-card-expiry-input-error) — nexus-checkout.js's validateExpiryField()
	// targets hp-card-expiry-month-error/hp-card-expiry-year-error, which
	// don't exist in interactive.ejs, so it can't surface errors for this
	// template's DOM shape.
	function validateExpiryFieldLocal() {
		var { month, year } = getExpiryParts();
		var errEl = document.getElementById('hp-card-expiry-input-error');
		var invalid = !month || month.length < 2 || !year || year.length < 2 || !isExpiryValidLocal(month, year);
		if (invalid) {
			expiryVisibleInput?.classList.add('error');
			if (errEl) {
				errEl.textContent =
					!month || !year || month.length < 2 || year.length < 2
						? 'Enter a valid expiry date'
						: 'This card has expired.';
				errEl.classList.add('visible');
			}
			return false;
		}
		expiryVisibleInput?.classList.remove('error');
		if (errEl) {
			errEl.textContent = '';
			errEl.classList.remove('visible');
		}
		return true;
	}

	// nexus-checkout.js's submitPayment() (the REAL, non-demo submit path)
	// calls validateForm(), which calls the global validateExpiryField() —
	// its original implementation targets hp-card-expiry-month-error /
	// hp-card-expiry-year-error, neither of which exist in interactive.ejs.
	// showError() there silently no-ops (getElementById returns null), so
	// an expired/invalid expiry blocked the real submit with zero visible
	// feedback. Override the global so both the real and demo submit paths
	// use this template's own combined-field validator.
	if (typeof window !== 'undefined') {
		window.validateExpiryField = validateExpiryFieldLocal;
	}

	// nexus-checkout.js's updatePayButtonText() rebuilds #hp-pay-btn-label
	// from scratch via textContent/append() on DOMContentLoaded (for every
	// order, real or demo) — it always renders the currency symbol and the
	// amount as plain sibling text nodes with a space between them. On a
	// long amount that space is the browser's cheapest wrap point, so the
	// symbol gets orphaned onto its own line above the number instead of
	// the number wrapping within itself — reads as broken, not just large.
	// Override the global (same technique as validateExpiryField above) so
	// the label is always rebuilt with the wrap-safe span structure this
	// template's CSS (.vp-pay-btn__symbol / .vp-pay-btn__amount) expects.
	function updatePayButtonTextLocal() {
		var pd = typeof getPaymentData === 'function' ? getPaymentData() : { order: {} };
		var order = pd.order || {};
		var currCode = (order.currency || order.curr_code || '').toUpperCase();
		var amount = order.amount
			? parseFloat(order.amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
			: '';
		var label = document.getElementById('hp-pay-btn-label');
		if (!label) return;
		label.textContent = '';
		label.append('Pay ');
		if (currCode === 'AED') {
			var aedIcon = document.createElement('span');
			aedIcon.className = 'aed';
			label.append(aedIcon);
		} else {
			var currSymbol =
				(function () {
					try {
						return new Intl.NumberFormat('en', { style: 'currency', currency: currCode })
							.formatToParts(0)
							.find(function (part) {
								return part.type === 'currency';
							})?.value;
					} catch {
						return currCode;
					}
				})() || currCode;
			var symbolSpan = document.createElement('span');
			symbolSpan.className = 'vp-pay-btn__symbol';
			symbolSpan.textContent = currSymbol;
			label.append(symbolSpan);
		}
		var amountSpan = document.createElement('span');
		amountSpan.className = 'vp-pay-btn__amount';
		amountSpan.textContent = amount;
		label.append(amountSpan);
	}
	if (typeof window !== 'undefined') {
		window.updatePayButtonText = updatePayButtonTextLocal;
	}

	// ----------------------------------------------------------------------
	// Demo mode detection — no real order payload → self-contained demo
	// ----------------------------------------------------------------------
	var paymentData = typeof getPaymentData === 'function' ? getPaymentData() : { order: {} };
	var orderData = paymentData.order || {};
	var isDemoMode = !(orderData._id || orderData.trans_id || orderData.merchant_order_token);

	// Brand logo per card scheme — same canonical paths used by the
	// PayFlow checkouts (nexus/horizon METHOD_LOGOS). JAYWAN has no
	// canonical logo asset in the repo, so the well stays empty for it.
	var BRAND_LOGOS = {
		MADA: '/images/png/cards-icons/mada.png',
		VISA: '/images/template_icons/visa-logo.svg',
		VISAELECTRON: '/images/template_icons/visa-logo.svg',
		VISADEBIT: '/images/template_icons/visa-logo.svg',
		MASTER: '/images/template_icons/Mastercard.svg',
		MASTERDEBIT: '/images/template_icons/Mastercard.svg',
		AMEX: '/images/template_icons/Amex.svg',
		DISCOVER: '/images/png/cards-icons/discover.jpeg',
		DINERS: '/images/png/cards-icons/diners_club_card.png',
		JCB: '/images/png/cards-icons/jcb_card.png',
		UNIONPAY: '/images/png/cards-icons/unionpay_card.png',
	};

	// Extra BIN rules for schemes that brandFromBinDigits() doesn't cover
	// (it stops at MADA/JAYWAN/VISAELECTRON/VISA/MASTER/AMEX/DISCOVER).
	// Same prefixes the other PayFlow checkouts use (checkout_enbd.js):
	// Diners 30[0-5]/36/38, JCB 35/2131/1800, UnionPay 62. Preview-only —
	// the shared payment logic in nexus-checkout.js is deliberately left
	// untouched (its ACCEPTED_BRANDS gate would otherwise reject these
	// schemes as unsupported in the real payment flow).
	var EXTRA_BIN_BRANDS = [
		{ brand: 'DINERS', re: /^(30[0-5]|3[68])/ },
		{ brand: 'JCB', re: /^(35|2131|1800)/ },
		{ brand: 'UNIONPAY', re: /^62/ },
	];

	// Resolve the scheme from the BIN: nexus's brandFromBinDigits first
	// (checks the MADA BIN lists before any prefix rule, so a MADA card
	// starting with "4" or "5" gets the MADA logo, not VISA), then the
	// preview-only fallback for Diners / JCB / UnionPay.
	function detectBrand(digits) {
		var brand = typeof brandFromBinDigits === 'function' ? brandFromBinDigits(digits) : null;
		if (!brand) {
			for (var i = 0; i < EXTRA_BIN_BRANDS.length; i++) {
				if (EXTRA_BIN_BRANDS[i].re.test(digits)) {
					brand = EXTRA_BIN_BRANDS[i].brand;
					break;
				}
			}
		}
		return brand;
	}

	// ----------------------------------------------------------------------
	// Preview renderers
	// ----------------------------------------------------------------------
	function renderPreviewNumber() {
		if (!previewNumber) return;
		var digits = typeof getCardNumberDigits === 'function' ? getCardNumberDigits() : '';
		// Pad to 16 with bullets, then split into the four 4-char groups
		var padded = (digits || '').padEnd(16, '\u2022');
		var spans = previewNumber.children;
		for (var i = 0; i < spans.length; i++) {
			spans[i].textContent = padded.slice(i * 4, i * 4 + 4);
		}
	}

	function renderPreviewName() {
		if (!previewName) return;
		var holder = (document.getElementById('hp-card-holder')?.value || '').trim();
		previewName.textContent = holder || 'Your Name';
	}

	function renderPreviewExpiry() {
		if (!previewExpiry) return;
		var parts = typeof getExpiryParts === 'function' ? getExpiryParts() : { month: '', year: '' };
		previewExpiry.textContent = parts.month && parts.year ? parts.month + ' / ' + parts.year : 'MM / YY';
	}

	function renderPreviewCvv() {
		if (!previewCvv) return;
		var cvvInputEl = document.getElementById('hp-card-cvv');
		var cvv = (cvvInputEl?.value || '').trim();
		// Mirror the real CVV input's show/hide state (toggled by
		// hp-cvv-toggle in nexus-checkout.js, which flips the input's type
		// between 'password' and 'text') onto the preview — masked with
		// bullets when hidden, shown in plain digits when revealed.
		var isRevealed = cvvInputEl?.type === 'text';
		previewCvv.textContent = cvv ? (isRevealed ? cvv : '\u2022'.repeat(cvv.length)) : '\u2022\u2022\u2022';
	}

	function renderPreviewBrand() {
		if (!previewBrandImgs.length) return;
		// detectBrand (see above) resolves the scheme from the BIN and
		// returns a logo path via BRAND_LOGOS.
		var brand = detectBrand(getCardNumberDigits());
		var src = BRAND_LOGOS[brand] || '';
		previewBrandImgs.forEach(function (img) {
			if (src) {
				img.src = src;
				img.alt = brand || '';
				img.classList.remove('vp-hidden');
			} else {
				// removeAttribute (not src='') avoids a pointless request
				// of the page URL when the attribute is cleared.
				img.removeAttribute('src');
				img.alt = '';
				img.classList.add('vp-hidden');
			}
		});
	}

	function refreshPreview() {
		renderPreviewNumber();
		renderPreviewName();
		renderPreviewExpiry();
		renderPreviewCvv();
		renderPreviewBrand();
	}

	// ----------------------------------------------------------------------
	// Auto-fit amount font size — shrinks the "Total Payable" amount and
	// the Pay button label to keep a large transaction amount on one line
	// instead of wrapping/overflowing. CSS clamp()/vw units can't do this
	// correctly here because they're relative to the viewport, not to
	// these specific boxes, so they don't actually respond to how long the
	// rendered number is. Measuring + resizing in JS does.
	// ----------------------------------------------------------------------
	var AMOUNT_MAX_FONT = 26;
	var AMOUNT_MIN_FONT = 15;
	var PAY_BTN_MAX_FONT = 15;
	var PAY_BTN_MIN_FONT = 11;

	// Shrinks `el`'s font-size (within [minPx, maxPx]) until its content
	// fits on one line inside `el`'s own box, or until minPx is reached —
	// whichever comes first. If it still doesn't fit at minPx, `valueEl`
	// (or `el` itself) falls back to wrapping via `wrapClass` rather than
	// silently overflowing the container.
	function fitTextToWidth(el, valueEl, maxPx, minPx, wrapClass) {
		if (!el) return;
		el.style.fontSize = maxPx + 'px';
		if (wrapClass) el.classList.remove(wrapClass);
		if (valueEl) valueEl.classList.remove(wrapClass);

		// Force single-line measurement even on elements whose CSS uses
		// flex-wrap: wrap (e.g. the pay button label) — otherwise the
		// browser "resolves" the overflow by wrapping onto a second line
		// before we ever measure it, and scrollWidth never exceeds
		// clientWidth, so the shrink loop below would never trigger.
		var prevFlexWrap = el.style.flexWrap;
		el.style.flexWrap = 'nowrap';

		var containerWidth = el.clientWidth;
		var contentWidth = el.scrollWidth;
		if (contentWidth <= containerWidth || containerWidth === 0) {
			el.style.flexWrap = prevFlexWrap;
			return;
		}

		var fontSize = maxPx;
		while (fontSize > minPx && contentWidth > containerWidth) {
			fontSize -= 1;
			el.style.fontSize = fontSize + 'px';
			contentWidth = el.scrollWidth;
		}

		el.style.flexWrap = prevFlexWrap;

		// Still doesn't fit even at the floor size — let the number itself
		// wrap rather than overflow the box.
		if (contentWidth > containerWidth) {
			if (wrapClass) (valueEl || el).classList.add(wrapClass);
		}
	}

	function fitAmountFontSize() {
		var summaryAmountEl = document.getElementById('hp-summary-amount');
		var summaryValueEl = summaryAmountEl?.querySelector('.vp-summary-amount__value');
		fitTextToWidth(summaryAmountEl, summaryValueEl, AMOUNT_MAX_FONT, AMOUNT_MIN_FONT, 'vp-summary-amount__value--wrap');

		var payLabelEl = document.getElementById('hp-pay-btn-label');
		fitTextToWidth(payLabelEl, null, PAY_BTN_MAX_FONT, PAY_BTN_MIN_FONT, null);
	}

	// ----------------------------------------------------------------------
	// Demo submit flow (capture phase → beats nexus's real submit handler)
	// ----------------------------------------------------------------------
	function setupDemoSubmit() {
		var form = document.getElementById('hp-card-form');
		var payBtn = document.getElementById('hp-pay-btn');
		var btnLabel = document.getElementById('hp-pay-btn-label');
		if (!form) return;

		// In demo mode there is no merchant/order, so nexus-checkout.js's
		// BIN-gated updatePayButtonGate() would keep the Pay button disabled
		// forever (it requires a successful BIN API result). Swap in a demo
		// gate that only checks field completeness. Reassigning the global
		// works because every caller (including nexus's own input handlers)
		// resolves updatePayButtonGate through the global scope.
		window.updatePayButtonGate = function () {
			if (!payBtn) return;
			var cardComplete = getCardNumberDigits().length >= 13;
			var cvv = (document.getElementById('hp-card-cvv')?.value || '').trim();
			var expectedLen = typeof getExpectedCvvLength === 'function' ? getExpectedCvvLength() : 3;
			var cvvComplete = expectedLen === 4 ? /^\d{4}$/.test(cvv) : /^\d{3}$/.test(cvv);
			var exp = typeof getExpiryParts === 'function' ? getExpiryParts() : { month: '', year: '' };
			var expiryComplete = exp.month.length === 2 && exp.year.length === 2;
			var holder = (document.getElementById('hp-card-holder')?.value || '').trim();
			var holderComplete = holder.length >= 1;
			var complete = cardComplete && cvvComplete && expiryComplete && holderComplete;
			payBtn.disabled = !complete;
			payBtn.classList.toggle('disabled', !complete);
		};

		// nexus-checkout.js renders the label from (empty) order data on
		// DOMContentLoaded — it runs before this file's handler, so set the
		// demo amount here to show a realistic label in standalone preview.
		if (btnLabel) {
			var demoAmount = payBtn ? payBtn.getAttribute('data-demo-amount') || '19' : '19';
			btnLabel.textContent =
				'Pay AED ' + Number(demoAmount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
		}

		form.addEventListener(
			'submit',
			function (e) {
				e.preventDefault();
				// Stop propagation so nexus-checkout.js's submitPayment never
				// fires in demo mode (it would POST to a non-existent order).
				e.stopImmediatePropagation();
				if (state.processing) return;
				if (payBtn && payBtn.disabled) return;

				// Reuse the shared per-field validators from nexus-checkout.js —
				// except expiry, which is validated locally against the visible
				// combined field (see validateExpiryFieldLocal above).
				var valid = true;
				if (typeof validateCardNumberField === 'function') valid = validateCardNumberField() && valid;
				valid = validateExpiryFieldLocal() && valid;
				if (typeof validateCvvField === 'function') valid = validateCvvField() && valid;
				if (typeof validateHolderField === 'function') valid = validateHolderField() && valid;
				if (!valid) {
					var firstErr = document.querySelector('.hp-field-error.visible');
					if (firstErr) firstErr.scrollIntoView({ behavior: 'smooth', block: 'center' });
					return;
				}

				state.processing = true;
				if (btnLabel) btnLabel.textContent = 'Processing\u2026';
				if (payBtn) {
					payBtn.classList.add('loading');
					payBtn.disabled = true;
				}
				if (typeof showLoader === 'function') showLoader(true);

				setTimeout(function () {
					state.processing = false;
					if (typeof showLoader === 'function') showLoader(false);
					if (payBtn) payBtn.classList.remove('loading');
					if (btnLabel) btnLabel.textContent = 'Paid';
					if (successBanner) successBanner.classList.add('visible');
					refreshPreview();
				}, 1400);
			},
			true
		);
	}

	// ----------------------------------------------------------------------
	// Wire up — runs after nexus-checkout.js's DOMContentLoaded handler
	// (this file is loaded after it), so VAC prefills are already in place
	// when the first refreshPreview() call reads the inputs.
	// ----------------------------------------------------------------------
	document.addEventListener('DOMContentLoaded', function () {
		var numberInput = document.getElementById('hp-card-number');
		var cvvInput = document.getElementById('hp-card-cvv');
		var holderInput = document.getElementById('hp-card-holder');

		// Hide the brand logo if an asset ever fails to load
		previewBrandImgs.forEach(function (img) {
			img.addEventListener('error', function () {
				this.removeAttribute('src');
				this.classList.add('vp-hidden');
			});
		});

		if (numberInput)
			numberInput.addEventListener('input', function () {
				flipToFront();
				refreshPreview();
			});
		if (holderInput)
			holderInput.addEventListener('input', function () {
				flipToFront();
				refreshPreview();
			});

		// ── VAC-mode expiry prefill sync ─────────────────────────────────────
		// nexus-checkout.js's own DOMContentLoaded handler (registered first,
		// so it runs before this one) prefills the hidden hp-card-expiry-month
		// /year shim directly when the order is in VAC mode. Mirror that onto
		// the visible combined field here so the user actually sees the
		// locked expiry instead of a blank input.
		if (expiryVisibleInput && expiryShimMonth?.value && expiryShimYear?.value && !expiryVisibleInput.value) {
			expiryVisibleInput.value = `${expiryShimMonth.value}/${expiryShimYear.value}`;
			if (expiryShimMonth.readOnly || expiryShimYear.readOnly) {
				expiryVisibleInput.readOnly = true;
				expiryVisibleInput.style.cssText += ';background:#f5f7fa;color:#555;cursor:not-allowed;';
			}
		}

		// ── Single-field expiry input (MM/YY) ───────────────────────────────
		// Formats as the user types, mirrors onto the live card preview, and
		// keeps the hidden hp-card-expiry-month/year shim in sync so
		// nexus-checkout.js's pay-button gate / submitPayment (which read
		// those two IDs) see an up-to-date value without ever knowing this
		// template uses a single combined field.
		if (expiryVisibleInput) {
			// Skip re-registering if this element was already read-only'd by
			// nexus-checkout.js's VAC-mode prefill (card_exp locked).
			expiryVisibleInput.addEventListener('input', function (e) {
				var digits = e.target.value.replace(/\D/g, '').substring(0, 4);
				e.target.value = digits.length >= 3 ? digits.substring(0, 2) + '/' + digits.substring(2) : digits;
				if (expiryShimMonth) expiryShimMonth.value = digits.substring(0, 2);
				if (expiryShimYear) expiryShimYear.value = digits.substring(2, 4);
				var hidden = document.getElementById('hp-card-expiry');
				if (hidden && digits.length === 4) hidden.value = digits.substring(0, 2) + ' / ' + digits.substring(2);
				var errEl = document.getElementById('hp-card-expiry-input-error');
				if (errEl) {
					errEl.textContent = '';
					errEl.classList.remove('visible');
				}
				expiryVisibleInput.classList.remove('error');
				if (typeof checkPayButtonState === 'function') checkPayButtonState();
				flipToFront();
				refreshPreview();
				if (digits.length === 4) document.getElementById('hp-card-cvv')?.focus();
			});
		}

		if (cvvInput) {
			cvvInput.addEventListener('input', function () {
				flipToBack();
				refreshPreview();
			});
		}

		// ── CVV eye toggle — visual feedback ─────────────────────────────────
		// nexus-checkout.js already wires hp-cvv-toggle to flip cvvInput.type
		// between 'password'/'text'; that handler alone gives no visual cue,
		// so clicking it looked like nothing happened. This adds a second,
		// independent listener that only swaps the icon (eye ⇄ eye-off) to
		// match the input's current type — it doesn't touch cvvInput.type
		// itself, so there's no risk of double-toggling.
		var cvvToggle = document.getElementById('hp-cvv-toggle');
		if (cvvToggle && cvvInput) {
			var EYE_ICON =
				'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
			var EYE_OFF_ICON =
				'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 11 8 11 8a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 1 12s4 8 11 8a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/></svg>';
			cvvToggle.addEventListener('click', function () {
				// nexus-checkout.js's own listener (registered first) already
				// flipped cvvInput.type by the time this fires, so read the
				// new state directly rather than tracking a separate flag.
				var isVisible = cvvInput.type === 'text';
				cvvToggle.innerHTML = isVisible ? EYE_OFF_ICON : EYE_ICON;
				cvvToggle.setAttribute('aria-label', isVisible ? 'Hide CVV' : 'Show CVV');
				renderPreviewCvv();
			});
		}

		// ── Auto-flip on focus ───────────────────────────────────────────────
		// Flips to the back (CVV side) while the CVV field is focused/being
		// typed into, and back to the front (card side) while any other
		// field (card number, expiry, cardholder name) is focused/being
		// typed into — mirrors the classic card-preview UX where the card
		// turns to show whichever side is relevant to what's being entered.
		// Clicking the card still manually flips it on top of this.
		function flipToFront() {
			previewCard?.classList.remove('is-flipped');
		}
		function flipToBack() {
			previewCard?.classList.add('is-flipped');
		}
		if (cvvInput) cvvInput.addEventListener('focus', flipToBack);
		if (numberInput) numberInput.addEventListener('focus', flipToFront);
		if (holderInput) holderInput.addEventListener('focus', flipToFront);
		if (expiryVisibleInput) expiryVisibleInput.addEventListener('focus', flipToFront);

		// Clicking the card flips it: front (card UI) to back (CVV UI)
		// and back again on the next click.
		if (previewCard) {
			previewCard.addEventListener('click', function () {
				previewCard.classList.toggle('is-flipped');
			});
		}

		refreshPreview();

		if (isDemoMode) setupDemoSubmit();

		fitAmountFontSize();
		window.addEventListener('resize', fitAmountFontSize);
	});
})();
