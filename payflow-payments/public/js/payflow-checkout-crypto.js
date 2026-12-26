/**
 * PayFlow checkout payload encryption (browser side).
 *
 * Encrypts request bodies to the server's PUBLIC key as a compact JWE
 * (RSA-OAEP-256 key wrap + A256GCM). No secret ships to the browser: the private key
 * stays on the server. Each payload is wrapped in an envelope that binds it to one endpoint
 * (`aud`), one order (`tid`) and the server's clock (`iat`), so a captured ciphertext cannot
 * be replayed elsewhere or later. Mirrors src/shared/utils/checkoutCrypto.js.
 *
 * Page scripts keep calling `cryptoUtils.encryptJSON(payload, { aud, tid })`.
 * If the key cannot be fetched, encryption fails and the caller must NOT send the request:
 * there is deliberately no plaintext fallback.
 */
(function (root) {
	'use strict';

	const ALG = 'RSA-OAEP-256';
	const ENC = 'A256GCM';
	const KEY_URL = '/api/checkout/public-key';
	const MAX_TID_LENGTH = 128;
	const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

	// Keep in sync with AUD in src/shared/utils/checkoutCrypto.js (a test compares them).
	const AUD = Object.freeze({
		PAYMENT_SEAMLESS: 'payment.seamless',
		PAYMENT_VALIDATE_BIN: 'payment.validate-bin',
		PAYMENT_NEW_VALIDATE_BIN: 'payment.new-validate-bin',
		ENBD_BALANCE_INQUIRY: 'enbd.balance-inquiry',
		ADOBE_PAY_NOW: 'adobe.pay-now',
		ADOBE_PAGE_LOAD: 'adobe.page-load',
	});
	const KNOWN_AUDIENCES = Object.values(AUD);

	const textEncoder = new TextEncoder();

	function toBase64Url(bytes) {
		let out = '';
		for (let i = 0; i < bytes.length; i += 3) {
			const b0 = bytes[i];
			const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
			const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
			out += B64URL[b0 >> 2] + B64URL[((b0 & 3) << 4) | (b1 >> 4)];
			if (i + 1 < bytes.length) out += B64URL[((b1 & 15) << 2) | (b2 >> 6)];
			if (i + 2 < bytes.length) out += B64URL[b2 & 63];
		}
		return out;
	}

	class CheckoutCrypto {
		/**
		 * @param {{ keyUrl?: string, fetchImpl?: Function, now?: () => number }} [options]
		 */
		constructor({ keyUrl = KEY_URL, fetchImpl, now = Date.now } = {}) {
			this._keyUrl = keyUrl;
			this._fetch = fetchImpl || ((...args) => globalThis.fetch(...args));
			this._now = now;
			this._keyPromise = null;
		}

		// One shared fetch for concurrent callers; a failure is never cached.
		_loadKey() {
			if (!this._keyPromise) {
				this._keyPromise = this._fetchKey().catch((error) => {
					this._keyPromise = null;
					throw error;
				});
			}
			return this._keyPromise;
		}

		async _fetchKey() {
			const response = await this._fetch(this._keyUrl, {
				method: 'GET',
				headers: { Accept: 'application/json' },
				credentials: 'same-origin',
				cache: 'no-store',
			});
			if (!response || !response.ok) {
				throw new Error('Unable to load the checkout encryption key');
			}
			const body = await response.json();
			const info = body && body.data;
			if (
				!info ||
				!info.jwk ||
				info.jwk.kty !== 'RSA' ||
				typeof info.kid !== 'string' ||
				info.kid === '' ||
				!Number.isInteger(info.serverTime)
			) {
				throw new Error('Unexpected checkout encryption key response');
			}
			const publicKey = await globalThis.crypto.subtle.importKey(
				'jwk',
				info.jwk,
				{ name: 'RSA-OAEP', hash: 'SHA-256' },
				false, // non-extractable
				['encrypt']
			);
			// Compensate for a wrong device clock: iat is built from the server's time.
			return { publicKey, kid: info.kid, offsetMs: info.serverTime * 1000 - this._now() };
		}

		/**
		 * @param {object} payload business object to encrypt
		 * @param {{ aud: string, tid: string }} binding endpoint and order this payload is bound to
		 * @returns {Promise<string>} compact JWE
		 */
		async encryptJSON(payload, { aud, tid } = {}) {
			if (!KNOWN_AUDIENCES.includes(aud)) {
				throw new Error('encryptJSON: a known aud is required');
			}
			if (typeof tid !== 'string' || tid === '' || tid.length > MAX_TID_LENGTH) {
				throw new Error('encryptJSON: tid must be a non-empty string of at most 128 characters');
			}
			if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
				throw new Error('encryptJSON: payload must be a JSON object');
			}

			const { publicKey, kid, offsetMs } = await this._loadKey();
			const subtle = globalThis.crypto.subtle;

			const envelope = { m: { iat: Math.floor((this._now() + offsetMs) / 1000), aud, tid }, d: payload };
			const protectedSegment = toBase64Url(textEncoder.encode(JSON.stringify({ alg: ALG, enc: ENC, kid })));

			const cek = globalThis.crypto.getRandomValues(new Uint8Array(32));
			const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
			const aesKey = await subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
			// WebCrypto appends the 16-byte tag to the ciphertext; JWE carries them separately.
			const sealed = new Uint8Array(
				await subtle.encrypt(
					{ name: 'AES-GCM', iv, additionalData: textEncoder.encode(protectedSegment), tagLength: 128 },
					aesKey,
					textEncoder.encode(JSON.stringify(envelope))
				)
			);
			const ciphertext = sealed.subarray(0, sealed.length - 16);
			const tag = sealed.subarray(sealed.length - 16);
			const encryptedKey = new Uint8Array(await subtle.encrypt({ name: 'RSA-OAEP' }, publicKey, cek));

			return [
				protectedSegment,
				toBase64Url(encryptedKey),
				toBase64Url(iv),
				toBase64Url(ciphertext),
				toBase64Url(tag),
			].join('.');
		}
	}

	CheckoutCrypto.AUD = AUD;

	if (typeof module !== 'undefined' && module.exports) {
		module.exports = { CheckoutCrypto };
	} else {
		root.CheckoutCrypto = CheckoutCrypto;
		root.cryptoUtils = new CheckoutCrypto();
	}
})(typeof window !== 'undefined' ? window : globalThis);
