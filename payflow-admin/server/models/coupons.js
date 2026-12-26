const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

function capitalizeFirstLetter(v) {
    return typeof v === 'string' ? v.toUpperCase() : v;
}

const couponSchema = new mongoose.Schema({
    code: { type: String, required: true, maxlength: 100, unique: true, get: capitalizeFirstLetter },
    offer_desc: { type: String, required: true },
    banner: {
        data: { type: Buffer },
        contentType: { type: String }
    },
    terms: String,
    startfrom: Date,
    endon: Date,
    amount_threshold: Number,
    count_threshold: Number,
    rules: [Object],
    taget_audience: [Object],
    outcome: [Object],
    status: { type: Boolean }
}, { timestamps: true });

couponSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("coupons", couponSchema);