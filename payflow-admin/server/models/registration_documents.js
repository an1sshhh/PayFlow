const mongoose = require("mongoose");

const docsSchema = new mongoose.Schema({
  regid: { type: String, required: true },
  docid: { type: String, required: true },
  status: { type: Boolean, default: true },
  doc: {
    data: { type: Buffer, required: true },
    contentType: { type: String, required: true }
  }
}, { timestamps: true });

module.exports = mongoose.model("registration_documents", docsSchema);