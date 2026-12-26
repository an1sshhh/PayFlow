const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

const currenciesSchema = new mongoose.Schema({
    code: { type: String, required: true },
    name: { type: String, required: true },
    symbol: { type: String },
    decimals: { type: Number },
    status: { type: Boolean }
}, { timestamps: true });

currenciesSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("currencies", currenciesSchema);