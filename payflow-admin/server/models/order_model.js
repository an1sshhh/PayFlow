const mongoose = require("mongoose");


const { adminLogsPlugin } = require("../middleware/audit");


const orderSchema = new mongoose.Schema(
    {
        trans_id: { type: String, unique: true },
        curr_code: { type: String },
        amount: { type: Number },
        desc: { type: String },
        merchant_order_token: { type: String },
        customer_email: { type: String },
        customer_mobile: { type: String },
        customer_first_name: { type: String },
        customer_last_name: { type: String },
        ord_title: { type: String },
        ord_image: { type: String },
        success_url: { type: String },
        fail_url: { type: String },
        pg_cancel_url: { type: String },
        usage: { type: String },
        api_key: { type: String },
        payment_type: { type: String },
        status: { type: String, default: "INIT" },
        merchant: { type: Object },
        acquirer: { type: String },
        acquirer_name: { type: String },
        acquirer_transaction_id: { type: String },
        issettled: { type: Boolean, default: false },
        fees_details: mongoose.Schema.Types.Mixed,
        message: String,
        cronjob: {
            next_scheduler_time: Date,
            skip_scheduler_status: { type: Boolean, default: false },
            last_scheduler: { type: Number, default: 0 },
            attempts: { type: Number, default: 0 },
            lastattempts: { type: Date }
        },
        settlement_status: { type: String, enum: ["Settled", "Unsettled"], default: "Unsettled" },
        bot_id: mongoose.Schema.Types.ObjectId,
        bot_token: { type: String },
        customer_app_chat_id: { type: String },
        bot_send_status: { type: Boolean },
        payment_method_details: { type: Object },
        supplier_message: { type: String },
        mask_email: { type: String },
        mask_mobile: { type: String },
        acq_fees_details: { type: Object },
        is_archive: { type: Boolean, default: false },
        settlement_amount: { type: Number },
        net_amount: { type: Number },
        settlement_currency: { type: String },
        is_settled: { type: String, default: "N" },
        is_pii: { type: String },
        platform_currency: { type: Number },
        chargeback_note: { type: String },
        refunded_amount: { type: Number, default: 0 },
        failure_reason: {
            message: { type: String },
            step: { type: String },
            source: { type: String },
            code: { type: String },
            raw: mongoose.Schema.Types.Mixed,
        },
        card_details: {
			card_bin: { type: String }, // first 6 digits
			card_type: { type: String }, // card brand (VISA, MASTERCARD, AMEX, MADA…), see detectCardBrand
		},
        ul_acquirer_transaction_id: { type: String }
    },
    { timestamps: true }
);


orderSchema.plugin(adminLogsPlugin);

orderSchema.index({ createdAt: -1 });
orderSchema.index({ status: 1 });
// Dashboard facets filter { status: "CAPTURED", createdAt: {...} } together.
orderSchema.index({ status: 1, createdAt: -1 });
orderSchema.index({ merchant_order_token: 1 });
// Transactions page filter bar (Terminal/Merchant/Acquirer) matches these
// directly — previously unindexed, forcing a full collection scan whenever
// one of these was the selective filter.
orderSchema.index({ api_key: 1 });
orderSchema.index({ "merchant.name": 1 });
orderSchema.index({ acquirer_name: 1 });
// Dashboard summary: date range + merchant / currency filters. Without these a
// filtered request over a long range reads every order in the range.
orderSchema.index({ "merchant.id": 1, createdAt: -1 });
orderSchema.index({ curr_code: 1, createdAt: -1 });
// Dashboard previous-period count: date range + status only, so this index
// answers it without reading the order documents (covered query).
orderSchema.index({ createdAt: -1, status: 1 });
module.exports = mongoose.model("orders", orderSchema);
