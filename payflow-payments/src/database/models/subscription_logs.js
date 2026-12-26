const mongoose = require('mongoose');

const subscriptionLogsSchema = new mongoose.Schema(
	{
		ref_no: { type: String },
		subscription_id: { type: String },
		plan_id: { type: String },
		addOn_id: { type: String },
		event_name: { type: String },
		acq_req_body: { type: Object },
		acq_res_body: { type: Object },
		payflow_req_body: { type: Object },
		payflow_res_body: { type: Object },
		status: { type: String },
		status_message: { type: String },
		param1: { type: String },
		param2: { type: String },
		param3: { type: String },
		acq_req_created_at: { type: Date },
		acq_resp_created_at: { type: Date },
	},
	{ timestamps: true }
);

module.exports = mongoose.model('subscription_logs', subscriptionLogsSchema);
