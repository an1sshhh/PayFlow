const mongoose = require('mongoose');

const loggerSchema = new mongoose.Schema(
	{
		title: { type: String },
		message: { type: Object },
	},
	{ timestamps: true }
);

loggerSchema.index({ createdAt: 1 }, { expireAfterSeconds: 3600 * 24 * 15 });
module.exports = mongoose.model('logs', loggerSchema);
