const mongoose = require("mongoose");
const { adminLogsPlugin } = require('../middleware/audit');


const businessSchema = new mongoose.Schema({
    code: { type: String, required: true, max: 100, unique: true },
    name: { type: String, required: true },
    status: { type: Boolean }
}, { timestamps: true });
businessSchema.plugin(adminLogsPlugin);


module.exports = mongoose.model("business", businessSchema);