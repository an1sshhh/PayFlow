const mongoose = require('mongoose');

const userSchema = new mongoose.Schema(
	{
		url: { type: String },
		merchant: { type: String },
		status: { type: Object },
	},
	{ timestamps: true }
);

module.exports = mongoose.model('url_whitelisting', userSchema);
