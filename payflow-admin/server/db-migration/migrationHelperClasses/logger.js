const fs = require('fs');

/**
 * Simple logging utility for migration operations
 */
class Logger {
	constructor(logFile, errorFile) {
		this.logStream = fs.createWriteStream(logFile, { flags: 'a' });
		this.errorStream = fs.createWriteStream(errorFile, { flags: 'a' });
	}

	info(message) {
		const timestamp = new Date().toISOString();
		const logMessage = `[${timestamp}] INFO: ${message}`;
		console.log(logMessage);
		this.logStream.write(logMessage + '\n');
	}

	error(message, error = null) {
		const timestamp = new Date().toISOString();
		const errorMessage = `[${timestamp}] ERROR: ${message}${error ? '\n' + error.stack : ''}`;
		console.error(errorMessage);
		this.errorStream.write(errorMessage + '\n');
	}

	success(message) {
		const timestamp = new Date().toISOString();
		const logMessage = `[${timestamp}] SUCCESS: ${message}`;
		console.log('✅', logMessage);
		this.logStream.write(logMessage + '\n');
	}

	warn(message) {
		const timestamp = new Date().toISOString();
		const logMessage = `[${timestamp}] WARN: ${message}`;
		console.warn('⚠️', logMessage);
		this.logStream.write(logMessage + '\n');
	}

	close() {
		this.logStream.end();
		this.errorStream.end();
	}
}

module.exports = Logger;
