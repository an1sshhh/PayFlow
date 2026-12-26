const mongoose = require("mongoose");

const GoldenOtpConfigSchema = new mongoose.Schema(
  {
    isEnabled: {
      type: Boolean,
      required: true,
      default: false,
    },
    otp: {
      type: String,
      required: true,
    },
    emails: {
      type: [String],
      required: true,
      default: [],
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  {
    collection: "golden_otp_config",
    timestamps: true,
  }
);

module.exports = mongoose.model(
  "GoldenOtpConfiguration",
  GoldenOtpConfigSchema
);