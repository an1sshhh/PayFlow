const mongoose = require('mongoose');
const { dlopen } = require('process');

/**
 * Handles data transformation from old format to new format
 */
class DataTransformer {
	constructor(merchantMapping, acquirerMapping, logger) {
		this.merchantMapping = merchantMapping;
		this.acquirerMapping = acquirerMapping;
		this.logger = logger;
	}

	/**
	 * Transform a single order from old format to new format
	 */
	transformOrder(oldOrder) {
		try {
			// Deep clone the order data to avoid modifying original
			let transformed = JSON.parse(JSON.stringify(oldOrder));

			// First, convert MongoDB export formats ($oid, $date) throughout the object
			transformed = this.convertMongoExportFormats(transformed);

			// Transform merchant data
			this.transformMerchant(transformed);

			// Transform acquirer data
			this.transformAcquirer(transformed);

			// Convert timestamps (handles both string and Date formats)
			this.convertTimestamps(transformed);

			// Clean up MongoDB fields
			this.cleanupFields(transformed);

			return transformed;
		} catch (error) {
			this.logger.error(`Error transforming order ${oldOrder._id || oldOrder.trans_id}`, error);
			throw error;
		}
	}

	/**
	 * Recursively convert MongoDB export formats ($oid, $date) to proper types
	 */
	convertMongoExportFormats(obj) {
		if (obj === null || typeof obj !== 'object') {
			return obj;
		}

		// Handle arrays
		if (Array.isArray(obj)) {
			return obj.map((item) => this.convertMongoExportFormats(item));
		}

		// Handle MongoDB ObjectId format: { "$oid": "..." }
		if (obj.$oid && typeof obj.$oid === 'string') {
			return new mongoose.Types.ObjectId(obj.$oid);
		}

		// Handle MongoDB Date format: { "$date": "..." }
		if (obj.$date) {
			return new Date(obj.$date);
		}

		// Recursively process all object properties
		const result = {};
		for (const [key, value] of Object.entries(obj)) {
			result[key] = this.convertMongoExportFormats(value);
		}

		return result;
	}

	/**
	 * Transform merchant object to match new schema
	 */
	transformMerchant(order) {
		if (!order.merchant || typeof order.merchant !== 'object') {
			return;
		}

		// Get merchant ID (could be string or ObjectId)
		const merchantId = order.merchant.id;
		const merchantIdStr = typeof merchantId === 'string' ? merchantId : merchantId.toString();

		this.logger.info(`Processing merchant ID: ${merchantIdStr} (type: ${typeof merchantId})`);

		const mapping = this.merchantMapping[merchantIdStr];

		if (mapping) {
			// Use mapped merchant data
			order.merchant = {
				id: new mongoose.Types.ObjectId(mapping.id),
				name: mapping.name,
				mid: mapping.mid,
			};
			this.logger.info(`Mapped merchant ${merchantIdStr} to ${mapping.name}`);
		} else {
			// Use original data with default mid
			// Ensure merchantId is a valid string
			if (!merchantId) {
				throw new Error(`Invalid merchant ID: ${merchantId} (type: ${typeof merchantId})`);
			}

			order.merchant = {
				id: new mongoose.Types.ObjectId(merchantId),
				name: order.merchant.name || 'Unknown',
				mid: order.merchant.mid || 'DEFAULT',
			};
			this.logger.info(`No mapping found for merchant ${merchantIdStr}, using default`);
		}
	}

	/**
	 * Transform acquirer data to match new schema
	 */
	transformAcquirer(order) {
		if (!order.acquirer_id) {
			return; // No acquirer to transform
		}

		// Get acquirer ID (could be string or ObjectId, but should be string after MongoDB conversion)
		const acquirerId = order.acquirer_id;
		const acquirerIdStr = typeof acquirerId === 'string' ? acquirerId : acquirerId.toString();

		this.logger.info(`Processing acquirer ID: ${acquirerIdStr} (type: ${typeof acquirerId})`);

		const mapping = this.acquirerMapping[acquirerIdStr];

		if (mapping) {
			// Use mapped acquirer data
			order.acquirer_id = mapping.id;
			order.acquirer_name = mapping.name;

			// Add acquirer_type if provided in mapping and not already set
			if (mapping.type && !order.acquirer_type) {
				order.acquirer_type = mapping.type;
			}

			this.logger.info(`Mapped acquirer ${acquirerIdStr} to ${mapping.name}`);
		} else {
			// Keep original data but log that no mapping was found
			this.logger.info(`No mapping found for acquirer ${acquirerIdStr}, using original data`);
		}
	}

	/**
	 * Convert string timestamps to Date objects (if not already converted)
	 */
	convertTimestamps(order) {
		// Convert createdAt if it's a string
		if (order.createdAt && typeof order.createdAt === 'string') {
			order.createdAt = new Date(order.createdAt);
		}

		// Convert updatedAt if it's a string
		if (order.updatedAt && typeof order.updatedAt === 'string') {
			order.updatedAt = new Date(order.updatedAt);
		}

		// Ensure both timestamps are valid dates
		if (order.createdAt && !(order.createdAt instanceof Date)) {
			this.logger.warn(`Invalid createdAt timestamp in order ${order.trans_id}`);
		}
		if (order.updatedAt && !(order.updatedAt instanceof Date)) {
			this.logger.warn(`Invalid updatedAt timestamp in order ${order.trans_id}`);
		}
	}

	/**
	 * Remove MongoDB-specific fields and internal tracking
	 */
	cleanupFields(order) {
		delete order._id; // Remove MongoDB ID
		delete order.__v; // Remove version field
		delete order._sourceFile; // Remove our tracking field
	}

	/**
	 * Transform multiple orders
	 */
	transformOrders(orders) {
		return orders.map((order) => this.transformOrder(order));
	}

	/**
	 * Validate transformed order has required fields
	 */
	validateTransformedOrder(order) {
		const required = ['trans_id', 'merchant', 'amount', 'status'];
		const missing = required.filter((field) => !order[field]);

		if (missing.length > 0) {
			throw new Error(`Missing required fields: ${missing.join(', ')}`);
		}

		// Check merchant structure
		if (!order.merchant.id || !order.merchant.name || !order.merchant.mid) {
			throw new Error('Merchant object missing required fields (id, name, mid)');
		}

		return true;
	}
}

module.exports = DataTransformer;
