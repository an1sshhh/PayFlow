const mongoose = require("mongoose");

const workflowSchema = new mongoose.Schema(
  {
    nodes: { type: Object, required: true, default: {} },
    connections: { type: Object, required: true, default: {} },
    type: { type: String, default: "" },
  },
  { timestamps: true }
);

module.exports = mongoose.model("workflow", workflowSchema);