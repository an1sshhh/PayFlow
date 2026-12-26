const fs = require('fs');
const path = require('path');

/**
 * Main migration orchestrator - coordinates all components
 */
class MigrationManager {
	constructor(config, logger, dataReader, transformer, databaseManager, progressTracker) {
		this.config = config;
		this.logger = logger;
		this.dataReader = dataReader;
		this.transformer = transformer;
		this.db = databaseManager;
		this.progress = progressTracker;
		this.failedOrdersDir = './failed_orders';
		this.initializeFailedOrdersDirectory();
	}

	/**
	 * Initialize the failed orders directory
	 */
	initializeFailedOrdersDirectory() {
		if (!fs.existsSync(this.failedOrdersDir)) {
			fs.mkdirSync(this.failedOrdersDir, { recursive: true });
			this.logger.info(`Created failed orders directory: ${this.failedOrdersDir}`);
		}
	}

	/**
	 * Save failed orders to a JSON file
	 */
	async saveFailedOrders(batchNumber, failedOrders, errorType = 'insert') {
		try {
			const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
			const filename = `batch_${batchNumber}_${errorType}_failed_${timestamp}.json`;
			const filepath = path.join(this.failedOrdersDir, filename);

			const failedData = {
				batchNumber: batchNumber,
				errorType: errorType,
				timestamp: new Date().toISOString(),
				totalFailedOrders: failedOrders.length,
				failedOrders: failedOrders,
			};

			fs.writeFileSync(filepath, JSON.stringify(failedData, null, 2));
			this.logger.error(`💾 Saved ${failedOrders.length} failed orders to: ${filepath}`);

			return filepath;
		} catch (error) {
			this.logger.error('Failed to save failed orders to file', error);
		}
	}

	/**
	 * Run the complete migration process
	 */
	async runMigration() {
		try {
			this.logger.info('🚀 Starting PayFlow Database Migration');
			this.logger.info(`Dry Run Mode: ${this.config.DRY_RUN ? 'ON' : 'OFF'}`);

			// Step 1: Setup
			await this.setup();

			// Step 2: Process data
			await this.processOrders();

			// Step 3: Validation
			if (!this.config.DRY_RUN) {
				await this.validateMigration();
			}

			this.logger.success('Migration completed successfully! 🎉');
			this.showSummary();
		} catch (error) {
			this.logger.error('Migration failed', error);
			throw error;
		} finally {
			await this.cleanup();
		}
	}

	/**
	 * Setup phase - connect to database and load data files
	 */
	async setup() {
		this.logger.info('📋 Setup Phase');

		// Connect to database
		await this.db.connect();

		// Load data files
		const files = this.dataReader.loadDataFiles();
		if (files.length === 0) {
			throw new Error('No data files found. Please add JSON files to the data_files directory.');
		}

		// Initialize progress tracking
		const totalOrders = this.dataReader.getTotalOrderCount();
		this.progress.update({
			totalRecords: totalOrders,
			startTime: new Date().toISOString(),
		});
	}

	/**
	 * Process all orders from data files using optimized batch processing
	 */
	async processOrders() {
		this.logger.info('📊 Processing Orders');

		const allOrders = this.dataReader.getAllOrders();
		console.log(`Total orders to process: ${allOrders.length}`);

		let processedCount = 0;
		let migratedCount = 0;
		let errorCount = 0;
		let skippedCount = 0;

		// Process in batches for better performance
		for (let i = 0; i < allOrders.length; i += this.config.BATCH_SIZE) {
			const batch = allOrders.slice(i, i + this.config.BATCH_SIZE);
			const batchNumber = Math.floor(i / this.config.BATCH_SIZE) + 1;

			this.logger.info(`Processing batch ${batchNumber}: orders ${i + 1} to ${i + batch.length}`);

			try {
				// Step 1: Extract trans_ids from the batch
				const transIds = batch.map((order) => order.trans_id);

				console.log('Trans IDs in batch:', transIds);

				// Step 2: Check which orders already exist in database
				const existingTransIds = await this.db.getExistingTransIds(transIds);
				const existingSet = new Set(existingTransIds);

				this.logger.info(
					`Batch ${batchNumber}: ${existingTransIds.length} orders already exist, ${batch.length - existingTransIds.length} new orders to process`
				);

				// Step 3: Filter out existing orders
				const newOrders = batch.filter((order) => !existingSet.has(order.trans_id));
				const existingOrders = batch.filter((order) => existingSet.has(order.trans_id));

				// Update counters for existing orders
				skippedCount += existingOrders.length;
				processedCount += existingOrders.length;

				// Log existing orders (sample)
				if (existingOrders.length > 0) {
					const sampleExisting = existingOrders.slice(0, 3).map((o) => o.trans_id);
					this.logger.info(
						`Skipping existing orders (sample): ${sampleExisting.join(', ')}${existingOrders.length > 3 ? ` and ${existingOrders.length - 3} more` : ''}`
					);
				}

				// Step 4: Transform new orders
				const transformedOrders = [];
				const orderErrors = [];

				for (const order of newOrders) {
					try {
						processedCount++;

						// Transform the order
						const transformedOrder = this.transformer.transformOrder(order);

						// Validate transformation
						this.transformer.validateTransformedOrder(transformedOrder);

						transformedOrders.push(transformedOrder);
					} catch (error) {
						errorCount++;
						orderErrors.push({ order: order.trans_id, error: error.message });
						this.logger.error(`Failed to transform order ${order.trans_id}`, error);
					}
				}

				// Step 5: Bulk insert transformed orders
				if (transformedOrders.length > 0) {
					if (!this.config.DRY_RUN) {
						try {
							await this.db.insertOrders(transformedOrders);
							migratedCount += transformedOrders.length;
							this.logger.info(`✅ Batch ${batchNumber}: Successfully migrated ${transformedOrders.length} orders`);

							// Log sample of migrated orders
							const sampleMigrated = transformedOrders.slice(0, 3).map((o) => o.trans_id);
							this.logger.info(
								`Migrated orders (sample): ${sampleMigrated.join(', ')}${transformedOrders.length > 3 ? ` and ${transformedOrders.length - 3} more` : ''}`
							);
						} catch (error) {
							// Save the entire batch as failed before attempting individual inserts
							const batchFailedOrders = transformedOrders.map((order) => ({
								order: order,
								error: {
									message: error.message,
									stack: error.stack,
									code: error.code || 'UNKNOWN',
								},
								failureType: 'batch_insert',
								trans_id: order.trans_id,
							}));

							await this.saveFailedOrders(batchNumber, batchFailedOrders, 'batch_insert');
							// If batch insert fails, try individual inserts to identify problematic records
							this.logger.error(`Batch insert failed for batch ${batchNumber}, attempting individual inserts`, error);

							const individualFailedOrders = [];

							for (const transformedOrder of transformedOrders) {
								try {
									await this.db.insertOrder(transformedOrder);
									migratedCount++;
									this.logger.info(`✅ Individual insert: ${transformedOrder.trans_id}`);
								} catch (individualError) {
									errorCount++;
									this.logger.error(`Failed to insert order ${transformedOrder.trans_id}`, individualError);

									// Add to failed orders list with error details
									individualFailedOrders.push({
										order: transformedOrder,
										error: {
											message: individualError.message,
											stack: individualError.stack,
											code: individualError.code || 'UNKNOWN',
										},
										failureType: 'individual_insert',
										trans_id: transformedOrder.trans_id,
									});
								}
							}

							// Save individual failed orders if any
							if (individualFailedOrders.length > 0) {
								await this.saveFailedOrders(batchNumber, individualFailedOrders, 'individual_insert');
							}
						}
					} else {
						migratedCount += transformedOrders.length;
						this.logger.info(`🔍 DRY RUN: Batch ${batchNumber}: Would migrate ${transformedOrders.length} orders`);

						// Log sample in dry run
						const sampleMigrated = transformedOrders.slice(0, 3).map((o) => o.trans_id);
						this.logger.info(
							`Would migrate (sample): ${sampleMigrated.join(', ')}${transformedOrders.length > 3 ? ` and ${transformedOrders.length - 3} more` : ''}`
						);
					}
				}

				// Update progress
				this.progress.update({
					processedRecords: processedCount,
					migratedRecords: migratedCount,
					errorRecords: errorCount,
				});

				// Show progress every batch
				this.showProgress();

				// Save transformation errors if any
				if (orderErrors.length > 0) {
					this.logger.error(`Batch ${batchNumber}: ${orderErrors.length} transformation errors`);

					// Find original orders that failed transformation
					const transformationFailedOrders = orderErrors.map((errorInfo) => {
						const originalOrder = newOrders.find((order) => order.trans_id === errorInfo.order);
						return {
							order: originalOrder,
							error: {
								message: errorInfo.error,
								stack: 'Transformation error',
								code: 'TRANSFORMATION_FAILED',
							},
							failureType: 'transformation',
							trans_id: errorInfo.order,
						};
					});

					await this.saveFailedOrders(batchNumber, transformationFailedOrders, 'transformation');
				}
			} catch (batchError) {
				this.logger.error(`Failed to process batch ${batchNumber}`, batchError);
				errorCount += batch.length;
				processedCount += batch.length;

				this.progress.update({
					processedRecords: processedCount,
					errorRecords: errorCount,
				});
			}

			// Small delay to prevent database overload
			await this.sleep(100);
		}

		// Final progress update
		this.progress.update({
			endTime: new Date().toISOString(),
			processedRecords: processedCount,
			migratedRecords: migratedCount,
			errorRecords: errorCount,
		});

		this.logger.info(
			`📈 Processing Complete: ${processedCount} processed, ${migratedCount} migrated, ${skippedCount} skipped, ${errorCount} errors`
		);

		// Show failed orders summary
		this.showFailedOrdersSummary();
	}

	/**
	 * Show summary of failed orders files
	 */
	showFailedOrdersSummary() {
		try {
			if (!fs.existsSync(this.failedOrdersDir)) {
				return;
			}

			const failedFiles = fs.readdirSync(this.failedOrdersDir).filter((file) => file.endsWith('.json'));

			if (failedFiles.length > 0) {
				this.logger.error('\n📁 FAILED ORDERS SUMMARY:');
				this.logger.error(`Failed orders directory: ${this.failedOrdersDir}`);
				this.logger.error(`Total failed order files: ${failedFiles.length}`);

				let totalFailedOrders = 0;
				const failureTypes = {};

				failedFiles.forEach((file) => {
					try {
						const filePath = path.join(this.failedOrdersDir, file);
						const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
						totalFailedOrders += data.totalFailedOrders || 0;

						const errorType = data.errorType || 'unknown';
						failureTypes[errorType] = (failureTypes[errorType] || 0) + (data.totalFailedOrders || 0);

						this.logger.error(`  - ${file}: ${data.totalFailedOrders || 0} orders (${errorType})`);
					} catch (error) {
						this.logger.error(`  - ${file}: Could not read file`);
					}
				});

				this.logger.error(`\nTotal failed orders: ${totalFailedOrders}`);
				this.logger.error('Failure breakdown:');
				Object.entries(failureTypes).forEach(([type, count]) => {
					this.logger.error(`  - ${type}: ${count} orders`);
				});

				this.logger.error('\n💡 To retry failed orders, you can:');
				this.logger.error(`   1. Review the failed order files in: ${this.failedOrdersDir}`);
				this.logger.error('   2. Fix any data issues and move files to data_files directory');
				this.logger.error('   3. Re-run the migration');
			}
		} catch (error) {
			this.logger.error('Error generating failed orders summary', error);
		}
	}

	/**
	 * Validate the migration results
	 */
	async validateMigration() {
		this.logger.info('🔍 Validation Phase');

		const totalInFiles = this.dataReader.getTotalOrderCount();
		const totalInDB = await this.db.getTotalCount();

		this.logger.info(`Orders in files: ${totalInFiles}`);
		this.logger.info(`Orders in database: ${totalInDB}`);

		// Sample validation
		const allOrders = this.dataReader.getAllOrders();
		const sampleSize = Math.min(10, allOrders.length);
		const sampleOrders = allOrders.slice(0, sampleSize);

		let validationErrors = 0;

		for (const order of sampleOrders) {
			const dbOrder = await this.db.findOrderByTransId(order.trans_id);
			console.log('dbOrder', dbOrder);
			if (!dbOrder) {
				this.logger.error(`Validation failed: Order ${order.trans_id} not found in database`);
				validationErrors++;
				continue;
			}

			// Transform the original order to get proper dates for comparison
			const transformedOriginal = this.transformer.transformOrder(order);

			// Check key fields
			if (dbOrder.amount !== transformedOriginal.amount) {
				this.logger.error(`Validation failed: Amount mismatch for ${order.trans_id}`);
				validationErrors++;
			}

			// Compare timestamps properly
			const dbCreatedAt = new Date(dbOrder.createdAt).getTime();
			const originalCreatedAt = new Date(transformedOriginal.createdAt).getTime();

			console.log('Timestamp comparison:', {
				trans_id: order.trans_id,
				dbCreatedAt: new Date(dbOrder.createdAt),
				originalCreatedAt: new Date(transformedOriginal.createdAt),
				dbTimestamp: dbCreatedAt,
				originalTimestamp: originalCreatedAt,
				match: dbCreatedAt === originalCreatedAt,
			});

			if (dbCreatedAt !== originalCreatedAt) {
				this.logger.error(
					`Validation failed: CreatedAt mismatch for ${order.trans_id}. DB: ${new Date(dbOrder.createdAt)}, Original: ${new Date(transformedOriginal.createdAt)}`
				);
				validationErrors++;
			}
		}

		if (validationErrors === 0) {
			this.logger.success('✅ Validation passed!');
		} else {
			this.logger.error(`❌ Validation failed with ${validationErrors} errors`);
		}
	}

	/**
	 * Show current progress
	 */
	showProgress() {
		const progress = this.progress.getProgress();
		const percentage = this.progress.getPercentage();
		this.logger.info(
			`Progress: ${progress.processedRecords}/${progress.totalRecords} (${percentage}%) - Migrated: ${progress.migratedRecords}, Errors: ${progress.errorRecords}`
		);
	}

	/**
	 * Show final summary
	 */
	showSummary() {
		const progress = this.progress.getProgress();

		console.log('\n' + '='.repeat(50));
		console.log('📊 MIGRATION SUMMARY');
		console.log('='.repeat(50));
		console.log(`Total Records: ${progress.totalRecords}`);
		console.log(`Processed: ${progress.processedRecords}`);
		console.log(`Migrated: ${progress.migratedRecords}`);
		console.log(`Errors: ${progress.errorRecords}`);
		console.log(`Success Rate: ${((progress.migratedRecords / progress.processedRecords) * 100).toFixed(2)}%`);
		console.log(`Start Time: ${progress.startTime}`);
		console.log(`End Time: ${progress.endTime}`);
		console.log('='.repeat(50));
	}

	/**
	 * Cleanup resources
	 */
	async cleanup() {
		this.logger.info('🧹 Cleanup Phase');
		await this.db.disconnect();
		this.logger.close();
	}

	/**
	 * Helper function for delays
	 */
	sleep(ms) {
		return new Promise((resolve) => setTimeout(resolve, ms));
	}
}

module.exports = MigrationManager;
