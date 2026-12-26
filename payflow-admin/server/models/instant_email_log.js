const mongoose = require("mongoose");

const instantEmailLogSchema = new mongoose.Schema({
  merchantNames: { type: [String], required: true },
  emailIDs: { type: [String], required: true },
  status: { type: String, required: true },
  attachments: { type: [String] }, // storing file names for simplicity
  sentAt: { type: Date, default: Date.now },
  errorMessage: { type: String, default: "" }
});

module.exports = mongoose.model("InstantEmailLog", instantEmailLogSchema);
