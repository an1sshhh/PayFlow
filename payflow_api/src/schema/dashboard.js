const { Joi, runValidation, id, currency, isoDate } = require('./common.js');

/** The longest window a dashboard query may cover. */
const MAX_WINDOW_DAYS = 92;
const MAX_WINDOW_MS = MAX_WINDOW_DAYS * 24 * 60 * 60 * 1000;

/** Time series bucket sizes. */
const DashboardInterval = Object.freeze({ HOUR: 'hour', DAY: 'day' });

const windowRule = (value, helpers) => {
	const { from, to } = value;
	if (from && to) {
		if (from.getTime() >= to.getTime()) return helpers.message('from must be before to');
		if (to.getTime() - from.getTime() > MAX_WINDOW_MS) {
			return helpers.message(`the window may cover at most ${MAX_WINDOW_DAYS} days`);
		}
	}
	return value;
};

const windowKeys = {
	from: isoDate,
	to: isoDate,
	currency: currency.default('INR'),
	merchantId: id('merchant'), // admin scope selector, consumed by requireRole
};

const dashboardQuerySchema = Joi.object(windowKeys).custom(windowRule);
const timeseriesQuerySchema = Joi.object({
	...windowKeys,
	interval: Joi.string()
		.valid(...Object.values(DashboardInterval))
		.default(DashboardInterval.HOUR),
}).custom(windowRule);

/** Query of GET /core/dashboard/overview | gateways | methods | failures | system. */
const validateDashboardQuery = (query) => runValidation(dashboardQuerySchema, query, { query: true });
/** Query of GET /core/dashboard/timeseries. */
const validateTimeseriesQuery = (query) => runValidation(timeseriesQuerySchema, query, { query: true });

module.exports = { DashboardInterval, MAX_WINDOW_MS, validateDashboardQuery, validateTimeseriesQuery };
