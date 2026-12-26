const mongoose = require("mongoose");


const resendCntSchema = new mongoose.Schema({
    email: String,
    count:{type:Number,default:0}
     },
  { timestamps: true });
  resendCntSchema.pre("save", async function (next) {
    
    if (this.isNew) {
      // Find the maximum value of the count field in the collection
      const lastEntry = await mongoose.model("resendCount").findOne({email:this.email}).sort({ count: -1 });
      this.count = lastEntry ? lastEntry.count + 1 : 1; // Increment the count or start at 1
    }
    next();
  });


// OTP resend flow filters by email(+createdAt window).
resendCntSchema.index({ email: 1, createdAt: -1 });

module.exports= mongoose.model('resendCount', resendCntSchema);
  