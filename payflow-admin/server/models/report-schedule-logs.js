const mongoose = require("mongoose");

const reportScheduleLogsSchema = new mongoose.Schema(
  {
    logId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    scheduleId: {
      type: String,
      required: true,
      index: true,
    },
    scheduleConfigId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ReportScheduleConfig",
      required: true,
      index: true,
    },
    reportId: {
      type: String,
      required: true,
    },
    reportType: {
      type: String,
      required: true,
      index: true,
    },
    scheduleName: {
      type: String,
      required: true,
    },
    executedAt: {
      type: Date,
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ["success", "failed", "in_progress", "skipped"],
      required: true,
      index: true,
    },
    executionTime: {
      type: Number,
      default: 0,
    },
    triggerType: {
      type: String,
      enum: ["scheduled", "manual", "retry"],
      default: "scheduled",
    },
    recordCount: {
      type: Number,
      default: 0,
    },
    fileUrl: String,
    fileName: String,
    fileSize: Number,
    format: {
      type: String,
      enum: ["pdf", "csv", "excel"],
    },
    emailsSent: [String],
    emailStatus: {
      type: String,
      enum: ["sent", "failed", "pending"],
    },
    emailError: String,
    errorMessage: String,
    errorStack: String,
    errorCode: String,
    retryCount: {
      type: Number,
      default: 0,
    },
    isRetry: {
      type: Boolean,
      default: false,
    },
    originalLogId: String,
  },
  {
    timestamps: true,
  }
);

// Indexes
reportScheduleLogsSchema.index({ logId: 1 }, { unique: true });
reportScheduleLogsSchema.index({ scheduleConfigId: 1, executedAt: -1 });
reportScheduleLogsSchema.index({ scheduleId: 1, status: 1 });
reportScheduleLogsSchema.index({ reportType: 1, executedAt: -1 });
reportScheduleLogsSchema.index({ status: 1, executedAt: -1 });
reportScheduleLogsSchema.index({ executedAt: -1 });

// Optional TTL Index for automatic cleanup (90 days)
// reportScheduleLogsSchema.index({ createdAt: 1 }, { expireAfterSeconds: 7776000 });

module.exports = mongoose.model("ReportScheduleLogs", reportScheduleLogsSchema);
