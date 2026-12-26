const mongoose = require("mongoose");

const documentSchema = new mongoose.Schema({
    business_type: { type: String },
    document_data: { type: Object }
},{ timestamps: true });

module.exports = mongoose.model("document", documentSchema);