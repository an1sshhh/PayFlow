const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

const ticketNotesSchema = new mongoose.Schema({
    ticket_num: { type: String, required: true },
    note: { type: String, required: true },
    name: { type: String },
    type: { type: String }
}, { timestamps: true });

ticketNotesSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("ticket_notes", ticketNotesSchema);