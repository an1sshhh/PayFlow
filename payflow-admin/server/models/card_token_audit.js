const mongoose = require("mongoose");
const cardTokenAuditSchema = new mongoose.Schema({
    payflow_id: { type: String, },
    MID: { type: String, maxlength: 50 },
    customer_id: { type: String, maxlength: 50 },
    reference_id: { type: String, maxlength: 50 },
    enc_req: { type: String },
    enc_resp: { type: String },
    req: { type: Object },
    resp: { type: Object },
    created_at: { type: Date, default: Date.now },
    updated_at: { type: Date, default: Date.now }
});

module.exports = mongoose.model("card_token_details_logs", cardTokenAuditSchema);
