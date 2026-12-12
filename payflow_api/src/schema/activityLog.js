const { Joi, runValidation, csvList, paginationQuery } = require('./common.js');
const { ActivityActions, ActivityResourceTypes } = require('../types/activityActions.js');

// Ids of any kind (usr_..., key_..., pay_...) and the names of system actors (payment.poll_status).
const reference = Joi.string()
	.trim()
	.max(80)
	.pattern(/^[0-9A-Za-z_.:-]+$/)
	.messages({ 'string.pattern.base': '{{#label}} is not a valid id' });

const listActivityLogsSchema = Joi.object({
	...paginationQuery,
	action: csvList(Object.values(ActivityActions)),
	resourceType: Joi.string().valid(...Object.values(ActivityResourceTypes)),
	resourceId: reference,
	actorId: reference,
	q: Joi.string().trim().max(100),
});

/** GET /core/activity-logs */
const validateListActivityLogs = (query) => runValidation(listActivityLogsSchema, query, { query: true });

module.exports = { validateListActivityLogs };
