const mongoose = require("mongoose");

const journeySchema = new mongoose.Schema({
    orderid: { type: String, required: true },
    title: { type: String, required: true },
    useragent: { type: Object },
    ipaddress: { type: String },
    failure_reason: {
        source: {
            type: String,
            enum: ['ACQUIRER', 'OUR_END', 'RISK', 'USER', 'UNKNOWN'],
            default: null,
        },
        code:    { type: String, default: null }, // acquirer-specific decline code
        message: { type: String, default: null }, // human-readable reason
        action:  { type: String, default: null }, // what the customer/merchant should do next
        step:    { type: String, default: null }, // pipeline step that failed (e.g. 3DS, OTP, CAPTURE)
        raw:     { type: Object, default: null }, // raw acquirer payload for debugging
    }
}, { timestamps: true });

journeySchema.index({ createdAt: 1 });

module.exports = mongoose.model("order_journey", journeySchema);