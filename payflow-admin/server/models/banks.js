const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

function capitalizeFirstLetter(v) {
    return typeof v === 'string' ? v.toUpperCase() : v;
}

const bankSchema = new mongoose.Schema({
    code: { type: String, required: true, maxlength: 100, unique: true, get: capitalizeFirstLetter },
    name: { type: String, required: true },
    image: {
        data: { type: Buffer },
        contentType: { type: String }
    },
    ispopular: { type: Boolean },
    status: { type: Boolean }
}, { timestamps: true });

bankSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("banks", bankSchema);