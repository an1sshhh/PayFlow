const mongoose = require('mongoose');

const triggerConfigSchema = new mongoose.Schema({
  cron: {
    cronExpression: String,
    timezone: { type: String, default: 'Asia/Calcutta' },
    catchUpMissed: { type: Boolean, default: false }
  },
  interval: {
    intervalMs: Number,
    startAfterMs: Number,
    maxRuns: Number
  },
  once: {
    runAt: Date,
    deleteAfterRun: { type: Boolean, default: false }
  },
  event: {
    eventName: String,
    source: String,
    filter: mongoose.Schema.Types.Mixed
  }
}, { _id: false });

const scheduledJobSchema = new mongoose.Schema({
  jobId:        { type: String, required: true, unique: true, index: true },
  name:         { type: String, required: true },
  description:  { type: String },
  triggerType:  { type: String, enum: ['cron', 'interval', 'once', 'event'], required: true },
  triggerConfig: { type: triggerConfigSchema, required: true },
  handler:      { type: String, required: true },
  merchantId:   { type: String }, // For handlers that need merchant context (e.g., PGP_DECRYPTION)
  customDateRange: { // For ENBD_REPORT handler - optional custom date range
    startDate: { type: String },
    endDate: { type: String }
  },
  isEnabled:    { type: Boolean, default: false },
  retries:      { type: Number, default: 0 },
  timeoutMs:    { type: Number, default: 300000 },
  lastRunAt:    { type: Date },
  nextRunAt:    { type: Date },
  lastStatus:   {
    type: String,
    enum: ['success', 'failed', 'partial', 'timeout', 'skipped', 'running', 'missed'],
  },
  tenantId:     { type: String },
  createdBy:    { type: String }
}, { timestamps: true });

module.exports = mongoose.model('ScheduledJob', scheduledJobSchema, 'scheduled_jobs');
