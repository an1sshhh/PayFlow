const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

// Sub-schema for column definitions
const columnSchema = new mongoose.Schema(
  {
    fieldName: { type: String, required: true, trim: true },
    mappingFieldName: { type: String, trim: true },
    type: {
      type: String,
      enum: {
        values: ["String", "Number", "AlphaNumeric", "Date", "Time"],
        message: "Type must be one of: String, Number, AlphaNumeric, Date, Time"
      },
      sparse: true, // Allow null/undefined but reject empty strings
      trim: true
    },
    fixedValue: { type: String, trim: true },
    alignment: {
      type: String,
      enum: {
        values: ["Left", "Right"],
        message: "Alignment must be either Left or Right"
      },
      sparse: true, // Allow null/undefined but reject empty strings
      trim: true
    },
    padding: { type: Number },
    startValue: { type: String, trim: true }, // PREFIX — literal string prepended to the value
    endValue: { type: String, trim: true },   // SUFFIX — literal string appended to the value
  },
  { _id: false }
);

// Sub-schema for merchant mapping (array of MIDs this config applies to).
// Persisted explicitly — selecting "All Merchants" stores every merchant.
const merchantRefSchema = new mongoose.Schema(
  {
    merchantId: { type: String, trim: true },
    mid: { type: String, trim: true },
    name: { type: String, trim: true },
  },
  { _id: false }
);

// Main schema for MIS Config
const misConfigSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: [true, "Title is required"],
      unique: [true, "Title already exists"],
      trim: true,
    },
    fileType: {
      type: String,
      enum: ["CSV", "TXT", "XLSX", "WRI", "RPT"],
      required: [true, "File Type is required"],
    },
    fieldSeparation: { type: String, trim: true },
    status: { type: Boolean, default: true }, // true = Active, false = Inactive

    // Column mappings (main transaction mapping) - always present
    columns: {
      type: [columnSchema],
      required: [true, "Column configuration is required"],
      validate: {
        validator: (v) => v.length > 0,
        message: "At least one column is required",
      },
    },

    // Merchants this config applies to (persisted explicitly, min 1)
    merchants: {
      type: [merchantRefSchema],
      required: [true, "Merchant mapping is required"],
      validate: {
        validator: (v) => Array.isArray(v) && v.length > 0,
        message: "At least one merchant must be selected",
      },
    },

    // File name pattern
    fileNamePattern: { type: String, trim: true },

    // Audit metadata
    createdBy: { type: String },
    createdByName: { type: String },
    updatedBy: { type: String },
    updatedByName: { type: String },
    isDeleted: { type: Boolean, default: false },
  },
  {
    timestamps: true,
    collection: "mis_configs",
  }
);

// Indexes for performance
misConfigSchema.index({ title: 1, isDeleted: 1 });
misConfigSchema.index({ status: 1, isDeleted: 1 });
misConfigSchema.index({ createdAt: -1 });
misConfigSchema.index({ createdBy: 1, isDeleted: 1 });

// Apply audit plugin for activity logging
misConfigSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("misConfig", misConfigSchema);
