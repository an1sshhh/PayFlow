const crypto = require('crypto');

const mongoose = require('mongoose');

function makeid(length) {
	return crypto.randomBytes(length).toString('hex').slice(0, length);
}

const orderSchema = new mongoose.Schema(
	{
		beneficiaryRefId: { type: String, unique: true },
		type: { type: String },
		identifier: { type: String },
		beneficiary_name: { type: String },
		beneficiary_nick_name: { type: String },
		beneficiary_account_no: { type: String },
		ifsc: { type: String },
		beneficiaryType: { type: String },
		vpa: { type: String },
		reference_id: { type: String },
		raw_response: { type: Object }
	},
	{ timestamps: true });

orderSchema.pre('save', async function (next) {
	if (this.isNew) {
		// Respect an externally provided beneficiaryRefId; generate only if not provided
		if (this.beneficiaryRefId) return next();
		const now = new Date();
		const raw = [
			now.getFullYear().toString().slice(-2),
			now.getMonth() + 1,
			now.getDate(),
			now.getTime(),
			makeid(2),
		].join('');
		const hash = crypto.createHash('sha256').update(raw).digest('hex');
		this.beneficiaryRefId = (hash).substring(0, 12).toLowerCase();
	}
	next();
});

orderSchema.methods.saveAndGetRef = async function () {
	await this.save();
	return this.beneficiaryRefId;
};

orderSchema.index({ createdAt: -1 });

module.exports = mongoose.model('bank_accounts', orderSchema);
