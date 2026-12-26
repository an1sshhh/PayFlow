const mongoose = require('mongoose');

const xlsCardDetailsSchema = new mongoose.Schema(
  {
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'orders', required: true },
    trans_id: { type: String, required: true },
	payflow_id: { type: String, required: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('xlsCardDetails', xlsCardDetailsSchema);