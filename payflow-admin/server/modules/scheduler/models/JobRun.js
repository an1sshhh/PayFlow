const mongoose = require('mongoose');

const stepResultSchema = new mongoose.Schema({
  stepIndex:   { type: Number, required: true },
  stepName:    { type: String, required: true },
  status:      { type: String, enum: ['success', 'failed', 'skipped'], required: true },
  startedAt:   { type: Date },
  durationMs:  { type: Number },
  input:       { type: mongoose.Schema.Types.Mixed },
  output:      { type: mongoose.Schema.Types.Mixed },
  error:       { type: mongoose.Schema.Types.Mixed },
  warning:     { type: String },
  retryAttempt: { type: Number, default: 0 },
  isLastStep:  { type: Boolean, default: false },
  metadata:    { type: mongoose.Schema.Types.Mixed }
}, { _id: false });

const jobErrorSchema = new mongoose.Schema({
  message:  { type: String },
  type:     {
    type: String,
    enum: ['ValidationError', 'NetworkError', 'TimeoutError', 'DatabaseError',
      'AuthError', 'ExternalApiError', 'BusinessLogicError', 'UnknownError']
  },
  code:     { type: String },
  stack:    { type: String },
  context:  { type: mongoose.Schema.Types.Mixed }
}, { _id: false });

const jobRunSchema = new mongoose.Schema({
  jobId:            { type: String, required: true, index: true },
  runNumber:        { type: Number, required: true },
  triggeredBy:      { type: String, enum: ['cron', 'manual', 'event', 'catchup'], required: true },
  triggeredByUserId: { type: String },
  triggerNote:      { type: String },
  startedAt:        { type: Date, required: true },
  completedAt:      { type: Date },
  durationMs:       { type: Number },
  attempt:          { type: Number, default: 1 },
  finalStatus:      {
    type: String,
    enum: ['success', 'failed', 'partial', 'timeout', 'skipped'],
    required: true
  },
  steps:    [stepResultSchema],
  error:    { type: jobErrorSchema },
  tenantId: { type: String }
}, { timestamps: true });

jobRunSchema.index({ jobId: 1, startedAt: -1 });
jobRunSchema.index({ finalStatus: 1 });
jobRunSchema.index({ triggeredBy: 1 });

module.exports = mongoose.model('JobRun', jobRunSchema, 'job_runs');
