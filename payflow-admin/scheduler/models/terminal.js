const mongoose = require("mongoose");

const terminalSchema = new mongoose.Schema({
    merchant: { type: String},
    api_key: { type: String},
    name: { type: String},
    website: { type: String},
    color: { type: String },
    logo:{
        image:Buffer,
        type:String
    },
    status:{type:String}
},{ timestamps: true });

terminalSchema.pre('save', function(next) {
    if(this.isNew){
        this.api_key=mongoose.Types.ObjectId();
    }
    next()
});
module.exports = mongoose.model("terminals", terminalSchema);