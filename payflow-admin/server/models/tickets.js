const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

const ticketsSchema = new mongoose.Schema({
    title: { type: String },
    description: { type: String },
    ord_id: { type: String },
    mrt_id: { type: String },
    category: { type: String },
    sub_category: { type: String },
    priority: { type: Object },
    name: { type: String },
    status: { type: Object },
    assignee: { type: Object },
},{ timestamps: true });

ticketsSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("tickets", userSchema);