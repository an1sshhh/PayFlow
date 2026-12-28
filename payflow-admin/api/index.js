process.env.DIRPATH = require('node:path').resolve(__dirname, '../server');
process.env.ENV = 'SIT';
process.env.LOCATION = 'https://' + process.env.VERCEL_URL;
process.env.MERCHANT_LOCATION = process.env.LOCATION;
process.env.WHITELIST_URLS = process.env.LOCATION;
module.exports = require('../server/app');
