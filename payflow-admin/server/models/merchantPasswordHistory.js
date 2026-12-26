const mongoose = require("mongoose");


const mrtPasswordHistorySchema = new mongoose.Schema({
    email: String,
    passwords: [String]
  });


module.exports= mongoose.model('password_merchant_history', mrtPasswordHistorySchema);
  
  