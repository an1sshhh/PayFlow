const mongoose = require("mongoose");

const { adminLogsPlugin } = require("../middleware/audit");

const user_managementSchema = new mongoose.Schema({
    name: { type: String, required: true ,unique:true},
    email: { type: String, required: true },
    phone_no:{type:String},
    company_name: { type: String },
    company_site: { type: String},
    status:{type:Boolean},
    role:{type:String},
    password:{type:String},
    whitelabel_id:{type:String},
    rid: {type:String},
    passwordExpiration:{type:Date},
    locked:{type:Boolean,default:false},
    lockoutEnd:{type:Date},
    token:{type:String},
    ref_token:{type:String},
    // Soft delete (User Management). Kept for audit, hidden from lists,
    // cannot sign in. Set only through POST /base/admin-user/delete.
    is_deleted:{type:Boolean,default:false},
    deleted_at:{type:Date},
    deleted_by:{type:String},
    status_before_delete:{type:Boolean},
    // Last-login tracking (intrusion-detection display, see userLoginService.stampSuccessfulLogin).
    // previousLoginAt is what gets shown to the user; lastLoginAt is the current session's own
    // login time and is never displayed (showing it defeats the purpose).
    lastLoginAt: { type: Date },
    previousLoginAt: { type: Date },
    avatar: {
      data: { type: Buffer },
      contentType: { type: String },
    },
},{ timestamps: true });



user_managementSchema.pre("save", async function (next) {
  // Check if the name already exists in the collection
  const existingName = await mongoose.models.mst_user.findOne({ name: this.name, _id: { $ne: this._id } });
  if (existingName) {
    return next(new Error('Name must be unique.'));
  }
  // Check if the email already exists in the collection
  const existingEmail = await mongoose.models.mst_user.findOne({ email: this.email, _id: { $ne: this._id } });
  if (existingEmail) {
    return next(new Error('Email must be unique.'));
  }
  // Set rid if new
  if (this.isNew) {
    const lastUser = await mongoose.models.mst_user.findOne({}, { _id: 1 }).sort({ createdAt: -1, _id: -1 });
    if (lastUser && lastUser._id) {
      this.rid = lastUser._id;
    }
  }
  next();
});






user_managementSchema.index({ createdAt: -1 });
// email is the login/OTP lookup key (login, verify, sendOTP, resend, etc.).
// Non-unique to be safe on existing data; uniqueness is enforced in pre('save').
user_managementSchema.index({ email: 1 });

user_managementSchema.methods.updateData = async function (doc, data) {
  if (doc) {
    doc.newDocData = data;
    return doc.save();
  }
};



user_managementSchema.plugin(adminLogsPlugin);


// Never serialise credentials or session tokens into API responses
// (generic list/filter/find endpoints return these documents as JSON).
// Server code reading the document is unaffected.
user_managementSchema.set('toJSON', {
    transform: function (_doc, ret) {
        delete ret.password;
        delete ret.token;
        delete ret.ref_token;
        return ret;
    }
});

let userSchema = mongoose.model("mst_user", user_managementSchema);


module.exports = userSchema;