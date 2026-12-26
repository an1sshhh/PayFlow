const crypto = require('crypto');

const mongoose = require('mongoose');

const offerApiLogSchema = new mongoose.Schema(
	{
		sequence_id: { type: Number, default: 0, unique: true },
		unique_id: { type: String, unique: true },
		mid: { type: String },
		aggregator_id: { type: String },
		request: { type: Object },
		response: { type: Object },
		request_time: { type: String },
		response_time: { type: String },
	},
	{ timestamps: true }
);

offerApiLogSchema.pre('save', async function (next) {
	if (this.isNew) {
		const lastRecord = await mongoose.model('offer_api_logs').findOne().sort({ sequence_id: -1 });

		if (lastRecord) {
			this.sequence_id = lastRecord.sequence_id + 1;
		} else {
			// If no records exist, start with 1
			this.sequence_id = 1;
		}

		this.unique_id = `VI_${generateRandomNumber(10)}`;
	}
	next();
});
offerApiLogSchema.index({ createdAt: -1 });

module.exports = mongoose.model('offer_api_logs', offerApiLogSchema);

function generateRandomNumber(length) {
	let result = '';
	let characters = '0123456789';
	let charactersLength = characters.length;
	for (let i = 0; i < length; i++) {
		result += characters.charAt(Math.floor((crypto.randomBytes(1)[0] / 256) * charactersLength));
	}
	return result;
}
