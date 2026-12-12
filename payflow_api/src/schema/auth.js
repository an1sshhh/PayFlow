const { Joi, runValidation } = require('./common.js');

const PASSWORD_MIN_LENGTH = 8;
// bcrypt only looks at the first 72 bytes of its input.
const PASSWORD_MAX_BYTES = 72;
const PASSWORD_RULE =
	'{{#label}} must be 8-72 characters with at least one lowercase letter, one uppercase letter, one digit and one symbol';

/**
 * An email address of a panel user or a merchant contact: trimmed, lowercased, at most 254
 * characters. The domain is not checked against the public TLD list, so addresses of internal
 * domains (`owner@demo.payflow.local`) are accepted.
 */
const accountEmail = Joi.string()
	.trim()
	.lowercase()
	.email({ tlds: { allow: false } })
	.max(254);

/**
 * A new password (register, create user, change / reset password): 8-72 characters with at least
 * one lowercase letter, one uppercase letter, one digit and one symbol. The messages never echo
 * the value.
 */
const password = Joi.string()
	.min(PASSWORD_MIN_LENGTH)
	.max(PASSWORD_MAX_BYTES)
	.custom((value, helpers) => {
		const strong = /[a-z]/.test(value) && /[A-Z]/.test(value) && /[0-9]/.test(value) && /[^A-Za-z0-9]/.test(value);
		if (!strong || Buffer.byteLength(value, 'utf8') > PASSWORD_MAX_BYTES) return helpers.error('password.rule');
		return value;
	})
	.messages({
		'password.rule': PASSWORD_RULE,
		'string.min': PASSWORD_RULE,
		'string.max': PASSWORD_RULE,
	});

/** A password that is only compared with a stored hash (login, current password): no rules. */
const existingPassword = Joi.string().min(1).max(200);

const personName = Joi.string().trim().min(1).max(120);

const registerSchema = Joi.object({
	merchantName: Joi.string().trim().min(2).max(120).required(),
	email: accountEmail.required(),
	password: password.required(),
	name: personName.required(),
});

const loginSchema = Joi.object({
	email: accountEmail.required(),
	password: existingPassword.required(),
});

const refreshSchema = Joi.object({
	refreshToken: Joi.string().trim().min(1).max(4000).required(),
});

const changePasswordSchema = Joi.object({
	currentPassword: existingPassword.required(),
	newPassword: password
		.invalid(Joi.ref('currentPassword'))
		.required()
		.messages({ 'any.invalid': '{{#label}} must be different from the current password' }),
});

/** POST /core/auth/register */
const validateRegister = (payload) => runValidation(registerSchema, payload);
/** POST /core/auth/login */
const validateLogin = (payload) => runValidation(loginSchema, payload);
/** POST /core/auth/refresh */
const validateRefresh = (payload) => runValidation(refreshSchema, payload);
/** POST /core/auth/change-password */
const validateChangePassword = (payload) => runValidation(changePasswordSchema, payload);

module.exports = {
	accountEmail,
	password,
	personName,
	validateRegister,
	validateLogin,
	validateRefresh,
	validateChangePassword,
};
