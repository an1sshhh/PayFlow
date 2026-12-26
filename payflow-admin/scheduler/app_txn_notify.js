const mongoose = require('mongoose');
const config = require("./config.js");

const mongoDB = config.mongoDB;
mongoose.connect(mongoDB, {
    useNewUrlParser: true,
    useUnifiedTopology: true
});
mongoose.set('useFindAndModify', false);
mongoose.Promise = global.Promise;
console.log = function () {};
console.error = function () {};

const db = mongoose.connection;
db.on('error', (error) => {
    console.error('MongoDB connection error:', error);
    process.exit(1);
});

db.once('open', async function () {

    // Cancel the connection timeout set earlier
    if (typeof connectionTimeout !== 'undefined') {
        clearTimeout(connectionTimeout);
    }
    try {
        const txnNotificationController = require('./controller/txn_notification');
        const result = await Promise.resolve(txnNotificationController.execute());

        try {
            await mongoose.connection.close();
        } catch (closeErr) {
            console.error('Error closing MongoDB connection:', closeErr);
        }
        process.exit(result?.status === 'success' ? 0 : 1);
    } catch (error) {
        console.error('Error executing TXN notification controller:', error);
        try {
            await mongoose.connection.close();
        } catch (closeErr) {
            console.error('Error closing MongoDB connection after failure:', closeErr);
        }
        process.exit(1);
    }
});

// Connection timeout — 30 minutes
const connectionTimeout = setTimeout(function () {
    console.error('MongoDB connection timeout after 30 minutes');
    process.exit(1);
}, 1000 * 60 * 30);

// Handle process termination
process.on('SIGINT', () => {
    mongoose.connection.close(() => {
        process.exit(0);
    });
});

process.on('SIGTERM', () => {
    mongoose.connection.close(() => {
        process.exit(0);
    });
});
