const { LogoContentType } = require('../../types/paymentMethodMasters.js');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff]);
const RIFF = Buffer.from('RIFF', 'ascii');
const WEBP = Buffer.from('WEBP', 'ascii');

/**
 * The image type of a logo upload, read from its first bytes (magic numbers). The Content-Type and
 * file name the client sent are never trusted. Only PNG, JPEG and WebP are accepted: SVG (a
 * document that can carry script) and everything else answer null.
 * @param {Buffer} bytes
 * @returns {string|null} a LogoContentType value, or null
 */
function sniffLogoType(bytes) {
	if (!Buffer.isBuffer(bytes)) return null;
	if (bytes.length >= PNG_SIGNATURE.length && bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
		return LogoContentType.PNG;
	}
	if (bytes.length >= JPEG_SIGNATURE.length && bytes.subarray(0, JPEG_SIGNATURE.length).equals(JPEG_SIGNATURE)) {
		return LogoContentType.JPEG;
	}
	if (bytes.length >= 12 && bytes.subarray(0, 4).equals(RIFF) && bytes.subarray(8, 12).equals(WEBP)) {
		return LogoContentType.WEBP;
	}
	return null;
}

module.exports = { sniffLogoType };
