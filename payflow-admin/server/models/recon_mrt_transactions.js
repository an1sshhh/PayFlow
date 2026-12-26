const mongoose = require('mongoose');

const reconTxnSchema = new mongoose.Schema(
  {
    transaction_id: { type: String, required: true },
    merchant_token: { type: String, required: true },
    terminal_id: { type: String },
    mid: { type: String },
    amount: { type: Number, required: true },
    currency: { type: String, required: true },
    redeem_point: { type: Number },
    redeem_amount: { type: Number },
    status_code: { type: String, required: true },
    status: { type: String, required: true },
    txn_datetime: { type: Date, required: true },
    merchant_reference_number: { type: String }
  },
  { timestamps: true }
);

reconTxnSchema.index({ transaction_id: 1, merchant_token: 1 }, { unique: true });

module.exports = mongoose.model('recon_mrt_transactions', reconTxnSchema, 'recon_mrt_transactions');