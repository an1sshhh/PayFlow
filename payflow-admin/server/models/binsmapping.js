const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

const binsmappingSchema = new mongoose.Schema({
    country: { type: String, max: 100},
    bank: { type: String, max: 100},
    type: { type: String, required: true },
    bin_from: { type: String },
    bin_to: { type: String },
    status:{type:Boolean}
},{ timestamps: true });

binsmappingSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("binsmapping", binsmappingSchema);