const mongoose = require('mongoose');
const config = require("./config.js");
const cards = require("./models/documentations");

const mongoDB = config.mongoDB;
console.log("mongoDB:", mongoDB);
mongoose.connect(mongoDB);
mongoose.Promise = global.Promise;

const db = mongoose.connection;
db.on('error', console.error.bind(console, 'MongoDB connection error:'));

db.once('open', async function () {
	console.log('Connected!');
	rawdata.forEach(async element => {
		await new cards(element).save();
	});
});

let rawdata = [
	{ "name": 'Personal Identification', desc: 'Aadhaar Card', isrequired: true, status: true },
	{ "name": 'Business Identity Proof', desc: 'GST Certificate', isrequired: true, status: true },
	{ "name": 'Business Address of Operating Office', desc: 'Landline Telephone Bill', isrequired: true, status: true },
	{ "name": 'Financial Proof', desc: 'Bank Account Statement for last 6 months', isrequired: true, status: true },
	{ "name": 'Others', desc: 'A Cancelled Cheque', isrequired: true, status: true },
	{ "name": 'Others', desc: 'The Merchant Agreement', isrequired: true, status: true },
	{ "name": 'Others', desc: "Board Resolution on your Firm's Letterhead", isrequired: true, status: true },
	{ "name": 'Others', desc: 'Partnership Deed', isrequired: true, status: true },
]