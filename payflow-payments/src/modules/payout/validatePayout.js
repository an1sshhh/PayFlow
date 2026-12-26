const { createIntentSchema } = require('./payoutSchema');
const { formatZodErrors } = require('../../shared/utils/index');
const { enrichLogWithOrder, extractIp } = require('../../shared/utils/index');
const { StepStatus } = require('./payoutStepStatus');
const ApiError = require('../../core/ApiError');
const { logType } = require('../../shared/loggers/types');
const { beneficiarySchema } = require('./beneficiaryAccSchema');
const Merchant = require('../../database/models/merchant');
const { is_valid_ip } = require('../../shared/utils/ip_whitelisting');
const { generateHashFromPayload } = require('./service');
const { head } = require('./route');

const validatePayout = async (req, res, next) => {
	//console.log('Validating payout request with body:', req.body);
	const parsed = createIntentSchema.safeParse(req.body ?? {});
	//console.log('Validation result:', parsed);
	const order = {
		merchant_order_token: req.body.merchant_order_token,
		amount: req.body.amount,
		curr_code: req.body.curr_code,
		merchant: { mid: req.headers.mid },
	};
	if (!parsed.success) {
		const errors = formatZodErrors(parsed.error);
		await enrichLogWithOrder(order, res, req.body, errors, StepStatus.PAYOUT_INVALID_REQUEST, logType.error);
		return next(ApiError.badRequest('Validation error', errors));
	}

	req.body = parsed.data;
	next();
};


const validateMerchant = async (req, res, next) => {
	const order = {
		merchant_order_token: req.body.merchant_order_token,
		amount: req.body.amount,
		curr_code: req.body.curr_code,
		merchant: { mid: req.headers.mid },
	};

	try {
		const { mid, password } = req.headers;
		const ip = extractIp(req);

		if (!mid || mid.trim() === '') {
			await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.MID_REQUIRED, logType.error);
			return next(
				ApiError.unauthorized('Missing mid in request headers.', { status: false, message: 'Unauthorized request' })
			);
		}

		if (!password || password.trim() === '') {
			await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.PASSWORD_REQUIRED, logType.error);
			return next(
				ApiError.unauthorized('Missing password in request headers.', {
					status: false,
					message: 'Unauthorized request',
				})
			);
		}

		// Fetch merchant details directly from database
		const merchantDetails = await Merchant.findOne(
			{ mid, password, status: 'A' },
			{
				name: 1,
				is_qr_code: 1,
				services: 1,
				is_bank_transfer: 1,
				min_bank_transfer_amt: 1,
				whitelabel_id: 1,
				basecurrency: 1,
				status: 1,
				_id: 1,
				mid: 1,
				payout_monitoring: 1,
				payout_hash_secret: 1, payout_hash_payload: 1, payout_enable_hash: 1
			}
		).lean();

		if (!merchantDetails) {
			await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.MERCHANT_NOT_FOUND, logType.error);
			return next(
				ApiError.unauthorized('Unauthorized request (invalid credentials or inactive merchant).', {
					status: false,
					message: 'Unauthorized request',
				})
			);
		}

		// IP Whitelist Validation
		const ipCheck = is_valid_ip(ip, merchantDetails.payout_monitoring?.restrictipaddress);
		//console.log('IP whitelist check result:', ipCheck);
		if (!ipCheck.status) {
			await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.IP_NOT_WHITELISTED, logType.error);
			return next(
				ApiError.forbidden('IP address is not whitelisted.', { status: false, message: 'Forbidden request' })
			);
		}

		// Payout Hash Validation (conditional)
		const isHashEnabled = merchantDetails.payout_enable_hash;
		// console.log('Payout hash enabled:', isHashEnabled);
		if (isHashEnabled) {
			const hashCheck = await validatePayoutHash(req.body.hash, req, merchantDetails);
			if (!hashCheck.ok) {
				await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.INVALID_PAYOUT_HASH, logType.error);
				return next(
					ApiError.unauthorized(hashCheck.message, { status: false, message: hashCheck.message })
				);
			}
		} else {
			// If merchant has not enabled payout hash validation, skip it.
			//console.log('Skipping payout hash validation for merchant', merchantDetails._id || merchantDetails.mid);
		}

		return next();
	} catch (err) {
		//console.error('Error in validateMerchant:', err);
		await enrichLogWithOrder(order, res, undefined, undefined, StepStatus.MERCHANT_AUTH_FAILED, logType.error);
		return next(ApiError.internal(undefined, err));
	}
};

const buildPayloadFromDef = (body = {}, payloadDef = '', mid = '', password = '', secretKey = '') => {
	if (!payloadDef) return '';
	const keys = payloadDef.split('|').map(k => k.trim());
	return keys
		.map(key => {
			const lk = key.toLowerCase();
			if (lk === 'mid') return mid || '';
			if (lk === 'password') return password || '';
			if (lk === 'secret_key') return secretKey;
			const foundKey = Object.keys(body).find(bk => bk.toLowerCase() === lk);
			return foundKey ? body[foundKey] : '';
		})
		.join('|');
};

// Helper: log and return an unauthorized error via next
// const respondUnauthorized = async (order, res, next, stepStatus, message, details) => {
// 	await enrichLogWithOrder(order, res, undefined, undefined, stepStatus, logType.error);
// 	return next(ApiError.unauthorized(message, details));
// };

async function validatePayoutHash(headerHash, req, merchantCfg) {

	try {

		const { mid, password } = req.headers;
		const merchantInfo = merchantCfg;

		if (merchantInfo.payout_enable_hash && merchantInfo.payout_enable_hash !== '') {

			const secretKey = merchantInfo.payout_hash_secret || '';
			const payloadDef = merchantInfo.payout_hash_payload || '';

			if (!secretKey) {
				// return await respondUnauthorized(
				// 	order,
				// 	res,
				// 	next,
				// 	StepStatus.MERCHANT_HASH_SECRET_KEY_NOT_CONFIGURED,
				// 	'Merchant hash validation enabled but no hash secret key configured',
				return { status: false, message: 'Merchant hash validation enabled but no hash_secret configured' }
				// );
			}

			if (!headerHash) {
				// return await respondUnauthorized(
				// 	order,
				// 	res,
				// 	next,
				// 	StepStatus.MERCHANT_HASH_NOT_PROVIDED,
				// 	'Missing hash in request body for hash validation.',
				return { status: false, message: 'Missing hash in request body for hash validation' }
				// );
			}

			const payload = buildPayloadFromDef(req.body, payloadDef, mid, password, secretKey);
			const computed = await generateHashFromPayload({ payload, secretKey });
			// console.log('Computed hash:', computed, 'Header hash:', headerHash);
			if (computed !== headerHash) {
				// return await respondUnauthorized(
				// 	order,
				// 	res,
				// 	next,
				// 	StepStatus.MERCHANT_INVALID_HASH,
				// 	'Invalid HASH.',
				return { status: false, message: 'Invalid HASH' }
				// );
			}
		}
		return { ok: true };

	} catch (err) {
		// console.log('[validatePayoutHash] error:', err.message || err);
		return { ok: false, message: 'Payout hash validation error' };
	}
}

const validateBeneficiaryAccount = async (req, res, next) => {
	const parsed = beneficiarySchema.safeParse(req.body ?? {});
	if (!parsed.success) {
		// Map Zod issues to the required response shape
		const issues = parsed.error.issues.map((iss) => {
			let path = Array.isArray(iss.path) ? iss.path : [];
			let key = path.length ? path[path.length - 1] : '';
			let label = path.length ? path.join('.') : key;

			// Remap beneficiary schema fields to match payoutSchema paths
			if (path.length === 1 && path[0] === 'beneficiary_account_no') {
				path = ['transferDetails', 'account_number'];
				key = 'account_number';
				label = 'transferDetails.account_number';
			}

			// If issue has no path but mentions account number, map it to transferDetails.account_number
			if ((path.length === 0 || (path.length === 1 && path[0] === '')) && iss.message) {
				const m = String(iss.message).toLowerCase();
				if (m.includes('account number') || m.includes('account_number')) {
					path = ['transferDetails', 'account_number'];
					key = 'account_number';
					label = 'transferDetails.account_number';
				}
			}

			return {
				message: iss.message,
				path: path,
				type: typeof iss.code === 'string' ? iss.code.toLowerCase() : String(iss.code).toLowerCase(),
				context: { label: label, key: key },
			};
		});
		const responseBody = {
			status: false,
			message: 'Invalid request',
			errors: issues,
		};
		const order = { merchant: { mid: req.headers.mid } };
		await enrichLogWithOrder(order, res, req.body, responseBody, StepStatus.PAYOUT_INVALID_REQUEST, logType.error);
		return res.status(400).json(responseBody);
	}
	req.body = parsed.data;
	return next();
};


module.exports = {
	validatePayout,
	validateBeneficiaryAccount,
	validateMerchant
};