const mongoose = require("mongoose");

const workflowRoleSchema = new mongoose.Schema({
    title: { type: String, required: true },
    role: { type: String, required: true }
},{ timestamps: true });

module.exports = mongoose.model("workflow_role", workflowRoleSchema);