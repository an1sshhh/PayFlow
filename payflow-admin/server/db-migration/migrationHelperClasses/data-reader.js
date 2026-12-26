const fs = require('fs');
const path = require('path');

/**
 * Handles reading and processing JSON data files
 */
class DataReader {
	constructor(dataDirectory = './data_files', logger) {
		console.log("+++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++",dataDirectory);
		this.dataDirectory = dataDirectory;
		this.logger = logger;
		this.dataFiles = [];
	}

	/**
	 * Find all JSON files in the data directory
	 */
	loadDataFiles() {
		try {
			this.logger.info(`Looking for data files in: ${this.dataDirectory}`);

			// Create directory if it doesn't exist
			if (!fs.existsSync(this.dataDirectory)) {
				fs.mkdirSync(this.dataDirectory, { recursive: true });
				this.logger.info(`Created data directory: ${this.dataDirectory}`);
			}

			// Find all JSON files
			const files = fs
				.readdirSync(this.dataDirectory)
				.filter((file) => file.endsWith('.json'))
				.map((file) => path.join(this.dataDirectory, file));

			if (files.length === 0) {
				this.logger.info('No JSON files found. Add your exported order files to the data_files directory.');
				return [];
			}

			this.dataFiles = files;
			this.logger.info(`Found ${files.length} data files: ${files.map((f) => path.basename(f)).join(', ')}`);
			console.log('Found data files:', files);
			return files;
		} catch (error) {
			this.logger.error('Error loading data files', error);
			throw error;
		}
	}

	/**
	 * Count total orders across all files
	 */
	getTotalOrderCount() {
		let totalCount = 0;

		for (const filePath of this.dataFiles) {
			const data = this.readJsonFile(filePath);
			const orders = Array.isArray(data) ? data : [data];
			totalCount += orders.length;
		}

		this.logger.info(`Total orders found: ${totalCount}`);
		return totalCount;
	}

	/**
	 * Read and parse a single JSON file
	 */
	readJsonFile(filePath) {
		try {
			const content = fs.readFileSync(filePath, 'utf8');

			// Check if file is empty or just whitespace
			if (!content.trim()) {
				throw new Error(`File ${filePath} is empty`);
			}

			const parsed = JSON.parse(content);

			// Ensure the parsed content is an array
			if (!Array.isArray(parsed)) {
				throw new Error(`File ${filePath} does not contain a JSON array`);
			}

			this.logger.info(`Successfully loaded ${parsed.length} records from ${path.basename(filePath)}`);
			return parsed;
		} catch (error) {
			this.logger.error(`Error reading file ${filePath}: ${error.message}`);
			throw error;
		}
	}

	/**
	 * Get all orders from all files
	 */
	getAllOrders() {
		let allOrders = [];

		for (const filePath of this.dataFiles) {
			this.logger.info(`Reading orders from ${path.basename(filePath)}...`);

			const data = this.readJsonFile(filePath);
			const orders = Array.isArray(data) ? data : [data];

			// Add source file info for tracking
			orders.forEach((order) => {
				order._sourceFile = path.basename(filePath);
			});

			allOrders = allOrders.concat(orders);
			this.logger.info(`Loaded ${orders.length} orders from ${path.basename(filePath)}`);
		}

		this.logger.info(`Total orders loaded: ${allOrders.length}`);
		return allOrders;
	}

	/**
	 * Get orders in batches for memory efficiency
	 */
	*getOrderBatches(batchSize = 1000) {
		const allOrders = this.getAllOrders();

		for (let i = 0; i < allOrders.length; i += batchSize) {
			yield allOrders.slice(i, i + batchSize);
		}
	}
}

module.exports = DataReader;
