const mongoose = require("mongoose");
const cardTokenDetailsSchema = new mongoose.Schema({
    payflow_id: { type: String },
    customer_id: { type: String, maxlength: 50 },
    reference_id: { type: String, maxlength: 50 },
    MID: { type: String, maxlength: 50 },
    card_token: { type: String, maxlength: 50 },
    card_token_exp: { type: Date },
    mask_card_details: { type: String, maxlength: 50 },
    enc_card_details: { type: String, maxlength: 500 },
    is_blocked: { type: Boolean, default: false },
    is_deleted: { type: Boolean, default: false },
    created_at: { type: Date, default: Date.now },
    updated_at: { type: Date, default: Date.now }
    
});

// Post-save hook to copy _id to payflow_id if not already set

cardTokenDetailsSchema.post("save", async function (doc) {
    if (!doc.payflow_id) {
        doc.payflow_id = doc._id.toString();
        await doc.save(); // Save again to persist payflow_id
    }
});


module.exports = mongoose.model("card_token_details", cardTokenDetailsSchema);