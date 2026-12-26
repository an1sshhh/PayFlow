const mongoose = require("mongoose");
const crypto = require("crypto");

const orderSchema = new mongoose.Schema(
    {
        trans_id: { type: String, unique: true },
        curr_code: { type: String },
        amount: { type: Number },
        purpose: { type: String },
        queue_if_low_balance: { type: Boolean },
        reference_id: { type: String },
        narration: { type: String },
        customer_id:{ type: String },
        phonenumber:{ type: String },
        acquirer_id:{ type: mongoose.Schema.Types.ObjectId },
        acquirer_name:{ type: String },
        acquirer_info:{ type: Object },
        transfer_type:{ type: Object },
        acqtxnid: { type: String, default: '' },
        merchant:{ type: Object },
        status:{ type: String, default:'CREATED' },
        request_ip:String,
        message: { type: String },
        is_archive:{type:Boolean, default:false},
         is_processed:{ type: mongoose.Schema.Types.Mixed, default:'UNPROCESSED' },
        process_status:{ type: String, default:'UNPROCESSED' },
        revert_notes: { type: String },
        revert_at: { type: Date },
    },
    { timestamps: true }
);

orderSchema.pre("save", async function (next) {
    let orderid = new Date();
    if (this.isNew) {
        this.trans_id =
            orderid.getFullYear().toString().substring(2, 4) +
            "" +
            orderid.getMonth() +
            orderid.getDate() +
            orderid.getTime() +
            makeid(2);
    }
    next();
});
orderSchema.index({ createdAt: -1 });
orderSchema.index({ status: 1 });
orderSchema.index({ merchant_order_token: 1 });
module.exports = mongoose.model("payout_orders", orderSchema);

function makeid(length) {
    let result = "";
    let characters = "0123456789";
    let charactersLength = characters.length;
    for (let i = 0; i < length; i++) {
        const randomIndex = crypto.randomInt(0, charactersLength);
        result += characters.charAt(randomIndex);
    }
    return result;
}