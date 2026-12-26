const mongoose = require('mongoose');

const webhook_resp = new mongoose.Schema(
	{
		response: Object,
		acq_name: {
			type: String,
		},
	},
	{
		timestamps: true,
	}
);
module.exports = mongoose.model('webhook_response', webhook_resp);
