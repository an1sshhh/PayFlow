const mongoose = require('mongoose');
const config = require("./config.js");
const cards = require("./models/banks");
const crypto = require("crypto");

const mongoDB = config.mongoDB;
console.log("mongoDB:", mongoDB);
mongoose.connect(mongoDB);
mongoose.Promise = global.Promise;

const db = mongoose.connection;
db.on('error', console.error.bind(console, 'MongoDB connection error:'));

db.once('open', async function () {
	console.log('Connected!');
	for (let index = 0; index < 200; index++) {
		let sample = {
			code: makeid(8),
			name: makeid(20),
			image: "/hjgj.jpg",
			ispopular: false,
			status: true
		}
		await new cards(sample).save();
	}
});

function makeid(length) {
	let result = '';
	let characters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 ';
	let charactersLength = characters.length;
	for (let i = 0; i < length; i++) {
		result += characters.charAt(crypto.randomInt(0, charactersLength));
	}
	return result;
}