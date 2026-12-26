const mongoose = require("mongoose");

const webanalyticsSchema = new mongoose.Schema({
    order_id: { type: String, required: true },
    event: { type: String, required: true },
    event_data: { type: mongoose.Schema.Types.Mixed, default: {} },
    event_req: { type: mongoose.Schema.Types.Mixed, default: {} },
    event_response: { type: Object, default: {} },
    useragent: { type: Object, default: {} },
    ipaddress: { type: String }
}, { timestamps: true });

module.exports = mongoose.model("webanalytics", webanalyticsSchema);
