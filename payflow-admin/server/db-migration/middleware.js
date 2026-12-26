const crypto = require('crypto');
const ApiError = require('../core/ApiError.js');
const { HttpStatus } = require('../types/enums/httpStatusCode.js');
const config = require('../config.js');

// Constant-time string comparison that does not leak length/content via timing.
const safeEqual = (a, b) => {
	const bufA = Buffer.from(String(a));
	const bufB = Buffer.from(String(b));
	if (bufA.length !== bufB.length) {
		// Compare against self to keep timing uniform, then fail.
		crypto.timingSafeEqual(bufA, bufA);
		return false;
	}
	return crypto.timingSafeEqual(bufA, bufB);
};

const authenticateDbMigration = (req, res, next) => {
	try {
		// Extract credentials from headers instead of body
		const id = req.headers['x-migration-id'];
		const password = req.headers['x-migration-password'];

		// Credentials are sourced from the environment. Fail closed if unset
		// so the migration API can never be reached with built-in defaults.
		const validId = config.db_migration_id;
		const validPassword = config.db_migration_password;

		if (!validId || !validPassword) {
			throw new ApiError(HttpStatus.SERVICE_UNAVAILABLE, 'Migration API is not configured', {
				message: 'DB_MIGRATION_ID / DB_MIGRATION_PASSWORD are not set',
			});
		}

		if (!id || !password) {
			throw new ApiError(HttpStatus.UNAUTHORIZED, 'Migration ID and password are required in headers', {
				message: 'Missing credentials',
			});
		}

		const idOk = safeEqual(id, validId);
		const pwOk = safeEqual(password, validPassword);
		if (!idOk || !pwOk) {
			throw new ApiError(HttpStatus.UNAUTHORIZED, 'Invalid migration credentials', {
				message: 'Invalid credentials',
			});
		}

		next();
	} catch (error) {
		next(error);
	}
};

module.exports = {
	authenticateDbMigration,
};
