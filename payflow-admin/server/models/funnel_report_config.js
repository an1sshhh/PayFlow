const mongoose = require("mongoose");

const funnelReportConfigSchema = new mongoose.Schema(
  {
    merchant_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "merchant",
      required: true,
      index: true,
    },
    merchant_name: {
      type: String,
      required: true,
    },
    mid: {
      type: String,
      index: true,
    },
    status: {
      type: String,
      enum: ["active", "suspended"],
      default: "active",
      required: true,
      index: true,
    },
    recipient_emails: {
      type: [String],
      required: true,
    },
    report_type: {
      type: String,
      enum: ["daily"],
      default: "daily",
      required: true,
    },
    frequency: {
      type: String,
      enum: ["daily"],
      default: "daily",
      required: true,
    },
    doc_format: {
      type: String,
      enum: ["pdf"],
      default: "pdf",
      required: true,
    },
    curr_code: {
      type: String,
      default: ''
    },
    cron_expression: {
      type: String,
      default: '0 0 * * *' // Default to run daily at midnight
    }
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.model("FunnelReportConfig", funnelReportConfigSchema);
