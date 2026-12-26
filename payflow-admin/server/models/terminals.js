const mongoose = require("mongoose");

// Shared with the merchant panel (same "terminals" collection) — keep the
// field names in sync with payflow_new_merchant_panel server/models/terminals.js.
const terminalSchema = new mongoose.Schema({
    merchant: { type: String},
    api_key: { type: String},
    name: { type: String},
    website: { type: String},
    color: { type: String },
    narration: { type: String, trim: true, maxlength: 100 },
    description: { type: String, trim: true, maxlength: 500 },
    terminal_logo: {
        data: Buffer,
        contentType: String,
    },
    status:{type:String}
},{ timestamps: true });

terminalSchema.pre('save', function(next) {
    if(this.isNew){
        this.api_key=new mongoose.Types.ObjectId();
    }
    next()
});
// Dashboard: $lookup by api_key (once per group) and terminal-name filter by merchant.
terminalSchema.index({ api_key: 1 });
terminalSchema.index({ merchant: 1, name: 1 });

module.exports = mongoose.model("terminals", terminalSchema);
