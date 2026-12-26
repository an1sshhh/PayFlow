const { z } = require('zod');

const refundBaseSchema = z.object({
	transaction_id: z.string().nonempty(),
	amount: z.union([z.string(), z.number()]).refine(
		(val) => {
			const strVal = String(val);
			// Only allow integers (no decimals)
			return /^\d+$/.test(strVal);
		},
		{ message: 'Invalid Request, Amount should be in integer' }
	),
	// amount: z.number(),

	reason: z.string().optional().nullable(),
	mrt_refund_id: z.string().optional().nullable(),
	cancel_points: z.number().optional().nullable(),
});

const amountSignRefine = (data) => {
	if (data.cancel_points !== null && data.cancel_points !== undefined) {
		return data.amount >= 0;
	}
	return data.amount > 0;
};

const amountSignRefineOptions = {
	message: 'Amount must be positive when cancel_points is not provided, or non-negative when cancel_points is present',
	path: ['amount'],
};

const createRefundSchema = refundBaseSchema.refine(amountSignRefine, amountSignRefineOptions).refine(
	(data) => {
		// Validate decimal places for cancel_points (max 2 decimal places)
		if (data.cancel_points !== null && data.cancel_points !== undefined) {
			const decimalPlaces = (data.cancel_points.toString().split('.')[1] || '').length;
			return decimalPlaces <= 2;
		}
		return true;
	},
	{
		message: 'cancel_points cannot have more than 2 decimal places',
		path: ['cancel_points'],
	}
);

// A negative cancel_points is never a valid input — it would settle points in the
// wrong direction. `0` is a legitimate value (points supplied but none cancelled).
const cancelPointsNonNegativeRefine = (data) => {
	if (data.cancel_points !== null && data.cancel_points !== undefined) {
		return data.cancel_points >= 0;
	}
	return true;
};

const cancelPointsNonNegativeRefineOptions = {
	message: 'cancel_points cannot be negative',
	path: ['cancel_points'],
};

// Indigo refundv1.0 intentionally does not enforce the cancel_points decimal-place limit,
// but it must still reject negative cancel_points.
const createRefundV1Schema = refundBaseSchema
	.refine(amountSignRefine, amountSignRefineOptions)
	.refine(cancelPointsNonNegativeRefine, cancelPointsNonNegativeRefineOptions);

const refundStatusSchema = z.object({
	mrt_refund_id: z.string().nonempty('mrt_refund_id is required'),
	verifySupplier: z.boolean().optional(),
});

module.exports = { createRefundSchema, createRefundV1Schema, refundStatusSchema };
