require('dotenv').config();

// Import all modules
const QueryEngine = require('./query-engine');
const DataReader = require('./src/data-reader');
const DataTransformer = require('./src/data-transformer');
const DatabaseManager = require('./src/database-manager');
const Logger = require('./src/logger');
const MigrationManager = require('./src/migration-manager');
const ProgressTracker = require('./src/progress-tracker');
const config = require('../../../config');

// Configuration
const CONFIG = {
	NEW_DB: {
		URI: config.dbUrl,
	},
	DATA_FILES_DIRECTORY: config.dataFilesDir || './data_files',
	BATCH_SIZE: parseInt(config.batchSize) || 1000,
	DRY_RUN: config.dryRun === 'true',
};

// Merchant mapping - Update this with your actual merchant mappings
const MERCHANT_MAPPING = {
	'6699f6874c4fc56fc79aef4c': {
		id: '690341e6f014ca6bbfa31b98',
		name: 'Hrishikesh Yoga Studio',
		mid: '1bce719ead145471b56a',
	},
	'628f7e837f8e7e1ed6f6d1f1': {
		id: '690341e6f014ca6bbfa31b98',
		name: 'Hrishikesh Yoga Studio',
		mid: '1bce719ead145471b56a',
	},
	'6290a3bcbefd7239056064d6': {
		id: '690341e6f014ca6bbfa31b98',
		name: 'Hrishikesh Yoga Studio',
		mid: '1bce719ead145471b56a',
	},
	// Add more mappings as needed
};

// Acquirer mapping - Update this with your actual acquirer mappings
const ACQUIRER_MAPPING = {
	'6784bfabf7de43076b3a97fd': {
		id: '662a6447196bd574bfb0eb88',
		name: 'theMAP nonseamless',
		type: 'POST_FORM_3DS',
	},
	'628e284df010140676504d54': {
		id: '628e284df010140676504d54',
		name: 'Test Seamless (Updated)',
		type: 'SEAMLESS',
	},
	'6291d69201a6954e408c15c4': {
		id: '6291d69201a6954e408c15c4',
		name: 'PayTM Seamless (Updated)',
		type: 'SEAMLESS',
	},
	// Add more acquirer mappings as needed
};

/**
 * Main migration function
 */
async function runMigration() {
	// Initialize all components
	const logger = new Logger();
	const progressTracker = new ProgressTracker();
	const dataReader = new DataReader(CONFIG.DATA_FILES_DIRECTORY, logger);
	const dataTransformer = new DataTransformer(MERCHANT_MAPPING, ACQUIRER_MAPPING, logger);
	const databaseManager = new DatabaseManager(CONFIG, logger);

	// Create migration manager
	const migrationManager = new MigrationManager(
		CONFIG,
		logger,
		dataReader,
		dataTransformer,
		databaseManager,
		progressTracker
	);

	// Run the migration
	try {
		await migrationManager.runMigration();
		process.exit(0);
	} catch (error) {
		logger.error('Migration failed completely', error);
		process.exit(1);
	}
}

// Handle graceful shutdown
process.on('SIGINT', () => {
	console.log('\n🛑 Migration interrupted by user');
	process.exit(0);
});

process.on('SIGTERM', () => {
	console.log('\n🛑 Migration terminated');
	process.exit(0);
});

// Export for testing
module.exports = {
	CONFIG,
	MERCHANT_MAPPING,
	ACQUIRER_MAPPING,
	Logger,
	ProgressTracker,
	DataReader,
	DataTransformer,
	DatabaseManager,
	MigrationManager,
	QueryEngine,
};

// Run migration if this file is executed directly
if (require.main === module) {
	runMigration();
}
