const fs = require('fs');

/**
 * Handles migration progress tracking and resume functionality
 */
class ProgressTracker {
	constructor(progressFile = 'migration_progress.json') {
		this.progressFile = progressFile;
		this.progress = this.loadProgress();
	}

	loadProgress() {
		try {
			if (fs.existsSync(this.progressFile)) {
				return JSON.parse(fs.readFileSync(this.progressFile, 'utf8'));
			}
		} catch (error) {
			console.error('Error loading progress:', error);
		}

		return {
			totalRecords: 0,
			processedRecords: 0,
			migratedRecords: 0,
			errorRecords: 0,
			startTime: null,
			endTime: null,
			lastProcessedFile: null,
		};
	}

	saveProgress() {
		try {
			fs.writeFileSync(this.progressFile, JSON.stringify(this.progress, null, 2));
		} catch (error) {
			console.error('Error saving progress:', error);
		}
	}

	update(updates) {
		Object.assign(this.progress, updates);
		this.saveProgress();
	}

	getProgress() {
		return this.progress;
	}

	reset() {
		this.progress = {
			totalRecords: 0,
			processedRecords: 0,
			migratedRecords: 0,
			errorRecords: 0,
			startTime: null,
			endTime: null,
			lastProcessedFile: null,
		};
		this.saveProgress();
	}

	getPercentage() {
		if (this.progress.totalRecords === 0) return 0;
		return ((this.progress.processedRecords / this.progress.totalRecords) * 100).toFixed(2);
	}
}

module.exports = ProgressTracker;
