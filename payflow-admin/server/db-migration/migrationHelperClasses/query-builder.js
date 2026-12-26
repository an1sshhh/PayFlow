/**
 * Query Builder Utility for DB Migration
 * Provides helper methods to build common queries easily
 */
class QueryBuilder {
	constructor() {
		this.query = {};
	}

	/**
	 * Create a new query builder instance
	 * @returns {QueryBuilder}
	 */
	static create() {
		return new QueryBuilder();
	}

	/**
	 * Filter by date range
	 * @param {string} field - Date field path (e.g., 'createdAt.$date')
	 * @param {string} startDate - Start date (ISO string or date string)
	 * @param {string} endDate - End date (ISO string or date string)
	 * @returns {QueryBuilder}
	 */
	dateRange(field, startDate, endDate) {
		this.query[field] = {
			$between: {
				start: startDate,
				end: endDate,
			},
		};
		return this;
	}

	/**
	 * Filter by date greater than or equal to
	 * @param {string} field - Date field path
	 * @param {string} date - Date value
	 * @returns {QueryBuilder}
	 */
	dateFrom(field, date) {
		if (!this.query[field]) this.query[field] = {};
		this.query[field].$gte = date;
		return this;
	}

	/**
	 * Filter by date less than or equal to
	 * @param {string} field - Date field path
	 * @param {string} date - Date value
	 * @returns {QueryBuilder}
	 */
	dateTo(field, date) {
		if (!this.query[field]) this.query[field] = {};
		this.query[field].$lte = date;
		return this;
	}

	/**
	 * Filter by array of values (IN operator)
	 * @param {string} field - Field path
	 * @param {Array} values - Array of values
	 * @returns {QueryBuilder}
	 */
	inArray(field, values) {
		this.query[field] = { $in: values };
		return this;
	}

	/**
	 * Filter by values NOT in array (NOT IN operator)
	 * @param {string} field - Field path
	 * @param {Array} values - Array of values to exclude
	 * @returns {QueryBuilder}
	 */
	notInArray(field, values) {
		this.query[field] = { $nin: values };
		return this;
	}

	/**
	 * Filter by exact value
	 * @param {string} field - Field path
	 * @param {*} value - Value to match
	 * @returns {QueryBuilder}
	 */
	equals(field, value) {
		this.query[field] = value;
		return this;
	}

	/**
	 * Filter by value not equal to
	 * @param {string} field - Field path
	 * @param {*} value - Value to not match
	 * @returns {QueryBuilder}
	 */
	notEquals(field, value) {
		this.query[field] = { $ne: value };
		return this;
	}

	/**
	 * Filter by numeric range
	 * @param {string} field - Field path
	 * @param {number} min - Minimum value (inclusive)
	 * @param {number} max - Maximum value (inclusive)
	 * @returns {QueryBuilder}
	 */
	numericRange(field, min, max) {
		this.query[field] = {
			$gte: min,
			$lte: max,
		};
		return this;
	}

	/**
	 * Filter by greater than
	 * @param {string} field - Field path
	 * @param {*} value - Value to compare
	 * @returns {QueryBuilder}
	 */
	greaterThan(field, value) {
		if (!this.query[field]) this.query[field] = {};
		this.query[field].$gt = value;
		return this;
	}

	/**
	 * Filter by greater than or equal to
	 * @param {string} field - Field path
	 * @param {*} value - Value to compare
	 * @returns {QueryBuilder}
	 */
	greaterThanOrEqual(field, value) {
		if (!this.query[field]) this.query[field] = {};
		this.query[field].$gte = value;
		return this;
	}

	/**
	 * Filter by less than
	 * @param {string} field - Field path
	 * @param {*} value - Value to compare
	 * @returns {QueryBuilder}
	 */
	lessThan(field, value) {
		if (!this.query[field]) this.query[field] = {};
		this.query[field].$lt = value;
		return this;
	}

	/**
	 * Filter by less than or equal to
	 * @param {string} field - Field path
	 * @param {*} value - Value to compare
	 * @returns {QueryBuilder}
	 */
	lessThanOrEqual(field, value) {
		if (!this.query[field]) this.query[field] = {};
		this.query[field].$lte = value;
		return this;
	}

	/**
	 * Filter by string contains (case-insensitive)
	 * @param {string} field - Field path
	 * @param {string} substring - Substring to search for
	 * @returns {QueryBuilder}
	 */
	contains(field, substring) {
		this.query[field] = { $contains: substring };
		return this;
	}

	/**
	 * Filter by regular expression
	 * @param {string} field - Field path
	 * @param {string} pattern - Regex pattern
	 * @param {string} flags - Regex flags (default: 'i')
	 * @returns {QueryBuilder}
	 */
	regex(field, pattern, flags = 'i') {
		this.query[field] = {
			$regex: {
				pattern,
				flags,
			},
		};
		return this;
	}

	/**
	 * Filter by field existence
	 * @param {string} field - Field path
	 * @param {boolean} exists - True if field should exist, false if it shouldn't
	 * @returns {QueryBuilder}
	 */
	exists(field, exists = true) {
		this.query[field] = { $exists: exists };
		return this;
	}

	/**
	 * Add OR condition
	 * @param {Array} conditions - Array of condition objects
	 * @returns {QueryBuilder}
	 */
	or(conditions) {
		this.query.$or = conditions;
		return this;
	}

	/**
	 * Add AND condition (explicit, though it's default behavior)
	 * @param {Array} conditions - Array of condition objects
	 * @returns {QueryBuilder}
	 */
	and(conditions) {
		this.query.$and = conditions;
		return this;
	}

	/**
	 * Add custom condition
	 * @param {string} field - Field path
	 * @param {*} condition - Custom condition object
	 * @returns {QueryBuilder}
	 */
	custom(field, condition) {
		this.query[field] = condition;
		return this;
	}

	/**
	 * Build and return the final query object
	 * @returns {Object} - Query object
	 */
	build() {
		return { ...this.query };
	}

	/**
	 * Reset the query builder
	 * @returns {QueryBuilder}
	 */
	reset() {
		this.query = {};
		return this;
	}

	/**
	 * Get query as JSON string
	 * @param {number} spaces - Indentation spaces for pretty printing
	 * @returns {string}
	 */
	toJSON(spaces = 2) {
		return JSON.stringify(this.query, null, spaces);
	}

	// Convenience methods for common order fields

	/**
	 * Filter by transaction IDs
	 * @param {Array} transIds - Array of transaction IDs
	 * @returns {QueryBuilder}
	 */
	transactionIds(transIds) {
		return this.inArray('trans_id', transIds);
	}

	/**
	 * Filter by merchant ID
	 * @param {string} merchantId - Merchant ID
	 * @returns {QueryBuilder}
	 */
	merchantId(merchantId) {
		return this.equals('merchant.id.$oid', merchantId);
	}

	/**
	 * Filter by order status
	 * @param {Array|string} statuses - Status or array of statuses
	 * @returns {QueryBuilder}
	 */
	status(statuses) {
		const statusArray = Array.isArray(statuses) ? statuses : [statuses];
		return this.inArray('status', statusArray);
	}

	/**
	 * Filter by currency
	 * @param {string} currency - Currency code
	 * @returns {QueryBuilder}
	 */
	currency(currency) {
		return this.equals('curr_code', currency);
	}

	/**
	 * Filter by amount range
	 * @param {number} min - Minimum amount
	 * @param {number} max - Maximum amount
	 * @returns {QueryBuilder}
	 */
	amountRange(min, max) {
		return this.numericRange('amount', min, max);
	}

	/**
	 * Filter by customer email (contains)
	 * @param {string} email - Email substring
	 * @returns {QueryBuilder}
	 */
	customerEmail(email) {
		return this.contains('customer_email', email);
	}

	/**
	 * Filter by payment method type
	 * @param {string} type - Payment method type (e.g., 'CARD')
	 * @returns {QueryBuilder}
	 */
	paymentMethodType(type) {
		return this.equals('payment_method_details.type', type);
	}

	/**
	 * Filter by created date range
	 * @param {string} startDate - Start date
	 * @param {string} endDate - End date
	 * @returns {QueryBuilder}
	 */
	createdBetween(startDate, endDate) {
		return this.dateRange('createdAt.$date', startDate, endDate);
	}

	/**
	 * Filter by updated date range
	 * @param {string} startDate - Start date
	 * @param {string} endDate - End date
	 * @returns {QueryBuilder}
	 */
	updatedBetween(startDate, endDate) {
		return this.dateRange('updatedAt.$date', startDate, endDate);
	}
}

module.exports = QueryBuilder;
