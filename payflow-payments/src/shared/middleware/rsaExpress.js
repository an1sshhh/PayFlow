const { rsaDecryptMiddleware, rsaEncryptMiddleware } = require('./rsaCrypto');
const config = require('../../config');

// Middleware that only decrypts incoming request bodies when header
// `encryption` is truthy and sets `req.body` to the decrypted payload.
function rsaDecryptRequest(req, res, next) {
	const isEncryptedHeader = req.headers && (req.headers.encryption === 'true' || req.headers.encryption === true || req.headers.encryption === '1');
	// Only attempt decryption if header requests encryption AND the body actually
	// looks like an encrypted envelope. This lets clients request an encrypted
	// response by setting the header without having to encrypt the request body.
	const hasEncryptedBody = req.body && (req.body.encrypted || (req.body.encryptedKey && req.body.encryptedData));
	if (!isEncryptedHeader) return next();
	if (!hasEncryptedBody) {
		//console.log('encryption header set but request body not encrypted; skipping decryption');
		return next();
	}

	try {
		const privateKeyInput = req.merchantKeys && req.merchantKeys.privateKey ? req.merchantKeys.privateKey : undefined;
		const decrypted = rsaDecryptMiddleware(req, privateKeyInput);
		req.body = decrypted;
		return next();
	} catch (err) {
		console.error('RSA decrypt failed:', err);
		return res.status(400).json({ status: false, message: 'Invalid encrypted payload' });
	}
}

// Middleware that wraps `res.send` to encrypt outgoing responses when
// header `encryption` is truthy.
function rsaEncryptResponse(req, res, next) {
	const isEncrypted = req.headers && (req.headers.encryption === 'true' || req.headers.encryption === true || req.headers.encryption === '1');
	//console.log('Response encryption is', isEncrypted ? 'enabled' : 'disabled');
	if (!isEncrypted) return next();
	//console.log('Response encryption flag', isEncrypted);
	// Buffer response body by overriding res.write/res.end so we can encrypt
	// the final payload regardless of other wrappers.
	const originalWrite = res.write.bind(res);
	const originalEnd = res.end.bind(res);
	const chunks = [];

	res.write = function (chunk, encoding, callback) {
		try {
			if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
		} catch (e) {
			console.error('Error buffering response chunk for encryption:', e);
		}
		if (typeof callback === 'function') callback();
	};

	// Ensure res.send goes through our buffered path so responses are encrypted
	// when `encryption` header is set. This forwards to the overridden write/end
	// so the final payload is available for encryption in res.end.
	res.send = function (body) {
		try {
			if (body === undefined) return res.end();
			if (typeof body === 'object') {
				// Let objects be stringified as express would normally do
				body = JSON.stringify(body);
			}
			res.write(body);
			res.end();
		} catch (e) {
			// Fallback to original end to avoid hanging
			try {
				originalEnd(body, 'utf8');
			} catch (err) {
				console.error('res.send fallback failed:', err);
			}
		}
	};

	res.end = function (chunk, encoding, callback) {
		try {
			if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));

			const bodyBuffer = Buffer.concat(chunks);
			let bodyObj;
			let isJson = true;
			try {
				bodyObj = JSON.parse(bodyBuffer.toString('utf8'));
			} catch (e) {
				isJson = false;
				bodyObj = bodyBuffer.toString('utf8');
			}

			// Encrypt any final response body when encryption header is set.
			try {
				let payloadToEncrypt = isJson ? bodyObj : bodyBuffer.toString('utf8');
				const pubKeyInput = req.merchantKeys && req.merchantKeys.publicKey ? req.merchantKeys.publicKey : config.rsa_public_key;
				const encrypted = rsaEncryptMiddleware(pubKeyInput, payloadToEncrypt);
				const envelope = JSON.stringify({ status: true, data: encrypted });
				res.setHeader('Content-Type', 'application/json');
				//console.log('Encrypting final response for', req.originalUrl);
				originalEnd(envelope, 'utf8', callback);
			} catch (err) {
				console.error('RSA encrypt failed:', err);
				// If encryption fails, return a failure envelope
				try {
					const failure = JSON.stringify({ status: false, message: 'Failed to encrypt response' });
					res.setHeader('Content-Type', 'application/json');
					originalEnd(failure, 'utf8', callback);
				} catch (e) {
					// As a last resort, send original body
					originalEnd(bodyBuffer, 'utf8', callback);
				}
			}
		} catch (err) {
			console.error('Error finalizing encrypted response:', err);
			// Fallback to original end with whatever we have buffered
			try {
				originalEnd(chunk, encoding, callback);
			} catch (e) {
				// ignore
			}
		}
	};

	return next();
}

// Backwards-compatible composed middleware that performs both decrypt
// (request) and encrypt (response) behavior in one call.
function rsaExpressMiddleware(req, res, next) {
	rsaDecryptRequest(req, res, function (err) {
		if (err) return next(err);
		rsaEncryptResponse(req, res, next);
	});
}

module.exports = {
	rsaExpressMiddleware,
	rsaDecryptRequest,
	rsaEncryptResponse,
};
