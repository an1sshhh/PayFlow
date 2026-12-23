const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

/**
 * Reads `page` and `limit` from a query object. Invalid or missing values fall back to the
 * defaults; `limit` is capped.
 * @param {object} [query] req.query or a validated copy of it
 * @param {{ defaultLimit?: number, maxLimit?: number }} [options]
 * @returns {{ page: number, limit: number, skip: number }}
 */
function parsePagination(query = {}, options = {}) {
	const defaultLimit = options.defaultLimit ?? DEFAULT_LIMIT;
	const maxLimit = options.maxLimit ?? MAX_LIMIT;
	const rawPage = Number.parseInt(query.page, 10);
	const rawLimit = Number.parseInt(query.limit, 10);
	const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : DEFAULT_PAGE;
	const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, maxLimit) : defaultLimit;
	return { page, limit, skip: (page - 1) * limit };
}

/**
 * Parses `sort=-createdAt` against a whitelist.
 * @param {string|undefined} value field name, `-` prefix = descending
 * @param {string[]} allowed whitelisted field names
 * @param {string} fallback used when `value` is empty (e.g. '-createdAt')
 * @returns {{ sort: Record<string, 1|-1> | null, field: string|null }} sort is null when the
 *          field is not whitelisted (the caller answers 400)
 */
function parseSort(value, allowed, fallback = '-createdAt') {
	const raw = typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback;
	const descending = raw.startsWith('-');
	const field = descending ? raw.slice(1) : raw;
	if (!allowed.includes(field)) return { sort: null, field };
	// _id as the tie-breaker keeps pages stable when many documents share a timestamp.
	return { sort: { [field]: descending ? -1 : 1, _id: descending ? -1 : 1 }, field };
}

/**
 * The `pagination` block of the response envelope.
 * @returns {{ currentPage: number, limit: number, totalPages: number, totalItems: number }}
 */
function buildPagination(page, limit, totalItems) {
	return {
		currentPage: page,
		limit,
		totalPages: totalItems === 0 ? 0 : Math.ceil(totalItems / limit),
		totalItems,
	};
}

/**
 * Runs a paginated find on a model.
 * @param {import('mongoose').Model} Model
 * @param {object} filter
 * @param {{ page: number, limit: number, sort?: object, select?: string|object, session?: object }} options
 * @returns {Promise<{ items: object[], pagination: object }>} items are lean objects
 */
async function paginate(Model, filter, options) {
	const { page, limit, sort = { createdAt: -1, _id: -1 }, select, session } = options;
	const query = Model.find(filter)
		.sort(sort)
		.skip((page - 1) * limit)
		.limit(limit);
	if (select) query.select(select);
	if (session) query.session(session);
	const countQuery = Model.countDocuments(filter);
	if (session) countQuery.session(session);
	const [items, totalItems] = await Promise.all([query.lean().exec(), countQuery.exec()]);
	return { items, pagination: buildPagination(page, limit, totalItems) };
}

/**
 * `createdAt` range filter from `from` (inclusive) / `to` (exclusive) Date values.
 * @returns {object} `{}` when neither is given, otherwise `{ [field]: { $gte?, $lt? } }`
 */
function dateRangeFilter(from, to, field = 'createdAt') {
	const range = {};
	if (from instanceof Date && !Number.isNaN(from.getTime())) range.$gte = from;
	if (to instanceof Date && !Number.isNaN(to.getTime())) range.$lt = to;
	return Object.keys(range).length > 0 ? { [field]: range } : {};
}

/** @returns {string} `value` with every regular expression metacharacter escaped */
function escapeRegex(value) {
	return String(value).replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
}

/**
 * Case-insensitive "contains" filter for a free-text query parameter; the input is escaped, so it
 * is matched literally (never as a regular expression).
 * @param {string} value
 * @returns {{ $regex: string, $options: 'i' }}
 */
function containsFilter(value) {
	return { $regex: escapeRegex(value), $options: 'i' };
}

module.exports = {
	DEFAULT_PAGE,
	DEFAULT_LIMIT,
	MAX_LIMIT,
	parsePagination,
	parseSort,
	buildPagination,
	paginate,
	dateRangeFilter,
	escapeRegex,
	containsFilter,
};
