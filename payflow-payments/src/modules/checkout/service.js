const { getCheckoutPublicKeyInfo } = require('../../shared/utils/checkoutCrypto.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');

/** Public JWK, kid and server clock for the checkout pages. Never returns internal error detail. */
function getPublicKeyService() {
	try {
		return {
			success: true,
			statusCode: HttpStatus.OK,
			message: 'Checkout public key',
			data: getCheckoutPublicKeyInfo(),
		};
	} catch (_err) {
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: 'Checkout encryption is not available',
		};
	}
}

module.exports = { getPublicKeyService };
