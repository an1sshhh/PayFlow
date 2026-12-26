// server/models/txn_acquirer_status_responses.js
//
// Read/delete view over `txn_acquirer_status_responses`: the acquirer's raw
// answer to a transaction status check, one row per transaction (trans_id).
// The payment API writes it; the admin panel never inserts into it, so the
// schema is non-strict and creates no indexes itself (the page's
// { created_at: -1 } index comes from a startup migration).
const mongoose = require('mongoose');

const txnAcquirerStatusResponsesSchema = new mongoose.Schema({
    trans_id: String, // orders.trans_id
    mid: String, // the merchant's `mid`, not its _id
    merchant_order_token: String,
    acquirer_id: String, // acquirers._id as a string
    raw_response: mongoose.Schema.Types.Mixed, // acquirer's JSON, shape differs per acquirer
    created_at: Date, // real UTC
    updated_at: Date,
}, {
    collection: 'txn_acquirer_status_responses',
    strict: false,
    versionKey: false,
    autoIndex: false,
    autoCreate: false,
});

module.exports = mongoose.model('txn_acquirer_status_responses', txnAcquirerStatusResponsesSchema);
