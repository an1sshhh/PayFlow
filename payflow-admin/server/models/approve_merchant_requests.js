const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");


const approveMerchantSchema = new mongoose.Schema({
    data: [
       Object
    ],
    merchant_id: mongoose.Types.ObjectId,
    approver_status : { type: String },
    approved_by: [
         { 
           title: String,
           id: String,
           check_status: String
         }
    ] ,

},{ timestamps: true });

approveMerchantSchema.plugin(adminLogsPlugin);



module.exports = mongoose.model("approve_merchant_request", approveMerchantSchema);