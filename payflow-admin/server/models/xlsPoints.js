const mongoose = require('mongoose');

const xlsPointsSchema = new mongoose.Schema(
	{
		orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'orders', required: true },
		points: { type: Number },
		used: { type: Number },
		numberofpointsredeemed: { type: Number },
		ratio: { type: Number },
		IsRedeem: { type: Boolean, default: false },
		IsCancel: { type: Boolean, default: false },
		refId: { type: String },
		entityid: { type: String },
		isPointConversion: { type: Boolean, default: false },
		destination: {
			type: {
				type: String,
			},
			id: { type: String },
			name: { type: String, required: true },
			logo: { type: String },
			currency: { type: String, required: true },
			conversion_ratio: { type: Number },
			partner_landing_cost_ratio: { type: Number },
			point_aed_ratio: { type: Number },
		},
		pointValue: { type: Number },
		conversionType: { type: String },
		requestID: { type: String, default: '' },
    	cancel_points: { type: Number, default: 0 },
	},
	{ timestamps: true }
);

// Joined from orders via $lookup (localField: _id, foreignField: orderId) on
// every transactions list request — without this index that lookup is a full
// collection scan.
xlsPointsSchema.index({ orderId: 1 });

const xlsPoints = mongoose.model('xlsPoints', xlsPointsSchema);

xlsPoints.syncIndexes().catch(err => {
	console.error('[xlsPoints] syncIndexes failed:', err.message);
});

module.exports = xlsPoints;