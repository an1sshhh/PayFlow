const mongoose = require('mongoose');

const ruleSettingSchema = new mongoose.Schema(
	{
		parmanent: { type: Object },
		temporary: { type: Object },
		billing_risk: [
			{
				name: { type: String, required: true },
				to: { type: Number, required: true },
			},
		],
		type: { type: String },
	},
	{ timestamps: true }
);

module.exports = mongoose.model('rule_setting', ruleSettingSchema);
