const mongoose = require("mongoose");
const mstCardTokenDetailsSchema = new mongoose.Schema({
    mask_card_details: { type: String, maxlength: 50 },
    enc_card_details: { type: String, maxlength: 500 },
    card_hash: { type: String, maxlength: 250 },
    is_blocked: { type: Boolean, default: false },
    is_deleted: { type: Boolean, default: false },
    created_at: { type: Date, default: Date.now },
    created_by: { type: String, maxlength: 50, default: "" },
    updated_at: { type: Date, default: Date.now },
    updated_by: { type: String, maxlength: 50, default: "" }
    
});

module.exports = mongoose.model("mst_card_token_details", mstCardTokenDetailsSchema);