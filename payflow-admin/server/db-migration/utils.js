const fs = require('fs').promises;
const path = require('path');

/**
 * Log migration activity for audit purposes
 * @param {Object} activityData - The activity data to log
 */
const logMigrationActivity = async (activityData) => {
	try {
		const fs = require('fs');

		const logEntry = {
			timestamp: new Date().toISOString(),
			...activityData,
		};

		// Log to console for development
		console.log('DB Migration Activity:', JSON.stringify(logEntry, null, 2));

		// Optionally, write to a specific log file
		const logDir = path.resolve(__dirname, '../../db_migration_data/logs');

		if (!fs.existsSync(logDir)) {
			fs.mkdirSync(logDir, { recursive: true });
		}

		const logFile = path.resolve(logDir, `db_migration_${new Date().toISOString().split('T')[0]}.log`);

		try {
			const fs = require('fs').promises;

			await fs.appendFile(logFile, JSON.stringify(logEntry) + '\n');
		} catch (fileError) {
			console.warn('Could not write to migration log file:', fileError.message);
		}
	} catch (error) {
		console.error('Error logging migration activity:', error);
	}
};

/**
 * Validate uploaded file content
 * @param {Object} file - The uploaded file object
 * @returns {Object} Validation result
 */
const validateFileContent = async (file) => {
	try {
		const fileExtension = path.extname(file.originalname).toLowerCase();

		// Read file content
		const content = await fs.readFile(file.path, 'utf8');

		if (fileExtension === '.json') {
			return validateJsonContent(content);
		} else if (fileExtension === '.csv') {
			return validateCsvContent(content);
		}

		return {
			isValid: false,
			error: 'Unsupported file type',
		};
	} catch (error) {
		return {
			isValid: false,
			error: `File validation error: ${error.message}`,
		};
	}
};

/**
 * Validate JSON file content
 * @param {string} content - File content as string
 * @returns {Object} Validation result
 */
const validateJsonContent = (content) => {
	try {
		const jsonData = JSON.parse(content);

		// Basic validation - ensure it's valid JSON
		if (typeof jsonData !== 'object') {
			return {
				isValid: false,
				error: 'JSON content must be an object or array',
			};
		}

		// Additional validations can be added here
		const recordCount = Array.isArray(jsonData) ? jsonData.length : Object.keys(jsonData).length;

		return {
			isValid: true,
			fileType: 'json',
			recordCount,
			structure: Array.isArray(jsonData) ? 'array' : 'object',
			sampleKeys:
				Array.isArray(jsonData) && jsonData.length > 0
					? Object.keys(jsonData[0] || {}).slice(0, 5)
					: Object.keys(jsonData).slice(0, 5),
		};
	} catch (error) {
		return {
			isValid: false,
			error: `Invalid JSON format: ${error.message}`,
		};
	}
};

/**
 * Validate CSV file content
 * @param {string} content - File content as string
 * @returns {Object} Validation result
 */
const validateCsvContent = (content) => {
	try {
		const lines = content.trim().split('\n');

		if (lines.length === 0) {
			return {
				isValid: false,
				error: 'CSV file is empty',
			};
		}

		// Basic CSV validation
		const headerLine = lines[0];
		const headers = headerLine.split(',').map((h) => h.trim());

		if (headers.length === 0) {
			return {
				isValid: false,
				error: 'CSV file has no headers',
			};
		}

		// Check if all data rows have the same number of columns as headers
		let inconsistentRows = 0;
		const dataRows = lines.slice(1);

		for (let i = 0; i < Math.min(dataRows.length, 10); i++) {
			// Check first 10 rows for validation
			const row = dataRows[i];
			const columns = row.split(',');
			if (columns.length !== headers.length) {
				inconsistentRows++;
			}
		}

		return {
			isValid: true,
			fileType: 'csv',
			recordCount: dataRows.length,
			columnCount: headers.length,
			headers: headers.slice(0, 10), // Show first 10 headers
			inconsistentRows,
			warnings: inconsistentRows > 0 ? [`${inconsistentRows} rows have inconsistent column count`] : [],
		};
	} catch (error) {
		return {
			isValid: false,
			error: `CSV validation error: ${error.message}`,
		};
	}
};

/**
 * Get file information without validating content
 * @param {string} filePath - Path to the file
 * @returns {Object} File information
 */
const getFileInfo = async (filePath) => {
	try {
		const stats = await fs.stat(filePath);
		const fileName = path.basename(filePath);
		const fileExtension = path.extname(fileName);

		return {
			fileName,
			filePath,
			fileExtension,
			size: stats.size,
			created: stats.birthtime,
			modified: stats.mtime,
			isFile: stats.isFile(),
			isDirectory: stats.isDirectory(),
		};
	} catch (error) {
		throw new Error(`Could not get file info: ${error.message}`);
	}
};

/**
 * Clean up old migration files (older than specified days)
 * @param {number} daysOld - Number of days to keep files
 * @returns {Object} Cleanup result
 */
const cleanupOldFiles = async (daysOld = 30) => {
	try {
		const migrationDir = path.join(__dirname, '../../db_migration_data');
		const files = await fs.readdir(migrationDir);
		const cutoffDate = new Date();
		cutoffDate.setDate(cutoffDate.getDate() - daysOld);

		let deletedCount = 0;
		const deletedFiles = [];

		for (const file of files) {
			const filePath = path.join(migrationDir, file);
			const stats = await fs.stat(filePath);

			if (stats.isFile() && stats.mtime < cutoffDate) {
				await fs.unlink(filePath);
				deletedCount++;
				deletedFiles.push(file);
			}
		}

		return {
			success: true,
			deletedCount,
			deletedFiles,
			cutoffDate: cutoffDate.toISOString(),
		};
	} catch (error) {
		return {
			success: false,
			error: error.message,
		};
	}
};

module.exports = {
	logMigrationActivity,
	validateFileContent,
	validateJsonContent,
	validateCsvContent,
	getFileInfo,
	cleanupOldFiles,
};
