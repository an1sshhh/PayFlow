const mongoose = require("mongoose");
let bcrypt = require('bcryptjs'),
SALT_WORK_FACTOR = require('../config').bcrypt_rounds;

const merchantSchema = new mongoose.Schema({
    rid:{ type: Array, required: true},
    name:{ type: String, required: true},
    email: { type: String, required: true},
    password:{ type: String, required: true},
    role:{ type: String, default:'ADMIN'},
    last_name: { type: String, required: true},
    phone_no: { type: String },
    access: { type: Object },
    access_hierarchy: { type: Object },
    status: { type: Boolean },
    type : { type: String },
    terminal : { type: Array },
    locked:{type:Boolean,default:false},
    lockoutEnd:{type:Date},
    passwordExpiration:{type:Date},
    token:{type:String},
    ref_token:{type:String},
    // Soft delete: the record is kept for audit, hidden from lists, and
    // cannot sign in. Set only through POST /base/merchant-user/delete.
    is_deleted:{type:Boolean,default:false},
    deleted_at:{type:Date},
    deleted_by:{type:String},
    // status at delete time, put back on restore
    status_before_delete:{type:Boolean}

},{ timestamps: true });

merchantSchema.pre('save', async function(next) {
    let user = this;
    if (!user.isModified('password')) return next();
    
    await bcrypt.genSalt(SALT_WORK_FACTOR, function(err, salt) {
        if (err) return next(err);

        // hash the password using our new salt
        bcrypt.hash(user.password, salt, function(err, hash) {
            if (err) return next(err);
            // override the cleartext password with the hashed one
            user.password = hash;
            next();
        });
    });
});

merchantSchema.methods.comparePassword = function(candidatePassword, cb) {
    bcrypt.compare(candidatePassword, this.password, function(err, isMatch) {
        if (err) return cb(err);
        cb(null, isMatch);
    });
};

merchantSchema.pre('updateOne', async function(next) {
    let user = this;
    if(user._update.password){

       await  bcrypt.genSalt(SALT_WORK_FACTOR, function(err, salt) {
            if (err) return next(err);
    
            // hash the password using our new salt
            bcrypt.hash(user._update.password, salt, function(err, hash) {
                if (err) return next(err);
                // override the cleartext password with the hashed one
                user._update.password = hash;
                next();
            });
        });

    }else{
        next();
    }
   
});


// Never serialise credentials or session tokens into API responses
// (generic list/filter/find endpoints return these documents as JSON).
// Server code reading the document is unaffected.
merchantSchema.set('toJSON', {
    transform: function (_doc, ret) {
        delete ret.password;
        delete ret.token;
        delete ret.ref_token;
        return ret;
    }
});

module.exports = mongoose.model("merchant_login", merchantSchema);