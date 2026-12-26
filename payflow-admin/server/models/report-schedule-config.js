const mongoose = require("mongoose");

const reportScheduleConfigSchema = new mongoose.Schema(
  {
    scheduleId: {
      type: String,
      required: true,
    },
    reportId: {
      type: String,
      required: true,
      index: true,
    },
    reportType: {
      type: String,
      required: true,
      index: true,
    },
    name: {
      type: String,
      required: true,
    },
    status: {
      type: String,
      enum: ["active", "paused", "suspended"],
      default: "active",
      required: true,
      index: true,
    },
    frequency: {
      type: {
        type: String,
        enum: ["daily", "weekly", "monthly", "custom"],
        default: "daily",
      },
      // Single cron expression string derived from the frequency settings
      cronExpression: {
        type: String,
        default: "0 0 * * *",
      },
      timezone: {
        type: String,
        default: "Asia/Kolkata",
      },
      daily: {
        enabled: { type: Boolean, default: false },
      },
      weekly: {
        enabled: { type: Boolean, default: false },
        day: String, // "Monday"
        time: { type: String, default: '08:00' }, // "HH:mm"
      },
      monthly: {
        enabled: { type: Boolean, default: false },
        date: Number, // 1-28
        time: { type: String, default: '08:00' }, // "HH:mm"
      },
    },
    recipients: {
      emailIds: [String],
      merchants: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: "merchant",
        },
      ],
      isMultiple: {
        type: Boolean,
        default: false,
      },
      combinationName: String,
    },
    filters: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    docFormat: {
      pdf: { type: Boolean, default: false },
      csv: { type: Boolean, default: false },
      excel: { type: Boolean, default: false },
    },
    lastExecuted: Date,
    nextScheduledAt: Date,
    executionCount: {
      type: Number,
      default: 0,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "user",
    },
    // Email template code to use when sending scheduled emails
    emailTemplateCode: {
      type: String,
      default: 'FUNNEL_REPORT_SCHEDULER'
    },
  },
  {
    timestamps: true,
  }
);

// Indexes
reportScheduleConfigSchema.index({ scheduleId: 1 }, { unique: true });
reportScheduleConfigSchema.index({ reportType: 1, status: 1 });
reportScheduleConfigSchema.index({ status: 1, nextScheduledAt: 1 });
reportScheduleConfigSchema.index({ "recipients.merchants": 1 });
reportScheduleConfigSchema.index({ createdAt: -1 });

module.exports = mongoose.model("ReportScheduleConfig", reportScheduleConfigSchema);
