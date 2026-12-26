const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");


const walletsSchema = new mongoose.Schema({
    code: { type: String, required: true, maxlength: 100, unique: true },
    name: { type: String, required: true },
    image: {
        data: { type: Buffer },
        contentType: { type: String }
    },
    status: { type: Boolean, default: true }
}, { timestamps: true });

walletsSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("wallets", walletsSchema);