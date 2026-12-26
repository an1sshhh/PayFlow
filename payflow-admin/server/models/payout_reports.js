const mongoose = require("mongoose");

const payoutreportsSchema = new mongoose.Schema({
    pdfPath:String,
    fileName: String,
    filter:String,
    status:{type:String,enum:["INITIATED","COMPLETED"],default:"INITIATED"},
    channel:{type:String,enum:["ADMIN","MERCHANT"],default:"ADMIN"},
    merchant_id:mongoose.Schema.Types.ObjectId
},{ timestamps: true });

payoutreportsSchema.index({createdAt: 1},{expireAfterSeconds: 3600000});
module.exports = mongoose.model("payout_reports", payoutreportsSchema,"payout_reports");