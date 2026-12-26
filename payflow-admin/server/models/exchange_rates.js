const mongoose = require("mongoose");

const { adminLogsPlugin } = require("../middleware/audit");


const exchange_ratesSchema = new mongoose.Schema({
    base_currency: { type: String },
    target_currency: {type: String},
    buy_rate: { type: String},
    sell_rate:{type:String}
},{ timestamps: true });

exchange_ratesSchema.plugin(adminLogsPlugin);


module.exports = mongoose.model("exchange_rate", exchange_ratesSchema);