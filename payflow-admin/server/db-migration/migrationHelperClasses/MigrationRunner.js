const fs = require('fs').promises; // Use promises for async file operations
const path = require('path');

const mongoose = require('mongoose');

// Import migration helper classes
const DataReader = require('./data-reader.js');
const DataTransformer = require('./data-transformer.js');
const DatabaseManagerRefund = require('./database-manager-refund.js');
const DatabaseManager = require('./database-manager.js');
const Logger = require('./logger.js');
const MigrationManager = require('./migration-manager.js');
const ProgressTracker = require('./progress-tracker.js');
const QueryEngine = require('./query-engine.js');
const config = require('../../config.js');

const STATUS_PRIORITY = {
	CREATED: 1,
	INVALID: 1,
	INVALID_AMT: 1,
	'Acquirer service': 1,

	INPROGRESS: 2,
	PROCESSING: 2,
	PENDING: 2,

	AUTHORIZED: 3,
	DUPLICATE: 3,

	FAIL: 4,
	TIMEOUT: 4,
	DECLINED: 4,
	REJECT: 4,
	CANCEL: 4,

	CAPTURED: 5,
	SUCCESS: 5,
	APPROVED: 5,
	SETTLED: 5,

	REFUND_PENDING: 6,
	PARTIAL_REFUNDED: 6,
	REFUNDED: 6,
	REFUND_FAILED: 6,

	DROPED: 7,
};

const STATUS_PRIORITY_REFUND = {
	REFUND_PENDING: 1,
	REFUND_FAILED: 2,
	PARTIAL_REFUNDED: 3,
	REFUNDED: 3,
};



class MigrationRunner {
	constructor(migrationConfig) {
		this.config = {
			filename: migrationConfig.filename,
			filePath: migrationConfig.filePath,
			merchantMapping: migrationConfig.merchantMapping || {},
			acquirerMapping: migrationConfig.acquirerMapping || {},
			batchSize: migrationConfig.batchSize || 1000,
			dryRun: migrationConfig.dryRun || false,
			dataFilesDirectory: migrationConfig.dataFilesDirectory,
			maxConcurrentBatches: migrationConfig.maxConcurrentBatches || 3, // NEW: Parallel processing
			query: migrationConfig.query || {}, // NEW: Query filters
		};

		this.dbConfig = {
			NEW_DB: {
				URI: config.mongoDB,
			},
			DATA_FILES_DIRECTORY: this.config.dataFilesDirectory,
			BATCH_SIZE: this.config.batchSize,
			DRY_RUN: this.config.dryRun,
		};

		const fs = require('fs');
		const logDir = path.join(__dirname, '../../../db_migration_data/logs');
		if (!fs.existsSync(logDir)) {
			fs.mkdirSync(logDir, { recursive: true });
		}
		const logFile = path.join(logDir, `migration${new Date().toISOString().split('T')[0]}.log`);
		const errorLogFile = path.join(logDir, `migration_errors${new Date().toISOString().split('T')[0]}.log`);

		this.logger = new Logger(logFile, errorLogFile);
		this.progressTracker = new ProgressTracker();
		this.queryEngine = new QueryEngine(this.logger); // NEW: Query engine for filtering
		this.logs = [];
		this.progress = {
			total: 0,
			processed: 0,
			errors: 0,
			status: 'initialized',
		};

		this.setupLogCapture();
	}

	/**
	 * Apply query filters to the loaded data
	 * @param {Array} data - Raw data from JSON file
	 * @returns {Array} - Filtered data
	 */
	applyQueryFilters(data) {
		try {
			// If no query is provided, return all data
			if (!this.config.query || Object.keys(this.config.query).length === 0) {
				this.logger.log('🔄 No query filters provided, processing all records');
				return data;
			}

			// Validate query syntax
			const queryValidation = this.queryEngine.validateQuery(this.config.query);
			if (!queryValidation.valid) {
				this.logger.error('❌ Query validation failed:', queryValidation.errors.join(', '));
				throw new Error('Invalid query syntax: ' + queryValidation.errors.join(', '));
			}

			// Display warnings if any
			if (queryValidation.warnings.length > 0) {
				this.logger.warn('⚠️ Query warnings:', queryValidation.warnings.join(', '));
			}

			// Apply filters
			this.logger.log('🔍 Applying query filters...');
			this.logger.log('Query:', JSON.stringify(this.config.query, null, 2));

			const filteredData = this.queryEngine.applyFilters(data, this.config.query);

			// Log query statistics
			const stats = this.queryEngine.getQueryStats(data, filteredData, this.config.query);
			this.logger.log('📊 Query Statistics:');
			this.logger.log(`   Original records: ${stats.originalRecords}`);
			this.logger.log(`   Filtered records: ${stats.filteredRecords}`);
			this.logger.log(`   Filter efficiency: ${stats.filterEfficiency}`);

			return filteredData;
		} catch (error) {
			this.logger.error('❌ Query filtering failed:', error.message);
			throw error;
		}
	}

	setupLogCapture() {
		const logTypes = ['info', 'error', 'warn', 'success'];
		const originalMethods = {};

		logTypes.forEach((type) => {
			const methodName = type === 'info' ? 'info' : type;
			originalMethods[type] = this.logger[methodName].bind(this.logger);

			this.logger[methodName] = (message, error = null) => {
				this.logs.push({
					type: type === 'info' ? 'info' : type === 'warn' ? 'warning' : type,
					timestamp: Date.now(), // Use timestamp instead of ISO string for faster processing
					message: message,
				});
				originalMethods[type](message, error);
			};
		});


		this.logger.log = this.logger.info;

	}

	async runSpecificFileMigration(migrationManager, dataReader, dataTransformer, databaseManager) {
		try {
			this.logger.log(`🔍 Processing file: ${this.config.filename}`);

			await databaseManager.connect();

			const rawFileData = dataReader.readJsonFile(this.config.filePath);

			if (!rawFileData || !rawFileData.length) {
				throw new Error(`No data found in file: ${this.config.filename}`);
			}

			this.logger.log(`📂 Loaded ${rawFileData.length} records from file`);

			// Apply query filters if provided
			const fileData = this.applyQueryFilters(rawFileData);

			if (!fileData || !fileData.length) {
				throw new Error('No records match the query criteria');
			}

			this.progress.total = fileData.length;
			this.logger.log(`📊 Found ${fileData.length} records to process after filtering`);

			const stats = {
				processed: 0,
				errors: 0,
				duplicatesSkipped: 0,
				invalideStatusSkipped: 0,
				errorDetails: [],
			};

			let batchData = this.createBatches(fileData, this.config.batchSize);
			console.log('Created batches:', batchData);
			await this.processBatchesInParallel(batchData, dataTransformer, databaseManager, stats);

			await databaseManager.disconnect();

			return {
				filename: this.config.filename,
				totalRecords: fileData.length,
				...stats,
				successRate: ((stats.processed / fileData.length) * 100).toFixed(2) + '%',
				dryRun: this.config.dryRun,
				errorDetails: stats.errorDetails.slice(0, 10),
				batchSize: this.config.batchSize,
			};
		} catch (error) {
			this.logger.error(`❌ File migration failed: ${error.message}`);
			throw error;
		}
	}


	createBatches(data, batchSize) {
		const batches = [];
		for (let i = 0; i < data.length; i += batchSize) {
			batches.push({
				data: data.slice(i, i + batchSize),
				batchNum: Math.floor(i / batchSize) + 1,
				index: i,
			});
		}
		return batches;
	}


	async processBatchesInParallel(batches, dataTransformer, databaseManager, stats) {
		const maxConcurrent = this.config.maxConcurrentBatches;
		for (let i = 0; i < batches.length; i += maxConcurrent) {
			const batchGroup = batches.slice(i, i + maxConcurrent);
			const promises = batchGroup.map(async (batch) =>
				await this.processSingleBatch(batch, dataTransformer, databaseManager, stats)
			);
			await Promise.allSettled(promises);
		}
	}

	async processSingleBatch(batch, dataTransformer, databaseManager, stats) {
		const { data, batchNum, index } = batch;
		const recordRange = `${index + 1}-${Math.min(index + this.config.batchSize, this.progress.total)}`;

		this.logger.log(`🔄 BATCH ${batchNum} START - Records ${recordRange}`);

		try {
			// Step 1: Validate batch data
			this.logger.log(`📌 Step 1/6: Validating batch data...`);
			if (!data || !Array.isArray(data) || data.length === 0) {
				this.logger.warn(`⚠️ Batch ${batchNum} is empty or invalid, skipping`);
				return;
			}
			this.logger.log(`✓ Batch validation passed: ${data.length} records found`);

			// Step 2: Extract transaction IDs
			this.logger.log(`📌 Step 2/6: Extracting transaction IDs...`);
			const transIds = data.map((order) => order.trans_id).filter(Boolean);

			if (transIds.length === 0) {
				this.logger.error(`❌ Batch ${batchNum}: No valid trans_ids found in ${data.length} records`);
				stats.errors += data.length;
				stats.errorDetails.push({
					batchNumber: batchNum,
					recordRange: recordRange,
					count: data.length,
					error: 'No valid trans_ids in batch',
					step: 'validation',
				});
				return;
			}
			this.logger.log(`✓ Extracted ${transIds.length} valid transaction IDs`);

			// Step 3: Fetch existing data from database
			this.logger.log(`📌 Step 3/6: Fetching existing data from database...`);
			let existingTransIds = [];
			let dbTransactionData = [];

			try {
				const startTime = Date.now();
				[existingTransIds, dbTransactionData] = await Promise.all([
					databaseManager.getExistingTransIds(transIds).catch(err => {
						this.logger.error(`❌ Failed to fetch existing trans_ids: ${err.message}`);
						throw new Error(`Database query failed: ${err.message}`);
					}),
					databaseManager.getExistingTransData(transIds).catch(err => {
						this.logger.error(`❌ Failed to fetch transaction data: ${err.message}`);
						throw new Error(`Database query failed: ${err.message}`);
					})
				]);
				const fetchTime = Date.now() - startTime;
				this.logger.log(`✓ Database fetch completed in ${fetchTime}ms`);
				this.logger.log(`  - Found ${existingTransIds.length} existing transaction IDs`);
				this.logger.log(`  - Retrieved ${dbTransactionData.length} full transaction records`);
			} catch (dbError) {
				this.logger.error(`❌ Batch ${batchNum}: Database fetch failed: ${dbError.message}`);
				stats.errors += data.length;
				stats.errorDetails.push({
					batchNumber: batchNum,
					recordRange: recordRange,
					count: data.length,
					error: dbError.message,
					step: 'database_fetch',
				});
				return;
			}

			// Step 4: Create lookup maps and categorize records
			this.logger.log(`📌 Step 4/6: Analyzing and categorizing records...`);
			const existingSet = new Set(existingTransIds);
			const dbTransactionMap = new Map(
				dbTransactionData.map(dbTrans => [dbTrans.trans_id, dbTrans])
			);

			const batchInvalidStatusRecords = [];
			const batchAlreadyInDbRecords = [];
			const mismatchedStatusTransactions = [];
			const nonExistingTransactions = [];
			let processedCount = 0;
			let skippedCount = 0;

			for (const record of data) {
				try {
					// console.log('Processing record:', record);
					const transId = record.trans_id;

					if (!transId) {
						this.logger.warn(`⚠️ Record missing trans_id, skipping`);
						skippedCount++;
						continue;
					}

					if (!existingSet.has(transId)) {
						nonExistingTransactions.push(record);
						continue;
					}

					const dbTransaction = dbTransactionMap.get(transId);
					if (!dbTransaction) {
						this.logger.warn(`⚠️ Transaction ${transId} exists in ID list but not in data, skipping`);
						skippedCount++;
						continue;
					}

					const recordMerchantId = (record.merchant && record.merchant.id && record.merchant.id.$oid) || (record.merchant && record.merchant.id && record.merchant.id.toString());
					const dbMerchantId = (dbTransaction.merchant && dbTransaction.merchant.id && dbTransaction.merchant.id.toString());
					// console.log('dbTransaction:', dbTransaction);
					// console.log('recordMerchantId:', recordMerchantId, 'dbMerchantId:', dbMerchantId);
					// console.log('dbTransaction.status:', dbTransaction.status, 'record.status:', record.status);
					// console.log('transId being processed:', transId, 'dbTransaction.trans_id', dbTransaction.trans_id);
					// Check if already in DB with same data
					if (
						(transId === dbTransaction.trans_id &&
							recordMerchantId === dbMerchantId &&
							dbTransaction.status == record.status) || (transId === dbTransaction.trans_id && recordMerchantId !== dbMerchantId)
					) {
						batchAlreadyInDbRecords.push({
							trans_id: transId,
							merchant_id: recordMerchantId,
							db_status: dbTransaction.status,
							file_status: record.status,
							...record
						});
						continue;
					}

					// Check for status mismatches
					if (dbMerchantId === recordMerchantId && dbTransaction.status !== record.status) {
						if (this.isValidStatusUpdate(dbTransaction.status, record.status)) {
							mismatchedStatusTransactions.push(record);
						} else {
							batchInvalidStatusRecords.push({
								trans_id: transId,
								db_status: dbTransaction.status,
								file_status: record.status,
								merchant_id: recordMerchantId,
								reason: 'Invalid status downgrade',
								...record
							});
						}
					}

					processedCount++;
				} catch (recordError) {
					this.logger.error(`❌ Error processing record ${record.trans_id}: ${recordError.message}`);
					stats.errors++;
					stats.errorDetails.push({
						batchNumber: batchNum,
						trans_id: record.trans_id,
						error: recordError.message,
						step: 'record_processing',
					});
				}
			}

			this.logger.log(`✓ Record categorization completed:`);
			this.logger.log(`  - Processed: ${processedCount}`);
			this.logger.log(`  - Skipped: ${skippedCount}`);
			this.logger.log(`  - New transactions: ${nonExistingTransactions.length}`);
			this.logger.log(`  - Status updates: ${mismatchedStatusTransactions.length}`);
			this.logger.log(`  - Already in DB: ${batchAlreadyInDbRecords.length}`);
			this.logger.log(`  - Invalid status: ${batchInvalidStatusRecords.length}`);

			// Write tracking files
			if (batchInvalidStatusRecords.length > 0) {
				this.logger.log(`📝 Writing ${batchInvalidStatusRecords.length} invalid status records to file...`);
				stats.invalideStatusSkipped += batchInvalidStatusRecords.length;
				await this.writeInvalidStatusBatchRecords(batchInvalidStatusRecords, batchNum).catch(err => {
					this.logger.error(`❌ Failed to write invalid status records: ${err.message}`);
				});
			}

			if (batchAlreadyInDbRecords.length > 0) {
				this.logger.log(`📝 Writing ${batchAlreadyInDbRecords.length} already-in-DB records to file...`);
				stats.duplicatesSkipped += batchAlreadyInDbRecords.length;
				await this.writeAlreadyInDbBatchRecords(batchAlreadyInDbRecords, batchNum).catch(err => {
					this.logger.error(`❌ Failed to write already-in-DB records: ${err.message}`);
				});
			}

			this.logger.log(`📊 Batch ${batchNum} Summary:`);
			this.logger.log(`  - Duplicates skipped: ${stats.duplicatesSkipped}`);
			this.logger.log(`  - Invalid status records: ${batchInvalidStatusRecords.length}`);

			// Step 5: Transform and insert new records
			if (nonExistingTransactions.length > 0) {
				this.logger.log(`📌 Step 5/6: Processing new transactions (${nonExistingTransactions.length} records)...`);

				try {
					this.logger.log(`  🔄 Transforming data...`);
					const transformedData = await dataTransformer.transformOrders(nonExistingTransactions);
					this.logger.log(`  ✓ Transformation completed: ${transformedData.length} records ready`);

					if (transformedData.length > 0 && !this.config.dryRun) {
						this.logger.log(`  💾 Inserting ${transformedData.length} new records into database...`);
						await databaseManager.insertOrders(transformedData);
						stats.processed += transformedData.length;
						this.progress.processed = stats.processed;
						this.logger.log(`  ✓ Successfully inserted ${transformedData.length} records`);
					} else if (this.config.dryRun) {
						stats.processed += transformedData.length;
						this.progress.processed = stats.processed;
						this.logger.log(`  [DRY RUN] Would insert ${transformedData.length} records`);
					}
				} catch (transformError) {
					this.logger.error(`❌ Transformation/insertion failed: ${transformError.message}`);
					stats.errors += nonExistingTransactions.length;
					stats.errorDetails.push({
						batchNumber: batchNum,
						count: nonExistingTransactions.length,
						error: transformError.message,
						step: 'transformation',
					});
				}
			} else {
				this.logger.log(`📌 Step 5/6: No new transactions to insert`);
			}

			// Step 6: Update records with status changes
			if (mismatchedStatusTransactions.length > 0) {
				this.logger.log(`📌 Step 6/6: Updating transactions with status changes (${mismatchedStatusTransactions.length} records)...`);

				try {
					if (!this.config.dryRun) {
						this.logger.log(`  🔄 Transforming data...`);
						const transformedData = await dataTransformer.transformOrders(mismatchedStatusTransactions);
						this.logger.log(`  🔄 Applying status updates...`);
						await databaseManager.updateOrders(transformedData);
						stats.processed += transformedData.length;
						this.progress.processed = stats.processed;
						this.logger.log(`  ✓ Successfully updated ${transformedData.length} records`);
					} else {
						stats.processed += mismatchedStatusTransactions.length;
						this.progress.processed = stats.processed;
						this.logger.log(`  [DRY RUN] Would update ${mismatchedStatusTransactions.length} records`);
					}
				} catch (updateError) {
					this.logger.error(`❌ Status update failed: ${updateError.message}`);
					stats.errors += mismatchedStatusTransactions.length;
					stats.errorDetails.push({
						batchNumber: batchNum,
						count: mismatchedStatusTransactions.length,
						error: updateError.message,
						step: 'status_update',
					});
				}
			} else {
				this.logger.log(`📌 Step 6/6: No status updates needed`);
			}

			this.logger.log(` ✅ BATCH ${batchNum} COMPLETED SUCCESSFULLY`);
			this.logger.log(` Total processed: ${stats.processed} | Errors: ${stats.errors}`);

		} catch (batchError) {
			this.logger.error(` ❌ BATCH ${batchNum} FAILED WITH CRITICAL ERROR`);
			this.logger.error(` Error: ${batchError.message}`);
			this.logger.error(`Stack trace: ${batchError.stack}`);

			stats.errors += data.length;
			this.progress.errors = stats.errors;
			stats.errorDetails.push({
				batchNumber: batchNum,
				recordRange: recordRange,
				count: data.length,
				error: batchError.message,
				stack: batchError.stack,
				step: 'batch_processing',
			});
		}
	}

	// Helper method to write invalid status records for a specific batch
	async writeInvalidStatusBatchRecords(invalidRecords, batchNum) {
		const invalidDir = path.join(this.config.dataFilesDirectory, '');
		await fs.mkdir(invalidDir, { recursive: true });

		const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
		const invalidFileName = `invalid_status_records_batch_${batchNum}_${timestamp}.json`;
		const invalidFilePath = path.join(invalidDir, invalidFileName);

		await fs.writeFile(invalidFilePath, JSON.stringify(invalidRecords, null, 2));
		this.logger.log(`📝 Written ${invalidRecords.length} invalid status records to: ${invalidFilePath}`);
	}

	// Helper method to write already-in-DB records for a specific batch
	async writeAlreadyInDbBatchRecords(alreadyInDbRecords, batchNum) {
		const alreadyInDbDir = path.join(this.config.dataFilesDirectory, '');
		await fs.mkdir(alreadyInDbDir, { recursive: true });

		const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
		const alreadyInDbFileName = `already_in_db_records_batch_${batchNum}_${timestamp}.json`;
		const alreadyInDbFilePath = path.join(alreadyInDbDir, alreadyInDbFileName);
		console.log('batchNum1111111111111111111111111111111111111111111:', batchNum);
		await fs.writeFile(alreadyInDbFilePath, JSON.stringify(alreadyInDbRecords, null, 2));
		this.logger.log(`📝 Written ${alreadyInDbRecords.length} already-in-DB records to: ${alreadyInDbFilePath}`);
	}



	isValidStatusUpdate(current, incoming) {
		console.log(`Comparing statuses - Current: ${current}, Incoming: ${incoming}`);
		console.log('Current Rank:', STATUS_PRIORITY[current], 'Incoming Rank:', STATUS_PRIORITY[incoming]);
		const currRank = STATUS_PRIORITY[current] || 0;
		const nextRank = STATUS_PRIORITY[incoming] || 0;
		return nextRank >= currRank;
	}


	async runMigration(table) {
		try {
			console.log('MigrationRunner runMigration called with table:', table);
			this.progress.status = 'starting';
			this.logger.log(`🚀 Starting migration for file: ${this.config.filename}`);

			const dataReader = new DataReader(this.config.dataFilesDirectory, this.logger);
			console.log('DataReader initialized with directory:', dataReader);

			if (table === 'orders') {
				const dataTransformer = new DataTransformer(
					this.config.merchantMapping,
					this.config.acquirerMapping,
					this.logger
				);

				const databaseManager = new DatabaseManager(this.dbConfig, this.logger);

				const migrationManager = new MigrationManager(
					this.dbConfig,
					this.logger,
					dataReader,
					dataTransformer,
					databaseManager,
					this.progressTracker
				);

				this.progress.status = 'running';

				const result = await this.runSpecificFileMigration(
					migrationManager,
					dataReader,
					dataTransformer,
					databaseManager
				);

				this.progress.status = 'completed';
				this.progress.processed = result.processed || 0;
				this.progress.errors = result.errors || 0;

				this.logger.log('✅ Migration completed successfully');


				return {
					success: true,
					filename: this.config.filename,
					config: this.config,
					stats: result,
					progress: this.progress,
					// logs: this.logs,
					completedAt: new Date().toISOString(),
				};
			} else if (table === 'refunds') {
				console.log('Running refunds migration logic');
				const RefundDatabaseManagerRefund = new DatabaseManagerRefund(this.dbConfig, this.logger);
				const result = await this.runSpecificRefundFileMigration(dataReader, RefundDatabaseManagerRefund);

				this.progress.status = 'completed';
				this.progress.processed = result.processed || 0;
				this.progress.errors = result.errors || 0;

				return {
					success: true,
					filename: this.config.filename,
					config: this.config,
					stats: result,
					progress: this.progress,
					// logs: this.logs,
					completedAt: new Date().toISOString(),
				};
			}
		} catch (error) {
			this.progress.status = 'failed';
			this.logger.error(`❌ Migration failed: ${error.message}`);

			return {
				success: false,
				filename: this.config.filename,
				config: this.config,
				error: {
					message: error.message,
					stack: error.stack,
				},
				progress: this.progress,
				logs: this.logs,
				failedAt: new Date().toISOString(),
			};
		}
	}

	async runSpecificRefundFileMigration(dataReader, DatabaseManagerRefund) {
		try {
			this.logger.log(`🔍 Processing refund file: ${this.config.filename}`);

			await DatabaseManagerRefund.connect();

			let fileData = dataReader.readJsonFile(this.config.filePath);

			if (!fileData || !fileData.length) {
				throw new Error(`No data found in file: ${this.config.filename}`);
			}

			this.progress.total = fileData.length;
			this.logger.log(`📊 Found ${fileData.length} refund records to process`);

			const stats = {
				processed: 0,
				errors: 0,
				duplicatesSkipped: 0,
				invalideStatusSkipped: 0,
				errorDetails: [],
			};

			// Bulk check all trans_ids at once
			const transIds = fileData.map((order) => order.trans_id).filter(Boolean);
			const existingTransIds = await DatabaseManagerRefund.getExistingTransIds(transIds);
			const existingSet = new Set(existingTransIds);

			// Separate data in one pass
			const { existingTransactions, nonExistingTransactions } = fileData.reduce(
				(acc, record) => {
					if (record.trans_id && existingSet.has(record.trans_id)) {
						acc.existingTransactions.push(record);
					} else {
						acc.nonExistingTransactions.push({
							...record,
							failed_reason: record.trans_id ? 'trans_id not existed in transaction table' : 'trans_id is missing',
						});
					}
					return acc;
				},
				{ existingTransactions: [], nonExistingTransactions: [] }
			);

			console.log(`Found ${existingTransactions.length} existing transactions to process`);
			console.log(`Found ${nonExistingTransactions.length} non-existing transactions`);

			// Process existing transactions in parallel batches
			const batches = this.createBatches(existingTransactions, this.config.batchSize);
			const modifiedRefund = this.transformRefund(batches);
			console.log('Transformed refund orders:', modifiedRefund);
			await this.processRefundBatchesInParallel(modifiedRefund, DatabaseManagerRefund, stats);

			// Write failed records asynchronously
			if (nonExistingTransactions.length > 0) {
				await this.writeFailedRecords(nonExistingTransactions, stats);
			}

			await DatabaseManagerRefund.disconnect();

			return {
				filename: this.config.filename,
				totalRecords: fileData.length,
				processed: stats.processed,
				errors: stats.errors,
				duplicatesSkipped: stats.duplicatesSkipped,
				skippedNotFound: nonExistingTransactions.length,
				invalidStatusSkipped: stats.invalideStatusSkipped,
				successRate:
					existingTransactions.length > 0
						? ((stats.processed / existingTransactions.length) * 100).toFixed(2) + '%'
						: '0%',
				dryRun: this.config.dryRun,
				errorDetails: stats.errorDetails.slice(0, 10),
				batchSize: this.config.batchSize,
			};
		} catch (error) {
			console.log('Error in runSpecificRefundFileMigration:', error);
			this.logger.error(`❌ Refund file migration failed: ${error.message}`);
			throw error;
		}
	}

	transformRefund(oldOrder) {
		try {
			// Deep clone the order data to avoid modifying original
			let transformed = JSON.parse(JSON.stringify(oldOrder));

			// First, convert MongoDB export formats ($oid, $date) throughout the object
			transformed = this.convertMongoExportFormats(transformed);

			// // Transform merchant data
			// this.transformMerchant(transformed);

			// // Transform acquirer data
			// this.transformAcquirer(transformed);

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
		console.log('Cleaning up fields for order:', order);
		delete order._id; // Remove MongoDB ObjectId field
		delete order.__v; // Remove version field
		delete order._sourceFile; // Remove our tracking field
	}

	// NEW: Process refund batches in parallel
	async processRefundBatchesInParallel(batches, DatabaseManagerRefund, stats) {
		const maxConcurrent = this.config.maxConcurrentBatches;

		for (let i = 0; i < batches.length; i += maxConcurrent) {
			const batchGroup = batches.slice(i, i + maxConcurrent);
			const promises = batchGroup.map((batch) => this.processRefundBatch(batch, DatabaseManagerRefund, stats));
			await Promise.allSettled(promises);
		}
	}

	// NEW: Process single refund batch
	async processRefundBatch(batch, DatabaseManagerRefund, stats) {
		const { data, batchNum, index } = batch;
		const recordRange = `${index + 1}-${Math.min(index + this.config.batchSize, this.progress.total)}`;

		this.logger.log(`🔄 REFUND BATCH ${batchNum} START - Records ${recordRange}`);

		try {
			// Step 1: Validate batch data
			this.logger.log(`📌 Step 1/5: Validating refund batch data...`);
			if (!data || !Array.isArray(data) || data.length === 0) {
				this.logger.warn(`⚠️ Refund batch ${batchNum} is empty or invalid, skipping`);
				return;
			}
			this.logger.log(`✓ Refund batch validation passed: ${data.length} records found`);

			// Step 2: Extract refund transaction IDs
			this.logger.log(`📌 Step 2/5: Extracting refund transaction IDs...`);
			const refundTransIds = data.map((order) => order.trans_id).filter(Boolean);
			if (refundTransIds.length === 0) {
				this.logger.error(`❌ Refund batch ${batchNum}: No valid trans_ids found in ${data.length} records`);
				stats.errors += data.length;
				stats.errorDetails.push({
					batchNumber: batchNum,
					recordRange: recordRange,
					count: data.length,
					error: 'No valid trans_ids in refund batch',
					step: 'validation',
				});
				return;
			}
			this.logger.log(`✓ Extracted ${refundTransIds.length} valid refund transaction IDs`);

			// Step 3: Fetch existing refund data from database
			this.logger.log(`📌 Step 3/5: Fetching existing refund data from database...`);
			let dbRefundData = [];
			try {
				const startTime = Date.now();
				dbRefundData = await DatabaseManagerRefund.getExistingRefundTransIds(refundTransIds);
				const fetchTime = Date.now() - startTime;
				this.logger.log(`✓ Refund database fetch completed in ${fetchTime}ms - Retrieved ${dbRefundData.length} records`);
			} catch (dbError) {
				this.logger.error(`❌ Refund batch ${batchNum}: Database fetch failed: ${dbError.message}`);
				stats.errors += data.length;
				stats.errorDetails.push({
					batchNumber: batchNum,
					recordRange: recordRange,
					count: data.length,
					error: dbError.message,
					step: 'database_fetch',
				});
				return;
			}

			// Step 4: Create lookup map and categorize records
			this.logger.log(`📌 Step 4/5: Analyzing and categorizing refund records...`);
			const dbRefundMap = new Map();
			for (const refund of dbRefundData) {
				const transId = refund.trans_id;
				if (!dbRefundMap.has(transId)) {
					dbRefundMap.set(transId, []);
				}
				dbRefundMap.get(transId).push(refund);
			}

			const fullyMatchingRefunds = [];
			const statusMismatchRefunds = [];
			const batchInvalidStatusRecords = [];
			const newRefundsToInsert = [];

			for (const refund of data) {
				try {
					const transId = refund.trans_id;
					if (!transId) {
						this.logger.warn(`⚠️ Refund record missing trans_id, skipping`);
						continue;
					}

					const transactions = dbRefundMap.get(transId) || [];
					const existingRefund = transactions.find(t => refund._id.toString() === t._id.toString());

					if (!existingRefund) {
						newRefundsToInsert.push(refund);
					} else {
						if (refund.status === existingRefund.status) {
							fullyMatchingRefunds.push(refund);
						} else if (this.isValidRefundStatusUpdate(existingRefund.status, refund.status)) {
							statusMismatchRefunds.push(refund);
						} else {
							batchInvalidStatusRecords.push({
								trans_id: transId,
								db_status: existingRefund.status,
								file_status: refund.status,
								reason: 'Invalid refund status downgrade',
								...refund,
							});
						}
					}
				} catch (recordError) {
					this.logger.error(`❌ Error processing refund record ${refund.trans_id}: ${recordError.message}`);
					stats.errors++;
					stats.errorDetails.push({
						batchNumber: batchNum,
						trans_id: refund.trans_id,
						error: recordError.message,
						step: 'record_processing',
					});
				}
			}

			this.logger.log(`✓ Refund record categorization completed:`);
			this.logger.log(`  - Fully matching: ${fullyMatchingRefunds.length}`);
			this.logger.log(`  - Status updates: ${statusMismatchRefunds.length}`);
			this.logger.log(`  - New to insert: ${newRefundsToInsert.length}`);
			this.logger.log(`  - Invalid status: ${batchInvalidStatusRecords.length}`);

			// Write fully matching refund records (duplicates)
			if (fullyMatchingRefunds.length > 0) {
				this.logger.log(`📝 Writing ${fullyMatchingRefunds.length} fully matching refund records to file...`);
				stats.duplicatesSkipped += fullyMatchingRefunds.length;
			}


			console.log(`batchInvalidStatusRecords for batch ${batchNum}:`, batchInvalidStatusRecords);
			// Write invalid status records if any
			if (batchInvalidStatusRecords.length > 0) {
				this.logger.log(`📝 Writing ${batchInvalidStatusRecords.length} invalid refund status records to file...`);
				stats.invalideStatusSkipped += batchInvalidStatusRecords.length;
				console.log('stats:', stats);
				await this.writeInvalidRefundStatusBatchRecords(batchInvalidStatusRecords, batchNum).catch(err => {
					this.logger.error(`❌ Failed to write invalid refund status records: ${err.message}`);
				});
			}

			// Step 5: Insert new refunds or update existing ones
			this.logger.log(`📌 Step 5/5: Processing refund insertions and updates...`);

			try {
				if (newRefundsToInsert.length > 0 && !this.config.dryRun) {
					this.logger.log(`💾 Inserting ${newRefundsToInsert.length} new refund records...`);
					await DatabaseManagerRefund.insertOrders(newRefundsToInsert);
					stats.processed += newRefundsToInsert.length;
					this.progress.processed = stats.processed;
					this.logger.log(`✓ Successfully inserted ${newRefundsToInsert.length} refund records`);
				} else if (newRefundsToInsert.length > 0 && this.config.dryRun) {
					stats.processed += newRefundsToInsert.length;
					this.progress.processed = stats.processed;
					this.logger.log(`[DRY RUN] Would insert ${newRefundsToInsert.length} refund records`);
				}
			} catch (insertError) {
				this.logger.error(`❌ Refund insertion failed: ${insertError.message}`);
				stats.errors += newRefundsToInsert.length;
				stats.errorDetails.push({
					batchNumber: batchNum,
					count: newRefundsToInsert.length,
					error: insertError.message,
					step: 'insertion',
				});
			}

			try {
				if (statusMismatchRefunds.length > 0 && !this.config.dryRun) {
					this.logger.log(`🔄 Updating ${statusMismatchRefunds.length} refund records with status changes...`);
					await DatabaseManagerRefund.updateRefunds(statusMismatchRefunds);
					stats.processed += statusMismatchRefunds.length;
					this.progress.processed = stats.processed;
					this.logger.log(`✓ Successfully updated ${statusMismatchRefunds.length} refund records`);
				} else if (statusMismatchRefunds.length > 0 && this.config.dryRun) {
					stats.processed += statusMismatchRefunds.length;
					this.progress.processed = stats.processed;
					this.logger.log(`[DRY RUN] Would update ${statusMismatchRefunds.length} refund records`);
				}
			} catch (updateError) {
				this.logger.error(`❌ Refund status update failed: ${updateError.message}`);
				stats.errors += statusMismatchRefunds.length;
				stats.errorDetails.push({
					batchNumber: batchNum,
					count: statusMismatchRefunds.length,
					error: updateError.message,
					step: 'status_update',
				});
			}

			this.logger.log(`✅ REFUND BATCH ${batchNum} COMPLETED SUCCESSFULLY - Processed: ${stats.processed} | Errors: ${stats.errors}`);

		} catch (batchError) {
			this.logger.error(`❌ REFUND BATCH ${batchNum} FAILED WITH CRITICAL ERROR: ${batchError.message}`);
			this.logger.error(`Stack trace: ${batchError.stack}`);
			stats.errors += data.length;
			this.progress.errors = stats.errors;
			stats.errorDetails.push({
				batchNumber: batchNum,
				recordRange: recordRange,
				count: data.length,
				error: batchError.message,
				stack: batchError.stack,
				step: 'batch_processing',
			});
		}
	}

	// Helper method to write invalid refund status records for a specific batch
	async writeInvalidRefundStatusBatchRecords(invalidRecords, batchNum) {
		const invalidDir = path.join(this.config.dataFilesDirectory, '');
		await fs.mkdir(invalidDir, { recursive: true });

		const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
		const invalidFileName = `invalid_refund_status_records_batch_${batchNum}_${timestamp}.json`;
		const invalidFilePath = path.join(invalidDir, invalidFileName);

		await fs.writeFile(invalidFilePath, JSON.stringify(invalidRecords, null, 2));
		this.logger.log(`📝 Written ${invalidRecords.length} invalid refund status records to: ${invalidFilePath}`);
	}

	isValidRefundStatusUpdate(current, incoming) {
		console.log(`Comparing statuses - Current: ${current}, Incoming: ${incoming}`);
		console.log('Current Rank:', STATUS_PRIORITY_REFUND[current], 'Incoming Rank:', STATUS_PRIORITY_REFUND[incoming]);
		const currRank = STATUS_PRIORITY_REFUND[current] || 0;
		const nextRank = STATUS_PRIORITY_REFUND[incoming] || 0;
		return nextRank >= currRank;
	}
	// NEW: Write failed records asynchronously
	async writeFailedRecords(nonExistingTransactions, stats) {
		this.logger.warn(`⚠️ Skipped ${nonExistingTransactions.length} records - transactions not found`);
		stats.errorDetails.push({
			count: nonExistingTransactions.length,
			error: 'Transaction IDs not found in database',
			step: 'validation',
		});

		const failedDir = path.join(this.config.dataFilesDirectory, '');
		await fs.mkdir(failedDir, { recursive: true });

		const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
		const failedFileName = `failed_refunds_${timestamp}.json`;
		const failedFilePath = path.join(failedDir, failedFileName);

		await fs.writeFile(failedFilePath, JSON.stringify(nonExistingTransactions, null, 2));
		this.logger.warn(`📝 Written ${nonExistingTransactions.length} failed records to: ${failedFilePath}`);
	}

	getProgress() {
		return {
			...this.progress,
			logs: this.logs.slice(-10),
		};
	}

	getLogs() {
		return this.logs;
	}
}

module.exports = MigrationRunner;
