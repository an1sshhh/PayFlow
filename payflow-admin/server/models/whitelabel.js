const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

const whitelabelSchema = new mongoose.Schema(
  {
    app_name: { type: String, required: true },
    url: { type: String, required: true },
    color: { type: Object, default: {} },
    desc: { type: String, required: true },
    merchanturl: { type: String, default: "" },
    logo: {
      data: { type: Buffer, default: null },
      contentType: { type: String, default: "" },
    },
    status: { type: Boolean, default: true },
  },
  { timestamps: true }
);

whitelabelSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("whitelabel", whitelabelSchema);