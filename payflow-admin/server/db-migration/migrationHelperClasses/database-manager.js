const fs = require('fs').promises;
const path = require('path');

const mongoose = require('mongoose');

/**
 * Database connection and operations handler
 */
class DatabaseManager {
	constructor(config, logger) {
		this.config = config;
		this.logger = logger;
		this.connection = null;
		this.OrderModel = null;
	}

	/**
	 * Connect to the database
	 */
	async connect() {
		try {
			this.logger.info('Connecting to database...');
			this.connection = await mongoose.createConnection(this.config.NEW_DB.URI);
			const connectionState = this.connection.readyState;

			this.logger.success(`Database connection status: ${connectionState}`);

			// Create the order model
			this.createOrderModel();

			return true;
		} catch (error) {
			this.logger.error('Failed to connect to database', error);
			throw error;
		}
	}

	/**
	 * Create the order model with new schema
	 */
	createOrderModel() {
		const orderSchema = new mongoose.Schema(
			{
				trans_id: { type: String },
				curr_code: { type: String },
				amount: { type: Number },
				desc: { type: String },
				merchant_order_token: { type: String },
				customer_email: { type: String },
				customer_mobile: { type: String },
				customer_first_name: { type: String },
				customer_last_name: { type: String },
				ord_title: { type: String },
				ord_image: { type: String },
				success_url: { type: String },
				fail_url: { type: String },
				pg_cancel_url: { type: String },
				usage: { type: String },
				api_key: { type: String },
				payment_type: { type: String },
				status: { type: String, default: 'CREATED', required: false },
				message: { type: String },
				supplier_message: { type: String },
				merchant: {
					id: { type: mongoose.Schema.Types.ObjectId, ref: 'merchant', required: true },
					name: { type: String, required: true },
					mid: { type: String, required: false },
				},
				acquirer_id: { type: String },
				acquirer_name: { type: String },
				acquirer_info: { type: Object },
				acquirer_type: { type: String },
				payment_method_details: { type: Object },
				billing_details: { type: Object },
				coupon_code: { type: String },
				charge_amount: { type: Number },
				discount_details: { type: Object },
				fees_details: { type: Object },
				payment_service: [String],
				quick_payment_link: { type: String },
				bot_id: { type: mongoose.Schema.Types.ObjectId },
				bot_token: { type: String },
				customer_app_chat_id: { type: String },
				bot_send_status: { type: Boolean },
				additional_info: { type: Object },
				surcharge_details: { type: Object },
				save_method: { type: Object },
				parent_token: { type: String },
				recurring: { type: Boolean },
				recurring_date: { type: String },
				mask_email: { type: String },
				mask_mobile: { type: String },
				acq_fees_details: { type: Object },
				is_email_triggered: { type: Boolean, default: false },
				acquirer_transaction_id: { type: String },
				settlement_amount: { type: Number },
				net_amount: { type: Number },
				settlement_currency: { type: String },
				base_currency: { type: Number },
				platform_currency: { type: Number },
				ipaddress: { type: String },
				lat: { type: String },
				long: { type: String },
				country: { type: String },
				is_settled: { type: String, default: 'N' },
				is_pii: { type: String },
				temp_order_id: { type: String },
				whitelabel_name: { type: Object },
				velocity_score: { type: Number },
				method: { type: String },
				payment_method: { type: String, default: 'automatic' },
				refunded_amount: { type: Number, default: 0 },
				billing_address: { type: String },
				billing_city: { type: String },
				billing_state: { type: String },
				billing_zip: { type: String },
				createdAt: { type: Date },
				updatedAt: { type: Date },
			},
			{ timestamps: true }
		); // Disable auto timestamps to preserve original dates

		this.OrderModel = this.connection.model('orders', orderSchema);
		this.logger.info('Order model created successfully');
	}

	/**
	 * Check if an order already exists
	 */
	async orderExists(transId) {
		try {
			const existing = await this.OrderModel.findOne({ trans_id: transId });
			return !!existing;
		} catch (error) {
			this.logger.error(`Error checking if order exists: ${transId}`, error);
			return false;
		}
	}

	/**
	 * Insert a single order
	 */
	async insertOrder(orderData) {
		try {
			await this.OrderModel.collection.insertOne(orderData);
			return true;
		} catch (error) {
			this.logger.error(`Error inserting order: ${orderData.trans_id}`, error);
			throw error;
		}
	}

	/**
	 * Insert multiple orders in batch
	 */
	async insertOrders(ordersData) {
		try {
			if (ordersData.length === 0) return 0;
			const result = await this.OrderModel.collection.insertMany(ordersData, { ordered: false });
			return result.insertedCount;
		} catch (error) {
			this.logger.error('Error inserting batch of orders', error);

			// Calculate successfully inserted count
			const successfulCount = (error.result && error.result.nInserted) || error.insertedCount || 0;
			this.logger.info(`Successfully inserted ${successfulCount} out of ${ordersData.length} orders`);

			// Write failed records to file
			if (error.writeErrors && error.writeErrors.length > 0) {
				this.logger.info(`Processing ${error.writeErrors.length} write errors`);
				const failedRecords = error.writeErrors.map((err) => ordersData[err.index]);
				const timestamp = new Date().toISOString().replace(/:/g, '-').replace(/\..+/, '');
				const failedFilePath = path.join(
					__dirname,
					`../../../db_migration_data/orders/failed-orders-${timestamp}.json`
				);

				try {
					await fs.mkdir(path.dirname(failedFilePath), { recursive: true });

					let existingData = [];
					try {
						const fileContent = await fs.readFile(failedFilePath, 'utf8');
						existingData = JSON.parse(fileContent);
					} catch (readError) {
						this.logger.info('Creating new failed-orders.json file');
					}

					existingData.push(...failedRecords);
					await fs.writeFile(failedFilePath, JSON.stringify(existingData, null, 2));
					this.logger.info(`${failedRecords.length} failed records written to ${failedFilePath}`);
				} catch (fileError) {
					this.logger.error('Error writing failed records to file', fileError);
				}
			}

			// Return the count of successfully inserted documents instead of throwing
			return successfulCount;
		}
	}

	/**
	 * Update a single order by trans_id
	 */
	async updateOrder(transId, updateData) {
		try {
			const result = await this.OrderModel.updateOne(
				{ trans_id: transId },
				{ $set: updateData }
			);
			return result.modifiedCount > 0;
		} catch (error) {
			this.logger.error(`Error updating order: ${transId}`, error);
			throw error;
		}
	}

	/**
	 * Update multiple orders in batch
	 */
	async updateOrders(updates) {
		try {
			if (updates.length === 0) {
				this.logger.info('No orders to update');
				return 0;
			}

			this.logger.info(`Preparing to update ${updates.length} orders`);

			const bulkOps = updates.map((order) => {
				const { trans_id: transId } = order;
				return {
					updateOne: {
						filter: { trans_id: transId },
						update: { $set: order }
					}
				};
			});

			const result = await this.OrderModel.bulkWrite(bulkOps, { ordered: false });

			this.logger.success(`Bulk update completed: ${result.modifiedCount} orders updated, ${result.matchedCount} orders matched`);

			if (result.upsertedCount > 0) {
				this.logger.info(`${result.upsertedCount} orders upserted`);
			}

			return result.modifiedCount;
		} catch (error) {
			this.logger.error('Error updating batch of orders', error);

			const successfulCount = (error.result && error.result.nModified) || (error.result && error.result.modifiedCount) || 0;
			const matchedCount = (error.result && error.result.nMatched) || (error.result && error.result.matchedCount) || 0;

			this.logger.info(`Partial update completed: ${successfulCount} successfully updated out of ${updates.length} orders`);
			this.logger.info(`${matchedCount} orders matched the filter criteria`);

			// Write failed records to file
			if (error.writeErrors && error.writeErrors.length > 0) {
				this.logger.info(`Processing ${error.writeErrors.length} write errors during update`);

				const failedRecords = error.writeErrors.map((err) => ({
					order: updates[err.index],
					error: {
						code: err.code,
						message: err.errmsg || err.message
					}
				}));

				const timestamp = new Date().toISOString().replace(/:/g, '-').replace(/\..+/, '');
				const failedFilePath = path.resolve(
					__dirname,
					`../../../db_migration_data/orders/failed-updates-${timestamp}.json`
				);

				try {
					await fs.mkdir(path.dirname(failedFilePath), { recursive: true });

					let existingData = [];
					try {
						const fileContent = await fs.readFile(failedFilePath, 'utf8');
						existingData = JSON.parse(fileContent);
						this.logger.info('Appending to existing failed-updates file');
					} catch (readError) {
						this.logger.info('Creating new failed-updates.json file');
					}

					existingData.push(...failedRecords);
					await fs.writeFile(failedFilePath, JSON.stringify(existingData, null, 2));
					this.logger.success(`${failedRecords.length} failed update records written to ${failedFilePath}`);
				} catch (fileError) {
					this.logger.error('Error writing failed update records to file', fileError);
				}
			} else if (error.message) {
				this.logger.error(`Bulk update error details: ${error.message}`);
			}

			// Return the count of successfully updated documents instead of throwing
			return successfulCount;
		}
	}

	/**
	 * Get total count of orders in database
	 */
	async getTotalCount() {
		try {
			return await this.OrderModel.countDocuments({});
		} catch (error) {
			this.logger.error('Error getting total order count', error);
			throw error;
		}
	}

	/**
	 * Find an order by trans_id
	 */
	async findOrderByTransId(transId) {
		try {
			return await this.OrderModel.findOne({ trans_id: transId });
		} catch (error) {
			this.logger.error(`Error finding order: ${transId}`, error);
			throw error;
		}
	}

	/**
	 * Check which orders exist from a batch of trans_ids
	 * Returns an array of existing trans_ids
	 */
	async getExistingTransIds(transIds) {
		try {
			const existing = await this.OrderModel.find({ trans_id: { $in: transIds } }, { trans_id: 1, _id: 0 }).lean();

			return existing.map((order) => order.trans_id);
		} catch (error) {
			this.logger.error('Error checking existing trans_ids', error);
			throw error;
		}
	}

	async getExistingTransData(transIds) {
		try {
			const existing = await this.OrderModel.find({ trans_id: { $in: transIds } }, { _id: 0, __v: 0 }).lean();

			return existing;
		} catch (error) {
			this.logger.error('Error checking existing trans_ids', error);
			throw error;
		}
	}

	/**
	 * Check which orders exist from a batch based on trans_id and merchant.id combination
	 * Returns an array of objects with trans_id and merchant_id for existing orders
	 */
	async getExistingOrdersByTransIdAndMerchant(orderIdentifiers) {
		try {
			// Build the query to find orders with matching trans_id and merchant.id combinations
			const orConditions = orderIdentifiers.map(({ trans_id, merchant_id }) => ({
				trans_id: trans_id,
				'merchant.id': merchant_id,
			}));

			const existing = await this.OrderModel.find(
				{ $or: orConditions },
				{ trans_id: 1, 'merchant.id': 1, _id: 0 }
			).lean();

			// Return array of identifier objects for existing orders
			return existing.map((order) => ({
				trans_id: order.trans_id,
				merchant_id: order.merchant.id.toString(),
			}));
		} catch (error) {
			this.logger.error('Error checking existing orders by trans_id and merchant.id', error);
			throw error;
		}
	}

	/**
	 * Close database connection
	 */
	async disconnect() {
		try {
			if (this.connection) {
				await this.connection.close();
				this.logger.info('Database connection closed');
			}
		} catch (error) {
			this.logger.error('Error closing database connection', error);
		}
	}
}

module.exports = DatabaseManager;
