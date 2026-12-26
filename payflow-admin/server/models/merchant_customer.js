const mongoose = require("mongoose");
const { adminLogsPlugin } = require('../middleware/audit');


const merchantcustomerSchema = new mongoose.Schema({
    merchant: { type: String, required: true },
    title: { type: String, required: true },
    first_name: { type: String, required: true },
    last_name: { type: String, required: true },
    email: { type: String, required: true },
    mobile_no: { type: String, required: true },
    gender: { type: String },
    dob: { type: String },
    address1: { type: String },
    address2: { type: String },
    city: { type: String },
    state: { type: String },
    pin_code: { type: String }
}, { timestamps: true });

merchantcustomerSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("merchant_customer", merchantcustomerSchema);