const mongoose = require('mongoose');

const apiAuthSchema = new mongoose.Schema(
	{
		auth_token: { type: String, required: true, unique: true },
		counter: { type: Number, default: 0 },
		supplier: { type: String, required: true },
		mobile: { type: String, required: true },
	},
	{ timestamps: true }
);

apiAuthSchema.index({ createdAt: -1 });

module.exports = mongoose.model('ApiAuth', apiAuthSchema);
