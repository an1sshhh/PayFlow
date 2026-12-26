const mongoose = require("mongoose");

const prorationSchema = new mongoose.Schema({
    data: [{ type: Object, required: true }]
}, { timestamps: true });

prorationSchema.index({ createdAt: -1 });

module.exports = mongoose.model("proration", prorationSchema);
