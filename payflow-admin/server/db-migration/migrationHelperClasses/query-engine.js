/**
 * Query Engine for filtering JSON data based on various criteria
 * Supports date ranges, array filters, comparison operators, and nested object filtering
 */
class QueryEngine {
	constructor(logger) {
		this.logger = logger;
		this.supportedOperators = {
			// Comparison operators
			$eq: (value, filterValue) => value === filterValue,
			$ne: (value, filterValue) => value !== filterValue,
			$gt: (value, filterValue) => value > filterValue,
			$gte: (value, filterValue) => value >= filterValue,
			$lt: (value, filterValue) => value < filterValue,
			$lte: (value, filterValue) => value <= filterValue,

			// Array operators
			$in: (value, filterValue) => Array.isArray(filterValue) && filterValue.includes(value),
			$nin: (value, filterValue) => Array.isArray(filterValue) && !filterValue.includes(value),

			// String operators
			$regex: (value, filterValue) => {
				const regex = new RegExp(filterValue.pattern, filterValue.flags || 'i');
				return regex.test(String(value));
			},
			$contains: (value, filterValue) => String(value).toLowerCase().includes(String(filterValue).toLowerCase()),

			// Date operators with IST timezone support
			$between: (value, filterValue) => {
				// Convert stored UTC date to IST
				const utcDate = new Date(value);
				const istDate = new Date(utcDate.getTime() + (5.5 * 60 * 60 * 1000));
				
				// Extract just the date part from IST date (YYYY-MM-DD format)
				const istDateStr = istDate.toISOString().split('T')[0];
				
				// Compare with start and end dates from query
				return istDateStr >= filterValue.start && istDateStr <= filterValue.end;
			},

			// Existence operators
			$exists: (value, filterValue) =>
				filterValue ? value !== undefined && value !== null : value === undefined || value === null,
		};
	}

	/**
	 * Apply query filters to JSON data array
	 * @param {Array} data - Array of objects to filter
	 * @param {Object} query - Query object with filter criteria
	 * @returns {Array} - Filtered array
	 */
	applyFilters(data, query) {
		if (!query || Object.keys(query).length === 0) {
			this.logger && this.logger.info('No query filters provided, returning all data');
			return data;
		}

		this.logger && this.logger.info(`Applying filters to ${data.length} records`);
		this.logger && this.logger.info(`Query filters: ${JSON.stringify(query, null, 2)}`);

		const filteredData = data.filter((record) => {
			return this.matchesQuery(record, query);
		});

		this.logger && this.logger.info(`Filtered result: ${filteredData.length} records match the criteria`);
		return filteredData;
	}

	/**
	 * Check if a record matches the query criteria
	 * @param {Object} record - Single record to check
	 * @param {Object} query - Query object
	 * @returns {boolean} - True if record matches
	 */
	matchesQuery(record, query) {
		for (const [field, condition] of Object.entries(query)) {
			if (field === '$and') {
				if (!Array.isArray(condition) || !condition.every((subQuery) => this.matchesQuery(record, subQuery))) {
					return false;
				}
				continue;
			}

			if (field === '$or') {
				if (!Array.isArray(condition) || !condition.some((subQuery) => this.matchesQuery(record, subQuery))) {
					return false;
				}
				continue;
			}

			if (!this.matchesFieldCondition(record, field, condition)) {
				return false;
			}
		}

		return true;
	}

	/**
	 * Check if a field matches the condition
	 * @param {Object} record - Record to check
	 * @param {string} field - Field path (supports nested fields with dot notation)
	 * @param {*} condition - Condition to match
	 * @returns {boolean} - True if field matches condition
	 */
	matchesFieldCondition(record, field, condition) {
		const fieldValue = this.getNestedValue(record, field);

		// Handle direct value comparison
		if (typeof condition !== 'object' || condition === null || Array.isArray(condition)) {
			return this.supportedOperators['$eq'](fieldValue, condition);
		}

		// Handle operator-based conditions
		for (const [operator, value] of Object.entries(condition)) {
			if (this.supportedOperators[operator]) {
				if (!this.supportedOperators[operator](fieldValue, value)) {
					return false;
				}
			} else {
				this.logger && this.logger.warn(`Unsupported operator: ${operator}`);
				return false;
			}
		}

		return true;
	}

	/**
	 * Get nested value from object using dot notation
	 * @param {Object} obj - Object to get value from
	 * @param {string} path - Dot notation path (e.g., 'merchant.id')
	 * @returns {*} - Value at the path
	 */
	getNestedValue(obj, path) {
		return path.split('.').reduce((current, key) => {
			if (current && typeof current === 'object') {
				// Handle MongoDB ObjectId format
				if (key === '$oid' && current.$oid) {
					return current.$oid;
				}
				// Handle MongoDB Date format
				if (key === '$date' && current.$date) {
					return current.$date;
				}
				return current[key];
			}
			return undefined;
		}, obj);
	}

	/**
	 * Parse and normalize query from request parameters
	 * @param {Object} queryParams - Query parameters from request
	 * @returns {Object} - Normalized query object
	 */
	parseQuery(queryParams) {
		const query = {};

		// Handle different query parameter formats
		for (const [key, value] of Object.entries(queryParams)) {
			try {
				// Try to parse as JSON if it's a string
				if (typeof value === 'string' && (value.startsWith('{') || value.startsWith('['))) {
					query[key] = JSON.parse(value);
				} else {
					query[key] = value;
				}
			} catch (error) {
				// If JSON parsing fails, use the value as is
				query[key] = value;
			}
		}

		return query;
	}

	/**
	 * Create common query shortcuts for easy use
	 * @param {Object} params - Parameters object
	 * @returns {Object} - Query object
	 */
	buildCommonQueries(params) {
		const query = {};

		// Date range queries
		if (params.dateFrom || params.dateTo) {
			const dateQuery = {};
			if (params.dateFrom && params.dateTo) {
				dateQuery.$between = {
					start: params.dateFrom,
					end: params.dateTo,
				};
			} else if (params.dateFrom) {
				dateQuery.$gte = params.dateFrom;
			} else if (params.dateTo) {
				dateQuery.$lte = params.dateTo;
			}
			query['createdAt.$date'] = dateQuery;
		}

		// Transaction ID list
		if (params.transIds) {
			const transIds = Array.isArray(params.transIds) ? params.transIds : params.transIds.split(',');
			query.trans_id = { $in: transIds };
		}

		// Merchant ID filter
		if (params.merchantId) {
			query['merchant.id.$oid'] = params.merchantId;
		}

		// Status filter
		if (params.status) {
			const statuses = Array.isArray(params.status) ? params.status : params.status.split(',');
			query.status = { $in: statuses };
		}

		// Amount range
		if (params.amountFrom || params.amountTo) {
			const amountQuery = {};
			if (params.amountFrom && params.amountTo) {
				amountQuery.$between = {
					start: parseFloat(params.amountFrom),
					end: parseFloat(params.amountTo),
				};
			} else if (params.amountFrom) {
				amountQuery.$gte = parseFloat(params.amountFrom);
			} else if (params.amountTo) {
				amountQuery.$lte = parseFloat(params.amountTo);
			}
			query.amount = amountQuery;
		}

		// Currency filter
		if (params.currency) {
			query.curr_code = params.currency;
		}

		// Email filter
		if (params.customerEmail) {
			query.customer_email = { $contains: params.customerEmail };
		}

		// Payment method filter
		if (params.paymentMethod) {
			query['payment_method_details.type'] = params.paymentMethod;
		}

		return query;
	}

	/**
	 * Get query statistics
	 * @param {Array} originalData - Original data array
	 * @param {Array} filteredData - Filtered data array
	 * @param {Object} query - Applied query
	 * @returns {Object} - Statistics object
	 */
	getQueryStats(originalData, filteredData, query) {
		return {
			originalRecords: originalData.length,
			filteredRecords: filteredData.length,
			filterEfficiency: ((filteredData.length / originalData.length) * 100).toFixed(2) + '%',
			appliedQuery: query,
			timestamp: new Date().toISOString(),
		};
	}

	/**
	 * Validate query syntax
	 * @param {Object} query - Query to validate
	 * @returns {Object} - Validation result
	 */
	validateQuery(query) {
		const result = {
			valid: true,
			errors: [],
			warnings: [],
		};

		try {
			this._validateQueryRecursive(query, result, '');
		} catch (error) {
			result.valid = false;
			result.errors.push(`Query validation failed: ${error.message}`);
		}

		return result;
	}

	/**
	 * Recursively validate query structure
	 * @private
	 */
	_validateQueryRecursive(obj, result, path) {
		if (typeof obj !== 'object' || obj === null) {
			return;
		}

		for (const [key, value] of Object.entries(obj)) {
			const currentPath = path ? `${path}.${key}` : key;

			// Check for unknown operators
			if (key.startsWith('$') && !this.supportedOperators[key] && !['$and', '$or'].includes(key)) {
				result.warnings.push(`Unknown operator: ${key} at ${currentPath}`);
			}

			// Validate $between operator format
			if (key === '$between' && typeof value === 'object') {
				if (!value.start || !value.end) {
					result.errors.push(`$between operator requires 'start' and 'end' properties at ${currentPath}`);
					result.valid = false;
				}
			}

			// Validate $regex operator format
			if (key === '$regex' && typeof value === 'object') {
				if (!value.pattern) {
					result.errors.push(`$regex operator requires 'pattern' property at ${currentPath}`);
					result.valid = false;
				}
			}

			// Recursively validate nested objects
			if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
				this._validateQueryRecursive(value, result, currentPath);
			}
		}
	}

	/**
	 * Helper method to convert IST date range to UTC for proper filtering
	 * Since dates are stored in UTC but we want to query by IST dates
	 * @param {string} istDateStr - Date string in YYYY-MM-DD format (assumed IST)
	 * @param {boolean} isStart - Whether this is start of day (true) or end of day (false)
	 * @returns {Date} - UTC Date object representing the IST boundary
	 */
	convertISTDateToUTC(istDateStr, isStart = true) {
		// Create a date in IST timezone
		const timeStr = isStart ? 'T00:00:00.000' : 'T23:59:59.999';
		const istDateTime = istDateStr + timeStr;
		
		// Convert IST to UTC by subtracting 5.5 hours
		const istDate = new Date(istDateTime);
		const utcDate = new Date(istDate.getTime() - (5.5 * 60 * 60 * 1000));
		
		return utcDate;
	}

	/**
	 * Convert UTC date to IST for display/logging purposes
	 * @param {Date} utcDate - UTC Date object
	 * @returns {Date} - Date object adjusted to IST
	 */
	convertUTCToIST(utcDate) {
		return new Date(utcDate.getTime() + (5.5 * 60 * 60 * 1000));
	}
}

module.exports = QueryEngine;
