const mongoose = require("mongoose");
// const { adminLogsPlugin } = require("../middleware/audit");

function capitalizeFirstLetter(v) {
    return typeof v === 'string' ? v.toUpperCase() : v;
}

const acquirerSchema = new mongoose.Schema({
    code: { type: String, required: true, maxlength: 100, unique: true, get: capitalizeFirstLetter },
    name: { type: String, required: true },
    type: { type: String },
    basecurrency: { type: String },
    allowedcurrency: { type: Object },
    services: { type: Object },
    tdr: { type: Object },
    tax: { type: Object },
    setupcost: { type: String, default: '0' },
    maintenance_cost: { type: String, default: '0' },
    rolling_reserve: { type: String, default: '0' },
    rolling_reserve_type: { type: String, default: 'percent' },
    rolling_reserve_days: { type: Number, default: 30 },
    refund_fees: { type: Number, default: 0 },
    chargeback_fees: { type: Number, default: 0 },
    settlement_cycle: { type: Number, default: 1 },
    week_start: { type: String, default: 'Mon' },
    week_days: { type: Number, default: 5 },
    mops: [String],
    status: { type: Boolean },
    credential: [Object],
    status_mapping: { type: Object },
    pay_type: { type: String },
    maxDowntimeCount: { type: Number, default: 5 }
}, { timestamps: true });

// acquirerSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("acquirer", acquirerSchema);