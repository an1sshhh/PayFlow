const mongoose = require('mongoose');

/**
 * Database connection and operations handler
 */
class DatabaseManagerRefund {
	constructor(config, logger) {
		this.config = config;
		this.logger = logger;
		this.connection = null;
		this.RefundModel = null;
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
			// Create the refund model
			this.createRefundModel();

			return true;
		} catch (error) {
			this.logger.error('Failed to connect to database', error);
			throw error;
		}
	}

	/**
	 * Create the order model with new schema
	 */
	createRefundModel() {
		const mongoose = require('mongoose');

		const refundSchema = new mongoose.Schema(
			{
				trans_id: { type: String, unique: true },
				reason: { type: String },
				amount: { type: Number, required: true },
				total_amount: { type: Number },
				remaining_amnt: { type: Number },
				status: { type: String },
				currency: { type: String },
			},
			{ timestamps: true }
		);

		this.RefundModel = this.connection.model('refunds', refundSchema);
		this.logger.info('Refund model created successfully');
	}

	/**
	 * Check if an order already exists
	 */
	async orderExists(transId) {
		try {
			const existing = await this.RefundModel.findOne({ trans_id: transId });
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
			await this.RefundModel.collection.insertOne(orderData);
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

			await this.RefundModel.collection.insertMany(ordersData);
			return ordersData.length;
		} catch (error) {
			this.logger.error('Error inserting batch of orders', error);
			throw error;
		}
	}



	async updateRefunds(updates) {
		try {
			if (updates.length === 0) {
				this.logger.info('No refunds to update');
				return 0;
			}

			this.logger.info(`Preparing to update ${updates.length} refunds`);

			const bulkOps = updates.map((refund) => {
				const { trans_id, status, _id, remaining_amnt } = refund;

				return {
					updateOne: {
						filter: { trans_id: trans_id, _id: _id },
						update: { $set: { status, remaining_amnt } }
					}
				};
			});

			const result = await this.RefundModel.bulkWrite(bulkOps, { ordered: false });

			this.logger.success(`Bulk update completed: ${result.modifiedCount} refunds updated, ${result.matchedCount} refunds matched`);

			if (result.upsertedCount > 0) {
				this.logger.info(`${result.upsertedCount} refunds upserted`);
			}

			return result.modifiedCount;
		} catch (error) {
			this.logger.error('Error updating batch of refunds', error);

			const successfulCount = (error.result && error.result.nModified) || (error.result && error.result.modifiedCount) || 0;
			const matchedCount = (error.result && error.result.nMatched) || (error.result && error.result.matchedCount) || 0;

			this.logger.info(`Partial update completed: ${successfulCount} successfully updated out of ${updates.length} refunds`);
			this.logger.info(`${matchedCount} refunds matched the filter criteria`);

			// Write failed records to file
			if (error.writeErrors && error.writeErrors.length > 0) {
				this.logger.info(`Processing ${error.writeErrors.length} write errors during update`);

				const failedRecords = error.writeErrors.map((err) => ({
					refund: updates[err.index],
					error: {
						code: err.code,
						message: err.errmsg || err.message
					}
				}));

				const timestamp = new Date().toISOString().replace(/:/g, '-').replace(/\..+/, '');
				const failedFilePath = path.join(
					__dirname,
					`../../../db_migration_data/refunds/failed-updates-${timestamp}.json`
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
	 * Check which orders exist from a batch of trans_ids
	 * Returns an array of existing trans_ids
	 */
	async getExistingTransIds(transIds) {
		try {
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

			const existing = await this.OrderModel.find({ trans_id: { $in: transIds } }, { trans_id: 1, _id: 0 }).lean();

			return existing.map((order) => order.trans_id);
		} catch (error) {
			this.logger.error('Error checking existing trans_ids', error);
			throw error;
		}
	}


	async getExistingRefundTransIds(transIds) {
		try {
			console.log('Checking existing trans_ids for:', transIds);
			const existing = await this.RefundModel.find({ trans_id: { $in: transIds } }, { trans_id: 1, status: 1 }).lean();
			console.log('Existing trans_ids found:', existing);
			return existing;
		} catch (error) {
			this.logger.error('Error checking existing trans_ids', error);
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

module.exports = DatabaseManagerRefund;
