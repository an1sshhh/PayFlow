const dotenv = require('dotenv');
const path = require('path');

// Load environment variables from .env file
dotenv.config({ path: path.join(__dirname, '.env') });

const config = {
    // DB Connections
    mongoDB: process.env.MONGODB || (() => {
        throw new Error('MONGODB environment variable is not set. Please check your .env file.');
    })(),

    // URLs
    hosted_page_url: process.env.HOSTED_PAGE_URL,

    // General Settings
    maxattempts: parseInt(process.env.MAX_ATTEMPTS) || 20,
    statuses: process.env.STATUSES ? process.env.STATUSES.split(',') : [],
};

module.exports = config;