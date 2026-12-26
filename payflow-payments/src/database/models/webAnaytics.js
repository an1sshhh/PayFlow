const mongoose = require('mongoose');

const webLogsSchema = new mongoose.Schema(
	{
		order_id: { type: String },
		event: { type: String },
		event_data: { type: Object },
		event_req: { type: Object },
		event_response: { type: Object },
		useragent: { type: Object },
		ipaddress: { type: String },
	},
	{
		timestamps: true,
	}
);

module.exports = mongoose.model('webanalytics', webLogsSchema);
