const mongoose = require('mongoose');

const { db, dbUrl, environment } = require('../config.js');

const Database = (() => {
	let instance = null;

	const connect = async () => {
		try {
			mongoose.set('strictQuery', true);
			await mongoose.connect(dbUrl, {
				dbName: db.name,
				autoIndex: environment !== 'production',
				maxPoolSize: db.maxPoolSize,
				serverSelectionTimeoutMS: 5000,
				socketTimeoutMS: 45000,
			});

			mongoose.connection.on('disconnected', () => {
			});
			mongoose.connection.on('error', (err) => {
				console.error('MongoDB connection error', err);
			});
		} catch (err) {
			console.error('Failed to connect to MongoDB', err);
		}
	};

	const disconnect = async () => {
		try {
			await mongoose.disconnect();
		} catch (err) {
			console.error('Error during MongoDB disconnect', err);
		}
	};

	const healthCheck = async () => {
		return mongoose.connection.readyState === 1;
	};

	return {
		getInstance: () => {
			if (!instance) {
				instance = { connect, disconnect, healthCheck };
			}
			return instance;
		},
	};
})();

module.exports = Database.getInstance();
