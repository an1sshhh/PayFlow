const mongoose = require('mongoose');

/**
 * docs_login_codes — pending one-time sign-in codes for the developer docs.
 *
 * One row per email at a time; requesting a new code replaces the old one.
 * Only an HMAC of the code is stored. Rows are single-use (deleted on success),
 * allow 5 wrong guesses, and MongoDB removes them once `expires_at` passes.
 */
const docsLoginCodeSchema = new mongoose.Schema(
	{
		email: { type: String, required: true, unique: true, lowercase: true, trim: true },
		code_hash: { type: String, required: true },
		attempts: { type: Number, default: 0 },
		sent_at: { type: Date, required: true },
		expires_at: { type: Date, required: true, index: { expires: 0 } },
	},
	{ collection: 'docs_login_codes' }
);

module.exports = mongoose.model('docs_login_code', docsLoginCodeSchema);
