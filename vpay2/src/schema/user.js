const { accountEmail, password, personName } = require('./auth.js');
const { Joi, runValidation, id, csvList, paginationQuery } = require('./common.js');
const { Roles, StaffRoles, UserStatus } = require('../types/roles.js');

const role = Joi.string().valid(...Object.values(Roles));

const listUsersSchema = Joi.object({
	...paginationQuery,
	role: csvList(Object.values(Roles)),
	status: csvList(Object.values(UserStatus)),
	q: Joi.string().trim().max(100),
});

const createUserSchema = Joi.object({
	email: accountEmail.required(),
	name: personName.required(),
	role: role.required(),
	password: password.required(),
	// Staff (super_admin, admin) belong to no merchant; a merchant user belongs to exactly one.
	merchantId: Joi.when('role', {
		is: Joi.valid(...StaffRoles),
		then: Joi.forbidden().messages({ 'any.unknown': '{{#label}} is not allowed for a staff user' }),
		otherwise: id('merchant').required(),
	}),
});

const updateUserSchema = Joi.object({
	name: personName,
	role,
	status: Joi.string().valid(...Object.values(UserStatus)),
})
	.min(1)
	.messages({ 'object.min': 'Provide at least one field to update' });

const resetPasswordSchema = Joi.object({
	newPassword: password.required(),
});

/** GET /core/users */
const validateListUsers = (query) => runValidation(listUsersSchema, query, { query: true });
/** POST /core/users */
const validateCreateUser = (payload) => runValidation(createUserSchema, payload);
/** PATCH /core/users/:userId */
const validateUpdateUser = (payload) => runValidation(updateUserSchema, payload);
/** POST /core/users/:userId/reset-password */
const validateResetPassword = (payload) => runValidation(resetPasswordSchema, payload);

module.exports = { validateListUsers, validateCreateUser, validateUpdateUser, validateResetPassword };
