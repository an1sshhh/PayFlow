// server/models/txn_ip_audit_logs.js
//
// Read/delete view over `txn_ip_audit_logs`. The collection is written by the
// payment API (one row per intent / refund / status_check call, with the
// caller's IP and parsed User-Agent). The admin panel never inserts into it,
// so the schema is non-strict and declares no indexes: the owning service
// already created { created_at: -1 }, { trans_id: 1, created_at: -1 } and
// { mid: 1, merchant_order_token: 1 }.
const mongoose = require('mongoose');

const txnIpAuditLogsSchema = new mongoose.Schema({
    type: String,
    mid: String,
    trans_id: String,
    merchant_order_token: String,
    user_agent_details: {
        // A string, or an array of IPs (caller first, then proxies).
        ip_address: mongoose.Schema.Types.Mixed,
        x_client_ip_address: String,
        client: {
            name: String,
            version: String,
            type: String,
        },
        device: {
            type: { type: String },
        },
    },
    created_at: Date,
}, {
    collection: 'txn_ip_audit_logs',
    strict: false,
    versionKey: false,
    autoIndex: false,
    autoCreate: false,
});

module.exports = mongoose.model('txn_ip_audit_logs', txnIpAuditLogsSchema);
