const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const balanceApiSchema = new Schema(
	{
		cif: {
			type: String,
			required: true,
		},
		card_masked: {
			type: String,
			required: true,
		},
		card_enc: {
			type: String,
			required: true,
		},
		card_hash: {
			type: String,
			required: true,
		},
		card_token: {
			type: String,
			required: true,
			unique: true,
		},
		card_points: {
			type: Number,
			default: 0,
		},
		card_points_expiry: {
			type: String,
		},
		card_bin: {
			type: Number,
			required: true,
		},
		card_bin_flag: {
			type: Boolean,
			default: false,
		},
		isdeleted: {
			type: Boolean,
			default: false,
		},
		rawresponse: {
			type: Object,
			default: {},
		},
	},

	{ timestamps: true }
);

// Indexes for better query performance
balanceApiSchema.index({ cif: 1 });
balanceApiSchema.index({ card_token: 1 });
// balanceApiSchema.index({ card_hash: 1 });
// balanceApiSchema.index({ card_bin: 1 });
// balanceApiSchema.index({ isdeleted: 1 });

const BalanceApi = mongoose.model('BalanceApi', balanceApiSchema);

module.exports = BalanceApi;
