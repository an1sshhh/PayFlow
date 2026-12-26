const mongoose = require("mongoose");

const docsSchema = new mongoose.Schema({
    name: { type: String, required: true },
    desc: { type: String, required: true },
    isrequired: { type: Boolean },
    status:{type:Boolean}
},{ timestamps: true });

module.exports = mongoose.model("docs", docsSchema);