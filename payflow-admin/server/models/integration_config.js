const mongoose = require("mongoose");

const statusCodeSchema = new mongoose.Schema({
  code: String,
  desc: String,
}, { _id: false });

const integrationConfigSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true }, // e.g., "razorpay.seamless"
  title: String,
  credentials: [String],
  statusCodes: [statusCodeSchema],
}, { timestamps: true });

module.exports = mongoose.model("IntegrationConfig", integrationConfigSchema);