const multer = require('multer');

const ApiError = require('../core/ApiError.js');
const { HttpStatus } = require('../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../types/errorCodes.js');

/**
 * Single-file multipart uploads (`multipart/form-data`), parsed by multer (busboy) into memory -
 * the only multipart parser of the API. Strict limits: one file in the named field, a few small
 * text fields at most, nothing written to disk. What the file IS (image type, CSV text) is checked
 * by the service from its bytes; the client's Content-Type and file name are not trusted.
 *
 *   router.put('/:id/logo', requireRole(...), singleFileUpload('logo', { maxBytes: 200 * 1024 }), controller.x);
 *
 * Afterwards `req.file` is `{ buffer, size, originalname, mimetype }`, or undefined when the request
 * carried no file (or was not multipart) - the controller answers that with 400.
 *
 * Errors: a file over `maxBytes` -> 413 PAYLOAD_TOO_LARGE; a file in another field, a second file,
 * too many parts or a malformed body -> 400 VALIDATION_ERROR (issue path = the field name).
 *
 * @param {string} field the form field that carries the file
 * @param {{ maxBytes: number }} options
 */
function singleFileUpload(field, { maxBytes }) {
	const parser = multer({
		storage: multer.memoryStorage(),
		limits: { fileSize: maxBytes, files: 1, fields: 5, fieldSize: 1024, parts: 6, headerPairs: 50 },
	}).single(field);

	return function uploadFile(req, res, next) {
		parser(req, res, (error) => {
			if (!error) return next();
			if (error.code === 'LIMIT_FILE_SIZE') {
				return next(
					new ApiError(
						HttpStatus.PAYLOAD_TOO_LARGE,
						`${field} must be at most ${Math.floor(maxBytes / 1024)} KB`,
						ErrorCodes.PAYLOAD_TOO_LARGE,
						{ issues: [{ path: field, message: `${field} must be at most ${maxBytes} bytes` }], maxBytes }
					)
				);
			}
			const message =
				error instanceof multer.MulterError
					? error.code === 'LIMIT_UNEXPECTED_FILE'
						? `Send exactly one file, in the form field "${field}"`
						: `The upload was refused: ${error.message}`
					: 'The multipart body could not be read';
			return next(ApiError.validation(message, { issues: [{ path: field, message }] }));
		});
	};
}

module.exports = { singleFileUpload };
