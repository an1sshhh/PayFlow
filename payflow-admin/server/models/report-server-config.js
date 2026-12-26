const mongoose = require("mongoose");

const reportServerConfigSchema = new mongoose.Schema(
  {
    reportId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    reportType: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    reportName: {
      type: String,
      required: true,
    },
    description: {
      type: String,
      default: "",
    },
    view: {
      type: Boolean,
      default: true,
    },
    schedule: {
      type: Boolean,
      default: true,
    },
    status: {
      type: String,
      enum: ["active", "suspended", "archived"],
      default: "active",
      index: true,
    },
    config: {
      dataSource: {
        type: String,
        required: true,
      },
      defaultFilters: {
        type: mongoose.Schema.Types.Mixed,
        default: {},
      },
      allowedExports: [
        {
          type: String,
          enum: ["pdf", "csv", "excel"],
        },
      ],
      fields: [String],
      aggregationPipeline: [mongoose.Schema.Types.Mixed],
    },
    permissions: {
      roles: [
        {
          type: String,
          enum: ["admin", "merchant", "reseller", "user"],
        },
      ],
      merchants: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: "merchant",
        },
      ],
      users: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: "user",
        },
      ],
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "user",
    },
  },
  {
    timestamps: true,
  }
);

// Indexes
reportServerConfigSchema.index({ reportType: 1, status: 1 });
reportServerConfigSchema.index({ status: 1 });

module.exports = mongoose.model("ReportServerConfig", reportServerConfigSchema);
