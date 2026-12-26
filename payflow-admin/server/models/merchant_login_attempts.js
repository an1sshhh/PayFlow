const mongoose = require("mongoose");


const loginSchema = new mongoose.Schema({
    
        email: String,
        userAgent: Object,
        ipAddress: String,
        success: Boolean
      
},{ timestamps: true });


module.exports = mongoose.model("merchant_login_attempts", loginSchema);