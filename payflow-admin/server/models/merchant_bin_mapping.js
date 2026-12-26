const mongoose = require('mongoose');

const merchantBinMapping = new mongoose.Schema(
  {
    merchant_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Merchant',
      index: true,
    },
    allowed_list: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'binlist',
      },
    ],
    blocked_list: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'binlist',
      },
    ],
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.models.merchantBinMapping || mongoose.model('merchantbinmapping', merchantBinMapping);