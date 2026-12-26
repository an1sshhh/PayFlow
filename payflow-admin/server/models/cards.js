const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

function capitalizeFirstLetter(v) {
    return typeof v === 'string' ? v.toUpperCase() : v;
}

const cardSchema = new mongoose.Schema({
    code: { type: String, required: true, maxlength: 100, unique: true, get: capitalizeFirstLetter },
    name: { type: String, required: true },
    image: {
        data: { type: Buffer },
        contentType: { type: String }
    },
    type: { type: String, required: true },
    status: { type: Boolean }
}, { timestamps: true });

cardSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("cards", cardSchema);