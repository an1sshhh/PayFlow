const mongoose = require('mongoose');
const config = require("./config.js");
const cards = require("./models/cards");
const user = require("./models/user_management");
const crypto = require("crypto");

const mongoDB = config.mongoDB;
console.log("mongoDB:", mongoDB);
mongoose.connect(mongoDB);
mongoose.Promise = global.Promise;

const db = mongoose.connection;
db.on('error', console.error.bind(console, 'MongoDB connection error:'));

db.once('open', async function () {
    console.log('Connected!');
    new user({
        "name": "Nikhil",
        "email": "nikhil.chiplunkar@payflow.test",
        "phone_no": "8988987656",
        "role": "admin",
        "status": true,
        "password": "$2a$10$VZ0NFGxCFWEcY6uhr7uFi.GTUjybGHR3/EP8oTS8mWq5UIbudCZVy" // NOSONAR 
    }).save();
});

const months = ["CC", "DC"];

function makeid(length) {
    let result = '';
    let characters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 ';
    let charactersLength = characters.length;
    for (let i = 0; i < length; i++) {
        result += characters.charAt(crypto.randomInt(0, charactersLength));
    }
    return result;
}