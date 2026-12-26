const mongoose = require("mongoose");

const accountInformationSchema = new mongoose.Schema({
    user_id: { type: mongoose.Schema.Types.ObjectId, ref: "mst_user", required: true, unique: true },
    username: { type: String, required: true },  // <-- Add this field
    language: { type: String, required: true },
    timeZone: { type: String, required: true },
    communication: {
        email: { type: Boolean, default: false },
        sms: { type: Boolean, default: false },
        phone: { type: Boolean, default: false }
    }
}, { timestamps: true });

let AccountInformation  = mongoose.model("account_information", accountInformationSchema);

module.exports = AccountInformation;