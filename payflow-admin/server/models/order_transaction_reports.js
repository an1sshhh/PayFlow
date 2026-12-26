const mongoose = require('mongoose');

const orderTransactionReportsSchema = new mongoose.Schema(
    {
        fileName: { type: String },
        filter: { type: String },
        status: { type: String, enum: ['INITIATED', 'COMPLETED', 'FAILED'], default: 'INITIATED' },
        channel: { type: String, enum: ['ADMIN', 'MERCHANT'], default: 'ADMIN' },
        merchant_id: { type: mongoose.Schema.Types.ObjectId }
    },
    { timestamps: true }
);

module.exports = mongoose.model(
    'order_transaction_reports',
    orderTransactionReportsSchema,
    'order_transaction_reports'
);
