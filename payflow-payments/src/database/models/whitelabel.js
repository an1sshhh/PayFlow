const mongoose = require('mongoose');

const whitelabelSchema = new mongoose.Schema(
	{
		app_name: { type: String, required: true },
		url: { type: String, required: true },
		color: { type: Object },
		desc: { type: String, required: true },
		merchanturl: { type: String },
		logo: {
			data: { type: Buffer },
			contentType: { type: String },
		},
		status: { type: Boolean, default: true },
	},
	{ timestamps: true }
);

module.exports = mongoose.model('whitelabel', whitelabelSchema);
