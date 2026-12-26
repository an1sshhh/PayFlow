const mongoose = require("mongoose");
const bcrypt = require('bcryptjs');
const SALT_WORK_FACTOR = 10;
const { adminLogsPlugin } = require("../middleware/audit");

const resellerSchema = new mongoose.Schema({
    rid: { type: String, required: true, max: 100, unique: true },
    name: { type: String, required: true },
    email: { type: String },
    website: { type: String },
    services: { type: Object },
    reseller_logo: {
        data: Buffer,
        contentType: String,
    },
    payout_services: { type: Object },
    address: { type: String },
    contact: { type: String },
    password: { type: String },
    status: { type: String },
    merchants: { type: Object }
}, { timestamps: true });

resellerSchema.pre('save', function(next) {
    if (!this.isModified('password')) return next();
    bcrypt.genSalt(SALT_WORK_FACTOR, (err, salt) => {
        if (err) return next(err);
        bcrypt.hash(this.password, salt, (err, hash) => {
            if (err) return next(err);
            this.password = hash;
            next();
        });
    });
});

resellerSchema.methods.comparePassword = function(candidatePassword, cb) {
    bcrypt.compare(candidatePassword, this.password, cb);
};

resellerSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("reseller", resellerSchema);