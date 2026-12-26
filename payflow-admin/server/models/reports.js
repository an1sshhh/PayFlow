const mongoose = require("mongoose");

const reportsSchema = new mongoose.Schema({
    fileName: String,
    filter:String,
    status:{type:String,enum:["INITIATED","COMPLETED"],default:"INITIATED"},
    channel:{type:String,enum:["ADMIN","MERCHANT"],default:"ADMIN"},
    merchant_id:mongoose.Schema.Types.ObjectId
},{ timestamps: true });

reportsSchema.index({createdAt: 1},{expireAfterSeconds: 3600000});
module.exports = mongoose.model("reports", reportsSchema,"reports");