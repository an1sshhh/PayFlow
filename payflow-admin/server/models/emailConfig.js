const mongoose = require('mongoose');

const emailConfigSchema = new mongoose.Schema(
	{
		emailids: {
			type: [String],
		},
		statuses: {
			type: [String],
		},
		template_id: {
			type: String,
			default: 'Email-Alert',
		},
		merchant_ids: {
			type: [String],
		},
		is_active: {
			type: Boolean,
			default: true,
		},
		rules: {
			type: [
				{
					field: {
						type: String,
						enum: ['amount', 'time'],
					},
					operator: {
						type: String,
						enum: ['>', '<', '>=', '<=', '=', '!=', 'between'],
					},
					value: {
						type: mongoose.Schema.Types.Mixed, // Can be number for amount or string for time
					},
					startTime: {
						type: String, 
					},
					endTime: {
						type: String, 
					},
					condition: {
						type: String,
						enum: ['AND', 'OR'],
						
					},
				},
			],
			default: [],
		},
		ruleCondition: {
			type: String,
			enum: ['AND', 'OR'],
			default: 'AND',
		},
	},
	{ timestamps: true }
);

module.exports = mongoose.model('EmailConfig', emailConfigSchema);
