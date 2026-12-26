const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

const upiSchema = new mongoose.Schema({
    code: { type: String, required: true, maxlength: 100, unique: true },
    name: { type: String, required: true },
    image: {
        data: { type: Buffer },
        contentType: { type: String }
    },
    status: { type: Boolean, default: true }
}, { timestamps: true });

upiSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("upi", upiSchema);