const mongoose = require("mongoose");

const designationSchema = new mongoose.Schema({
    code: { type: String, required: true, unique: true, max: 100 },
    desc: { type: String, required: true },
    status:{type:String}
},{ timestamps: true });

module.exports = mongoose.model("designation", designationSchema);