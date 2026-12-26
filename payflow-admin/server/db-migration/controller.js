const path = require('path');
const {
	uploadMigrationFileService,
	listMigrationFilesService,
	downloadMigrationFileService,
	runMigrationService,
	runRefundMigrationService,
	deleteMigrationFileService
} = require('./service.js');
const ApiError = require('../core/ApiError.js');
const { ApiResponse } = require('../core/ApiResponse.js');
const { extractIp } = require('../shared/utils/index.js');
const { HttpStatus } = require('../types/enums/httpStatusCode.js');

const uploadMigrationFile = async (req, res, next) => {
	const startTime = Date.now();
	try {
		const reqId = req.requestId || 'unknown';
		const ip = extractIp(req);

		if (!req.file) {
			throw new ApiError(HttpStatus.BAD_REQUEST, 'No file uploaded');
		}

		const result = await uploadMigrationFileService({
			file: req.file,
			metadata: req.body,
			ip,
			reqId,
		});

		const duration = `${Date.now() - startTime}ms`;
		return ApiResponse.success(res, { ...result, duration }, 'File uploaded successfully');
	} catch (error) {
		const duration = `${Date.now() - startTime}ms`;
		error.duration = duration;
		next(error);
	}
};

const listMigrationFiles = async (req, res, next) => {
	const startTime = Date.now();
	try {
		const reqId = req.requestId || 'unknown';
		const ip = extractIp(req);
		const folder = req.query.folderName || 'default';

		const result = await listMigrationFilesService({
			folderName: folder,
			ip,
			reqId,
		});

		const duration = `${Date.now() - startTime}ms`;
		return ApiResponse.success(res, { ...result, duration }, 'Files retrieved successfully');
	} catch (error) {
		const duration = `${Date.now() - startTime}ms`;
		error.duration = duration;
		next(error);
	}
};

const downloadMigrationFile = async (req, res, next) => {
	const startTime = Date.now();
	try {
		const reqId = req.requestId || 'unknown';
		const ip = extractIp(req);
		const { filename } = req.body;
		const folder = req.query.folderName || 'default';

		if (!filename) {
			throw new ApiError(HttpStatus.BAD_REQUEST, 'Filename is required');
		}

		const result = await downloadMigrationFileService({
			filename,
			ip,
			reqId,
			folderName: folder,
		});

		// Validate file path is absolute
		if (!path.isAbsolute(result.filePath)) {
			throw new ApiError(HttpStatus.INTERNAL_SERVER_ERROR, 'Invalid file path: Path must be absolute');
		}

		// Set headers for file download
		res.setHeader('Content-Type', result.mimeType);
		res.setHeader('Content-Disposition', `attachment; filename="${result.originalName}"`);
		res.setHeader('Content-Length', result.fileSize);
		res.setHeader('X-Processing-Duration', `${Date.now() - startTime}ms`);
		
		// Send file content with error handling
		res.sendFile(result.filePath, (err) => {
			if (err) {
				console.error('Error sending file:', err);
				if (!res.headersSent) {
					next(new ApiError(HttpStatus.INTERNAL_SERVER_ERROR, 'Failed to download file'));
				}
			}
		});
	} catch (error) {
		const duration = `${Date.now() - startTime}ms`;
		error.duration = duration;
		next(error);
	}
};

const runMigration = async (req, res, next) => {
	const startTime = Date.now();
	try {
		const reqId = req.requestId || 'unknown';
		const ip = extractIp(req);
		const folder = req.query.folderName || 'default';

		const { filename, merchantMapping, acquirerMapping, batchSize, dryRun, query, maxConcurrentBatches } = req.body;

		if (!filename) {
			throw new ApiError(HttpStatus.BAD_REQUEST, 'Filename is required to run migration');
		}

		const result = await runMigrationService({
			filename,
			merchantMapping,
			acquirerMapping,
			batchSize,
			dryRun,
			query,
			ip,
			reqId,
			folderName: folder,
			maxConcurrentBatches
		});

		const duration = `${Date.now() - startTime}ms`;
		return ApiResponse.success(res, { ...result, duration }, 'Migration completed successfully');
	} catch (error) {
		const duration = `${Date.now() - startTime}ms`;
		return ApiResponse.success(res, { ...error, duration }, 'Migration Failed');
	}
};

const refundMigration = async (req, res, _next) => {
	const startTime = Date.now();
	try {
		console.log('Refund migration service called');
		const reqId = req.requestId || 'unknown';
		const ip = extractIp(req);

		const { filename, batchSize, dryRun } = req.body;
		const folder = req.query.folderName || 'default';

		console.log('Refund migration called with filename:', filename);
		const result = await runRefundMigrationService({
			filename,
			ip,
			reqId,
			folderName: folder,
			batchSize,
			dryRun,
		});

		console.log('Refund migration result:', result);
		const duration = `${Date.now() - startTime}ms`;
		return ApiResponse.success(res, { ...result, duration }, 'Migration completed successfully');
	} catch (error) {
		const duration = `${Date.now() - startTime}ms`;
		return ApiResponse.success(res, { ...error, duration }, 'Migration Failed');
	}
};


const deleteMigrationFile = async (req, res, next) => {
	const startTime = Date.now();
	try {
		const reqId = req.requestId || 'unknown';
		const ip = extractIp(req);
		console.log('Delete migration file service called', req.body, req.query);
		const { filenames } = req.body;
		const folder = req.query.folderName || 'default';

		if (!filenames || !Array.isArray(filenames) || filenames.length === 0) {
			throw new ApiError(HttpStatus.BAD_REQUEST, 'Filenames array is required to delete files');
		}

		console.log('Deleting files:', filenames);

		const result = await deleteMigrationFileService({
			filenames,
			ip,
			reqId,
			folderName: folder,
		});

		const duration = `${Date.now() - startTime}ms`;
		return ApiResponse.success(res, { ...result, duration }, 'Files deleted successfully');
	} catch (error) {
		const duration = `${Date.now() - startTime}ms`;
		error.duration = duration;
		next(error);
	}
};

module.exports = {
	uploadMigrationFile,
	listMigrationFiles,
	downloadMigrationFile,
	runMigration,
	refundMigration,
	deleteMigrationFile
};
