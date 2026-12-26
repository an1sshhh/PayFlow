const mongoose = require('mongoose');

const AppLogSchema = new mongoose.Schema({
  timestamp: { type: Date, default: Date.now },
  level: { type: String, enum: ['info', 'warn', 'error'], required: true },
  module: { type: String, required: true },
  frequency: { type: String }, // e.g. "daily", "weekly", "monthly" if applicable
  message: { type: String},
  meta: { type: mongoose.Schema.Types.Mixed }
});

module.exports = mongoose.model('AppLog', AppLogSchema);
