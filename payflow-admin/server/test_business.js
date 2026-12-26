const mongoose = require('mongoose');
const config = require("./config.js");
const cards = require("./models/businesstypes");

const mongoDB = config.mongoDB;
console.log("mongoDB:", mongoDB);
mongoose.connect(mongoDB);
mongoose.Promise = global.Promise;

const db = mongoose.connection;
db.on('error', console.error.bind(console, 'MongoDB connection error:'));

db.once('open', async function () {
	console.log('Connected!');
	rawdata.forEach(async element => {
		let sample = {
			code: element.code,
			name: element.name,
			status: true
		}
		await new cards(sample).save();
	});
});

let rawdata = [
	{ "code": 'GOV', name: 'Government' },
	{ "code": 'TRVL', name: 'Travel' },
	{ "code": 'EDU', name: 'Education' },
	{ "code": 'ECCOM', name: 'Ecommerce' },
	{ "code": 'GROC', name: 'Groceries' },
	{ "code": 'UTIL', name: 'Utilities' },
	{ "code": 'INSU', name: 'Insurance' },
	{ "code": 'TRED', name: 'E-trending,Auctions,Govt.Housing Boards' },
	{ "code": 'PRVT', name: 'Private E-Tendering' },
	{ "code": 'B2B', name: 'B2B' },
	{ "code": 'GEN', name: 'General' }
]