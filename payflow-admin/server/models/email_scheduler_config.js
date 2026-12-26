const mongoose = require("mongoose");
const emailSchedulerConfigSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      index: true,
    },
    email_ids: {
      type: [String],
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ["active", "suspended"],
      required: true,
      index: true,
    },
    frequency: {
      daily: {
        enabled: { type: Boolean, default: false },
        time: { type: String } // e.g. "14:30"
      },
      weekly: {
        enabled: { type: Boolean, default: false },
        day: { type: String },
        time: { type: String } // e.g. "09:00"
      },
      monthly: {
        enabled: { type: Boolean, default: false },
        date: { type: Number }, // e.g. 15 (for the 15th of the month)
        time: { type: String } // e.g. "16:00"
      }
    },
    doc_format: {
      csv: {
        type: Boolean,
        default: false,
      },
      pdf: {
        type: Boolean,
        default: false,
      },
      excel: {
        type: Boolean,
        default: false,
      },
    },
      report_type: {
        type: String,
        enum: ["Daily_Merchant_Report", "Monthly_Merchant_Report", "Summary_Report","Day_Month_Report"],
        required: true,
        index: true,
      },
    summary:{
      type: Boolean,
      default: false,
    },
    merchant_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "merchant", // Reference to Merchant Collection
          },
    is_multiple: {
      type: Boolean,
      default: false,
      index: true,
    },
    // NEW: when is_multiple=true, list of merchant ObjectIds
    merchant_ids: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "merchant",
      },
    ],
    // NEW: a human‐readable combination name
    Combination_Name: {
      type: String,
    },
  },
  {
    timestamps: true,
  }
);

emailSchedulerConfigSchema.index({ name: 1, status: 1 });

module.exports = mongoose.model("EmailSchedulerConfig", emailSchedulerConfigSchema);
