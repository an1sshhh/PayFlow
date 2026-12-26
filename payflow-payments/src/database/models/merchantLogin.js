const mongoose = require('mongoose');

const merchantSchema = new mongoose.Schema(
	{
		rid: { type: String, required: true },
		name: { type: String, required: true },
		email: { type: String, required: true },
		password: { type: String, required: true },
		role: { type: String, default: 'ADMIN' },
		last_name: { type: String, required: true },
		phone_no: { type: String },
		access: { type: Object },
		status: { type: Boolean },
		type: { type: String },
		terminal: { type: Array },
		locked: { type: Boolean, default: false },
		lockoutEnd: { type: Date },
		passwordExpiration: { type: Date },
		token: { type: String },
	},
	{ timestamps: true }
);

merchantSchema.pre('save', async function (next) {
	let user = this;
	if (!user.isModified('password')) return next();
});

merchantSchema.methods.comparePassword = function (candidatePassword, cb) {
};

merchantSchema.pre('updateOne', async function (next) {
	let user = this;
	if (user._update.password) {
		//NOSONAR
	} else {
		next();
	}
});

module.exports = mongoose.model('merchant_login', merchantSchema);
