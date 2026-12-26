
const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");

const binSchema = new mongoose.Schema(  {
    digits: {
      type: Number,
      required: [true, 'BIN digits (from) is required'],
      unique: true,
    },
    type: {
      type: String,
    },
    status:{
        type: Boolean,
        default: true
    },
    card_type: {
      type: String,
      enum: ['POINT', 'CASH', null, ''],
      default: null,
    },
    brand: {
      type: String,
    },
    bank: {
      type: String,
    },
    scheme: {
      type: String,
    },
    description: {
      type: String,
      default: '',
    },
  },
  {
    timestamps: true,
  });

binSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("binlist", binSchema);