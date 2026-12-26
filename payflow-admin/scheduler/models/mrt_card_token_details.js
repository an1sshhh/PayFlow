const mongoose = require("mongoose");
const mrtCardTokenDetailsSchema = new mongoose.Schema({
    payflow_id: { type: String },
    customer_id: { type: String, maxlength: 50 },
    reference_id: { type: String, maxlength: 50 },
    MID: { type: String, maxlength: 50 },
    card_token: { type: String, maxlength: 50 },
    card_token_exp: { type: Date },
    card_id: { type: String, maxlength: 50 },
    is_blocked: { type: Boolean, default: false },
    is_deleted: { type: Boolean, default: false },
    created_at: { type: Date, default: Date.now },
    updated_at: { type: Date, default: Date.now }
    
});



module.exports = mongoose.model("mrt_card_token_details", mrtCardTokenDetailsSchema);