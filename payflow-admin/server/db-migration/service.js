const fs = require('fs').promises;
const path = require('path');

const { logMigrationActivity, validateFileContent } = require('./utils.js');

// Constants
const MIME_TYPES = {
	'.json': 'application/json',
	'.csv': 'text/csv',
	'.txt': 'text/plain',
};
const DEFAULT_BATCH_SIZE = 1000;
const MIGRATION_BASE_DIR = path.resolve(__dirname, '../../db_migration_data/');

// Safely resolve a migration sub-directory from a user-supplied folderName.
// Strips any path separators/traversal and asserts the result stays inside
// MIGRATION_BASE_DIR. Throws on traversal attempts (e.g. "..", "../../etc").
const resolveMigrationDir = (folderName) => {
	const safeFolder = path.basename(folderName || 'default');
	const migrationDir = path.resolve(MIGRATION_BASE_DIR, safeFolder);
	if (migrationDir !== MIGRATION_BASE_DIR && !migrationDir.startsWith(MIGRATION_BASE_DIR + path.sep)) {
		throw new MigrationError(
			'Invalid folder: path traversal detected',
			'INVALID_PATH',
			'PATH_VALIDATION',
			{ folderName }
		);
	}
	return migrationDir;
};

// Helper function to get MIME type
const getMimeType = (extension) => MIME_TYPES[extension.toLowerCase()] || 'application/octet-stream';

// Helper function to generate unique ID
const generateId = (prefix = '') => `${prefix}${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

// Helper function to extract original name from timestamped filename
const extractOriginalName = (filename) => filename.split('_')[0] + path.extname(filename);

// Centralized logging with step tracking
class StepLogger {
	constructor(operation, context = {}) {
		this.operation = operation;
		this.context = context;
		this.steps = [];
		this.startTime = Date.now();
	}

	async logStep(stepName, status = 'SUCCESS', data = {}) {
		const step = {
			step: stepName,
			status,
			timestamp: new Date().toISOString(),
			duration: Date.now() - this.startTime,
			...data,
		};

		this.steps.push(step);
		console.log(`[${this.operation}][${stepName}]`, status, data);

		// Log to activity tracker asynchronously
		logMigrationActivity({
			operation: this.operation,
			...this.context,
			...step,
		}).catch((err) => console.error('Activity logging failed:', err));

		return step;
	}

	async logError(stepName, error, data = {}) {
		const errorData = {
			error: error.message,
			stack: error.stack,
			code: error.code,
			...data,
		};

		await this.logStep(stepName, 'FAILED', errorData);
		return errorData;
	}
}

// Centralized error handler
class MigrationError extends Error {
	constructor(message, code, step, context = {}) {
		super(message);
		this.name = 'MigrationError';
		this.code = code;
		this.step = step;
		this.context = context;
	}
}

// Validate file existence with caching
const fileStatsCache = new Map();
const validateFileExists = async (filePath, filename, useCache = false) => {
	try {
		const cacheKey = filePath;

		if (useCache && fileStatsCache.has(cacheKey)) {
			return fileStatsCache.get(cacheKey);
		}

		const stats = await fs.stat(filePath);

		if (!stats.isFile()) {
			throw new MigrationError(`${filename} is not a valid file`, 'INVALID_FILE', 'FILE_VALIDATION');
		}

		if (useCache) {
			fileStatsCache.set(cacheKey, stats);
			// Clear cache after 5 minutes
			setTimeout(() => fileStatsCache.delete(cacheKey), 300000);
		}

		return stats;
	} catch (error) {
		if (error.code === 'ENOENT') {
			throw new MigrationError(`File not found: ${filename}`, 'FILE_NOT_FOUND', 'FILE_VALIDATION');
		}
		throw error;
	}
};

// Safe file cleanup
const safeUnlink = async (filePath) => {
	try {
		await fs.unlink(filePath);
		return true;
	} catch (error) {
		console.warn(`Failed to cleanup file: ${filePath}`, error.message);
		return false;
	}
};

const uploadMigrationFileService = async ({ file, metadata, ip, reqId }) => {
	const logger = new StepLogger('FILE_UPLOAD', {
		fileName: file ? file.filename : 'unknown',
		originalName: file ? file.originalname : 'unknown',
		fileSize: file ? file.size : 0,
		ip,
		reqId,
	});

	try {
		await logger.logStep('UPLOAD_INITIATED', 'STARTED', { metadata });

		if (!file || !file.path) {
			throw new MigrationError('No file provided', 'MISSING_FILE', 'VALIDATION');
		}

		// Step 1: Validate file content
		await logger.logStep('FILE_VALIDATION', 'IN_PROGRESS');
		const validationResult = await validateFileContent(file);

		if (!validationResult.isValid) {
			await safeUnlink(file.path);
			throw new MigrationError(
				`File validation failed: ${validationResult.error}`,
				'VALIDATION_FAILED',
				'FILE_VALIDATION',
				{ validationResult }
			);
		}
		await logger.logStep('FILE_VALIDATION', 'SUCCESS', { validationResult });

		// Step 2: Get file stats (parallel operation not needed here)
		const stats = await fs.stat(file.path);
		await logger.logStep('FILE_STATS_RETRIEVED', 'SUCCESS', { size: stats.size });

		// Step 3: Generate result
		const result = {
			uploadId: generateId('upload_'),
			fileName: file.filename,
			originalName: file.originalname,
			fileSize: file.size,
			filePath: file.path,
			mimeType: file.mimetype,
			uploadedAt: new Date().toISOString(),
			validationResult,
			metadata: metadata || {},
			fileStats: {
				created: stats.birthtime,
				modified: stats.mtime,
				size: stats.size,
			},
		};

		await logger.logStep('UPLOAD_COMPLETED', 'SUCCESS', { uploadId: result.uploadId });

		return { ...result };
	} catch (error) {
		await logger.logError('UPLOAD_FAILED', error);
		throw error;
	}
};

const listMigrationFilesService = async ({ folderName, ip, reqId }) => {
	const logger = new StepLogger('FILE_LIST', { ip, reqId, folderName });

	try {
		const migrationDir = resolveMigrationDir(folderName);
		await logger.logStep('LIST_INITIATED', 'STARTED', { directory: migrationDir });

		// Step 1: Check directory existence
		await logger.logStep('DIRECTORY_CHECK', 'IN_PROGRESS');
		let files = [];
		try {
			await fs.access(migrationDir);
			files = await fs.readdir(migrationDir);
			await logger.logStep('DIRECTORY_CHECK', 'SUCCESS', { fileCount: files.length });
		} catch (error) {
			if (error.code === 'ENOENT') {
				await logger.logStep('DIRECTORY_CHECK', 'NOT_FOUND', { directory: migrationDir });
				return {
					files: [],
					totalFiles: 0,
					directory: migrationDir,
					message: 'Migration directory does not exist or is empty',
				};
			}
			throw error;
		}

		// Step 2: Process files in parallel batches (improved performance)
		await logger.logStep('FILE_PROCESSING', 'IN_PROGRESS', { totalFiles: files.length });

		const BATCH_SIZE = 50; // Process in batches to avoid memory issues
		const fileDetails = [];

		for (let i = 0; i < files.length; i += BATCH_SIZE) {
			const batch = files.slice(i, i + BATCH_SIZE);
			const batchPromises = batch.map(async (file) => {
				try {
					const filePath = path.resolve(migrationDir, file);
					const stats = await fs.stat(filePath);

					if (stats.isFile()) {
						const extension = path.extname(file);
						return {
							filename: file,
							originalName: extractOriginalName(file),
							size: stats.size,
							created: stats.birthtime,
							modified: stats.mtime,
							extension,
							mimeType: getMimeType(extension),
						};
					}
				} catch (fileError) {
					console.warn(`[FILE_LIST] Error reading file ${file}:`, fileError.message);
					return null;
				}
			});

			const batchResults = await Promise.all(batchPromises);
			fileDetails.push(...batchResults.filter(Boolean));
		}

		// Step 3: Sort files
		fileDetails.sort((a, b) => new Date(b.created) - new Date(a.created));
		await logger.logStep('FILE_PROCESSING', 'SUCCESS', { processedFiles: fileDetails.length });

		const result = {
			files: fileDetails,
			totalFiles: fileDetails.length,
			directory: migrationDir,
			listedAt: new Date().toISOString(),
		};

		await logger.logStep('LIST_COMPLETED', 'SUCCESS');
		return result;
	} catch (error) {
		await logger.logError('LIST_FAILED', error);
		throw error;
	}
};

const downloadMigrationFileService = async ({ filename, ip, reqId, folderName }) => {
	// Normalize filename - extract basename if it contains path separators
	const normalizedFilename = path.basename(filename);
	const logger = new StepLogger('FILE_DOWNLOAD', { filename: normalizedFilename, originalFilename: filename, ip, reqId, folderName });

	try {
		const migrationDir = resolveMigrationDir(folderName);
		const filePath = path.resolve(migrationDir, normalizedFilename);

		// Security check: Ensure the file is within the migration directory
		if (filePath !== migrationDir && !filePath.startsWith(migrationDir + path.sep)) {
			throw new MigrationError(
				'Invalid file path: Path traversal detected',
				'INVALID_PATH',
				'PATH_VALIDATION',
				{ filePath, migrationDir }
			);
		}

		await logger.logStep('DOWNLOAD_INITIATED', 'STARTED', { filePath });

		// Step 1: Validate file exists (with caching)
		await logger.logStep('FILE_VALIDATION', 'IN_PROGRESS');
		const stats = await validateFileExists(filePath, normalizedFilename, true);
		await logger.logStep('FILE_VALIDATION', 'SUCCESS', { fileSize: stats.size });

		// Step 2: Prepare download data
		const result = {
			filePath: path.resolve(filePath), // Ensure absolute path
			filename: normalizedFilename,
			originalFilename: filename,
			originalName: extractOriginalName(normalizedFilename),
			fileSize: stats.size,
			mimeType: getMimeType(path.extname(filename)),
			created: stats.birthtime,
			modified: stats.mtime,
			downloadedAt: new Date().toISOString(),
		};

		await logger.logStep('DOWNLOAD_COMPLETED', 'SUCCESS');
		return result;
	} catch (error) {
		await logger.logError('DOWNLOAD_FAILED', error);
		throw error;
	}
};

const runMigrationService = async ({
	filename,
	merchantMapping,
	acquirerMapping,
	batchSize,
	dryRun,
	query,
	ip,
	reqId,
	folderName,
	maxConcurrentBatches
}) => {
	// Normalize filename - extract basename if it contains path separators
	// This handles cases where filename includes relative paths like "../db_migration_data/orders/file.json"
	const normalizedFilename = path.basename(filename);
	const logger = new StepLogger('MIGRATION', { filename: normalizedFilename, originalFilename: filename, ip, reqId, folderName });

	try {
		const migrationDir = resolveMigrationDir(folderName);
		const filePath = path.resolve(migrationDir, normalizedFilename);
		console.log('Original filename:', filename);
		console.log('Normalized filename:', normalizedFilename);
		console.log('Migration directory:', migrationDir);
		console.log('Full file path:', filePath);

		const config = {
			batchSize: batchSize || DEFAULT_BATCH_SIZE,
			dryRun: dryRun || false,
		};

		await logger.logStep('MIGRATION_INITIATED', 'STARTED', { config });

		// Step 1: Validate file exists
		await logger.logStep('FILE_VALIDATION', 'IN_PROGRESS');
		try {
			await validateFileExists(filePath, normalizedFilename);
			await logger.logStep('FILE_VALIDATION', 'SUCCESS');
		} catch (error) {
			console.error('Error validating file existence:', error.code);
			if (error && error.code === 'FILE_NOT_FOUND') {
				await logger.logError('FILE_VALIDATION', error);
				const errorResult = {
					migrationId: generateId('migration_'),
					filename: normalizedFilename,
					originalFilename: filename,
					config: null,
					result: {
						error: error.message,
						code: error.code,
						step: error.step,
					},
					completedAt: new Date().toISOString(),
				};
				throw errorResult;
			}
			if (error.code === 'ENOENT') {
				const notFoundError = new MigrationError(
					`Migration file not found: ${normalizedFilename}`,
					'FILE_NOT_FOUND',
					'FILE_VALIDATION',
					{ filePath, originalFilename: filename }
				);
				await logger.logError('FILE_VALIDATION', notFoundError);
				throw notFoundError;
			}
			await logger.logError('FILE_VALIDATION', error);
			throw error;
		}

		// Step 2: Create migration configuration
		const migrationConfig = {
			filename: normalizedFilename,
			filePath,
			merchantMapping: merchantMapping || {},
			acquirerMapping: acquirerMapping || {},
			query: query || {},
			...config,
			dataFilesDirectory: migrationDir,
			maxConcurrentBatches: maxConcurrentBatches
		};
		await logger.logStep('CONFIG_CREATED', 'SUCCESS', { config: migrationConfig });

		// Step 3: Initialize migration runner
		await logger.logStep('RUNNER_INITIALIZATION', 'IN_PROGRESS');
		const MigrationRunner = require('./migrationHelperClasses/MigrationRunner.js');
		const migrationRunner = new MigrationRunner(migrationConfig);
		await logger.logStep('RUNNER_INITIALIZATION', 'SUCCESS');

		// Step 4: Run migration
		await logger.logStep('MIGRATION_EXECUTION', 'IN_PROGRESS');
		const migrationResult = await migrationRunner.runMigration('orders');
		await logger.logStep('MIGRATION_EXECUTION', 'SUCCESS', {
			recordsProcessed: migrationResult.recordsProcessed,
			recordsFailed: migrationResult.recordsFailed,
		});

		const result = {
			migrationId: generateId('migration_'),
			filename: normalizedFilename,
			originalFilename: filename,
			config: migrationConfig,
			result: migrationResult,
			completedAt: new Date().toISOString(),
		};

		await logger.logStep('MIGRATION_COMPLETED', 'SUCCESS');
		return result;
	} catch (error) {
		await logger.logError('MIGRATION_FAILED', error);
		throw error;
	}
};

const runRefundMigrationService = async ({ filename, ip, reqId, folderName, batchSize, dryRun }) => {
	// Normalize filename - extract basename if it contains path separators
	const normalizedFilename = path.basename(filename);
	const logger = new StepLogger('REFUND_MIGRATION', { filename: normalizedFilename, originalFilename: filename, ip, reqId, folderName });

	try {
		const migrationDir = resolveMigrationDir(folderName);
		const filePath = path.resolve(migrationDir, normalizedFilename);

		const config = {
			batchSize: batchSize || DEFAULT_BATCH_SIZE,
			dryRun: dryRun || false,
		};

		await logger.logStep('REFUND_MIGRATION_INITIATED', 'STARTED', { config });

		// Step 1: Validate file exists
		await logger.logStep('FILE_VALIDATION', 'IN_PROGRESS');
		try {
			await validateFileExists(filePath, normalizedFilename);
			await logger.logStep('FILE_VALIDATION', 'SUCCESS');
		} catch (error) {
			console.error('Error validating file existence:', error.code);
			if (error && error.code === 'FILE_NOT_FOUND') {
				await logger.logError('FILE_VALIDATION', error);
				const errorResult = {
					migrationId: generateId('migration_'),
					filename: normalizedFilename,
					originalFilename: filename,
					config: null,
					result: {
						error: error.message,
						code: error.code,
						step: error.step,
					},
					completedAt: new Date().toISOString(),
				};
				throw errorResult;
			}
			if (error.code === 'ENOENT') {
				const notFoundError = new MigrationError(
					`Migration file not found: ${normalizedFilename}`,
					'FILE_NOT_FOUND',
					'FILE_VALIDATION',
					{ filePath, originalFilename: filename }
				);
				await logger.logError('FILE_VALIDATION', notFoundError);
				throw notFoundError;
			}
			await logger.logError('FILE_VALIDATION', error);
			throw error;
		}

		// Step 2: Create migration configuration
		const migrationConfig = {
			filename,
			filePath,
			...config,
			dataFilesDirectory: migrationDir,
		};
		await logger.logStep('CONFIG_CREATED', 'SUCCESS');

		// Step 3: Initialize migration runner
		await logger.logStep('RUNNER_INITIALIZATION', 'IN_PROGRESS');
		const MigrationRunner = require('./migrationHelperClasses/MigrationRunner.js');
		const migrationRunner = new MigrationRunner(migrationConfig);
		await logger.logStep('RUNNER_INITIALIZATION', 'SUCCESS');

		// Step 4: Run refund migration
		await logger.logStep('REFUND_EXECUTION', 'IN_PROGRESS');
		const migrationResult = await migrationRunner.runMigration('refunds');
		await logger.logStep('REFUND_EXECUTION', 'SUCCESS', {
			recordsProcessed: migrationResult.recordsProcessed,
			recordsFailed: migrationResult.recordsFailed,
		});

		const result = {
			migrationId: generateId('refund_migration_'),
			filename: normalizedFilename,
			originalFilename: filename,
			config: migrationConfig,
			result: migrationResult,
			completedAt: new Date().toISOString(),
		};

		await logger.logStep('REFUND_MIGRATION_COMPLETED', 'SUCCESS');
		return result;
	} catch (error) {
		await logger.logError('REFUND_MIGRATION_FAILED', error);
		throw error;
	}
};

const deleteMigrationFileService = async ({ filenames, ip, reqId, folderName }) => {
	const logger = new StepLogger('FILE_DELETE', { filenames, ip, reqId, folderName });

	try {
		const migrationDir = resolveMigrationDir(folderName);

		// Ensure filenames is an array
		const fileArray = Array.isArray(filenames) ? filenames : [filenames];

		await logger.logStep('DELETE_INITIATED', 'STARTED', {
			fileCount: fileArray.length,
			filenames: fileArray
		});

		const results = [];
		const errors = [];

		// Step 1: Process each file
		for (const filename of fileArray) {
			try {
				// Normalize filename - extract basename if it contains path separators
				const normalizedFilename = path.basename(filename);
				const filePath = path.resolve(migrationDir, normalizedFilename);

				// Validate file exists
				await logger.logStep('FILE_VALIDATION', 'IN_PROGRESS', { filename: normalizedFilename });
				await validateFileExists(filePath, normalizedFilename);
				await logger.logStep('FILE_VALIDATION', 'SUCCESS', { filename: normalizedFilename });

				// Delete file
				await logger.logStep('FILE_DELETION', 'IN_PROGRESS', { filename: normalizedFilename });
				await fs.unlink(filePath);
				await logger.logStep('FILE_DELETION', 'SUCCESS', { filename: normalizedFilename });

				results.push({
					filename: normalizedFilename,
					originalFilename: filename,
					status: 'SUCCESS',
					deletedAt: new Date().toISOString(),
				});
			} catch (error) {
				const normalizedFilename = path.basename(filename);
				await logger.logError('FILE_DELETE_ERROR', error, { filename: normalizedFilename });
				errors.push({
					filename: normalizedFilename,
					originalFilename: filename,
					status: 'FAILED',
					error: error.message,
					code: error.code,
				});
			}
		}

		const result = {
			totalFiles: fileArray.length,
			successCount: results.length,
			failureCount: errors.length,
			results,
			errors,
			completedAt: new Date().toISOString(),
		};

		await logger.logStep('DELETE_COMPLETED', 'SUCCESS', {
			successCount: results.length,
			failureCount: errors.length,
		});

		return result;
	} catch (error) {
		await logger.logError('DELETE_FAILED', error);
		throw error;
	}
};

module.exports = {
	uploadMigrationFileService,
	listMigrationFilesService,
	downloadMigrationFileService,
	runMigrationService,
	runRefundMigrationService,
	deleteMigrationFileService
};
