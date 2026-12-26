const mongoose = require("mongoose");

const userSchema = new mongoose.Schema({
    first_name: { type: String, required: true, maxlength: 100 },
    last_name: { type: String, required: true },
    email: { type: String, required: true },
    password: { type: String, required: true },
    role: { type: Object, required: true },
    passwordResetToken: { type: String },
    passwordResetExpires: { type: String },
    token: { type: String },
    site_id: { type: String },
    site_info: { type: Object, default: {} },
    access: { type: Object, default: {} },
    dob: { type: Date },
    department: { type: String },
    user_image: { type: String },
    mobile_number: { type: String },
    status: { type: String, default: "active" }
}, { timestamps: true });

module.exports = mongoose.model("users", userSchema);