const mongoose = require('mongoose');
const config = require("./config.js");

const mongoDB = config.mongoDB;
mongoose.connect(mongoDB);
mongoose.set('useFindAndModify', false);
mongoose.Promise = global.Promise;
console.log = function () {};
console.error = function () {};
const db = mongoose.connection;
db.on('error', console.error.bind(console, 'MongoDB connection error:'));
db.once('open', async function () {
    try {
        await require("./controller/pollstatus").execute();
    } catch (error) {
        console.error(`Error executing ${error.controller || 'scheduler'}:`, error);
    }
    process.exit();
});

// Connection timeout
setTimeout(function () {
    return true;
    // process.exit(1);
}, 2000);
