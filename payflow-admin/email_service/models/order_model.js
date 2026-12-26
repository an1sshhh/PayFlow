const mongoose = require("mongoose");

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
        acquirer_id: { type: String },
        acquirer_name: { type: String },
        issettled: { type: Boolean, default: false },
        fees_details:mongoose.Schema.Types.Mixed,
        acq_fees_details: mongoose.Schema.Types.Mixed,
        cronjob:{
            attempts:Number,
            lastattempts:{type:Date}
        },
        settlement_status:{type:String,enum:["Settled","Unsettled"],default:"Unsettled"},
        bot_id:mongoose.Schema.Types.ObjectId,
        bot_token:String,
        customer_app_chat_id:String,
        bot_send_status:Boolean,
        payment_method_details:Object,
        message:String,
        supplier_message:String,
        is_archive:{type:Boolean, default:false},
        settlement_amount: { type: Number },
        net_amount: { type: Number },
        settlement_currency: {type:String},
        is_settled: {type:String,default:"N"},
        is_pii: {type:String},
        platform_currency:{ type: Number }
    },
    { timestamps: true }
);

orderSchema.index({ createdAt: -1 });
orderSchema.index({ trans_id: 1 });
orderSchema.index({ status: 1 });
orderSchema.index({ merchant_order_token: 1 });
orderSchema.index({ 'merchant.id': 1, createdAt: 1 });
orderSchema.index({ status: 1, createdAt: 1 });
module.exports = mongoose.model("orders", orderSchema);