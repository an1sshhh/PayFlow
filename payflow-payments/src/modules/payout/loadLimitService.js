const LimitConfig = require("../../database/models/payoutLoadBalance");
const Usage = require("../../database/models/paymentLedger");
const { buildUsageWindow } = require("./limitWindow");
const mongoose = require("mongoose");
const payout_order_model = require('../../database/models/payoutOrderModel');

// ✅ find active rule
async function getActiveLimit(merchant_id, paymentMode) {
	//console.log("Fetching active limit for merchant:", merchant_id, "and payment mode:", paymentMode);
	const now = new Date();

	// ensure merchant_id matches DB type (ObjectId)
	let mId = merchant_id;
	if (typeof merchant_id === "string" && /^[0-9a-fA-F]{24}$/.test(merchant_id)) {
		try {
			mId = mongoose.Types.ObjectId(merchant_id);
		} catch (err) {
			// fall back to original if cast fails
			mId = merchant_id;
		}
	}

	const pm = paymentMode ? paymentMode.toUpperCase().trim() : undefined;

	const query = {
		merchant_id: mId,
		status: "ACTIVE"
	};
	if (pm) query.paymentMode = pm;

	//console.log("Active limit query:", query);

	try {
		// Find all active limits for the merchant
		const limits = await LimitConfig.find(query).lean();

		if (!limits || limits.length === 0) {
			return null;
		}

		// Filter based on frequency type and optional date windows
		for (const limit of limits) {
			// If a start/end window is provided on the rule, only consider it
			// active when `now` falls inside that window.
			if (limit.startDate && limit.endDate) {
				if (now >= new Date(limit.startDate) && now <= new Date(limit.endDate)) {
					return limit;
				}
				// date window provided but not active -> skip
				continue;
			}

			// No explicit date window provided: treat frequencies as follows
			// - NONE: active
			// - DAILY/WEEKLY/CUSTOM: active by default
			if (["NONE", "DAILY", "WEEKLY", "CUSTOM"].includes(limit.frequency)) {
				return limit;
			}
		}

		return null;
	} catch (err) {
		//console.error("Error fetching active limit:", err);
		throw err;
	}
}

async function getRemainingBalance({ merchant_id, paymentMode }) {
	// Normalize merchant_id to ObjectId and paymentMode to uppercase so
	// queries match existing usage documents and avoid creating duplicates.
	let mId = merchant_id;
	if (typeof merchant_id === "string" && /^[0-9a-fA-F]{24}$/.test(merchant_id)) {
		try {
			mId = mongoose.Types.ObjectId(merchant_id);
		} catch (e) {
			mId = merchant_id;
		}
	}
	const pm = paymentMode ? paymentMode.toString().toUpperCase().trim() : undefined;

	const rule = await getActiveLimit(mId, pm);
	if (!rule) return null;

	// Handle NONE frequency - check total amount and count (cumulative stored in LimitConfig)
	if (rule.frequency === "NONE") {
		return {
			remainingAmount: (rule.amount || 0) - (rule.amountUsed || 0),
			remainingCount: (rule.count || 0) - (rule.txnCountUsed || 0),
			window: { windowStart: null, windowEnd: null }
		};
	}

	// Handle DAILY, WEEKLY, CUSTOM - compute window and aggregate per-transaction rows
	const window = buildUsageWindow(rule);
	//console.log("Usage window for merchant:", merchant_id, "is", window);

	// If the computed window is out of the configured date range, return no remaining balance
	if (window && window.isOutOfRange) {
		return {
			remainingAmount: 0,
			remainingCount: 0,
			window,
			isOutOfRange: true
		};
	}

	// Aggregate sums from per-transaction usage rows
	const match = {
		merchant_id: mId,
		paymentMode: pm || rule.paymentMode,
		frequency: rule.frequency,
		windowStart: window.windowStart
	};
	const agg = await Usage.aggregate([
		{ $match: match },
		{ $group: { _id: null, amountUsed: { $sum: '$amountUsed' }, txnCountUsed: { $sum: '$txnCountUsed' } } }
	]).exec();
	const usedAmount = agg && agg[0] ? agg[0].amountUsed : 0;
	const usedCount = agg && agg[0] ? agg[0].txnCountUsed : 0;

	//console.log("[getRemainingBalance] Aggregated usedAmount:", usedAmount, "txnCountUsed:", usedCount);

	return {
		remainingAmount: (rule.maxAmount || 0) - usedAmount,
		remainingCount: (rule.maxTxnCount || 0) - usedCount,
		window
	};
}

async function consumeLimit({ merchant_id, paymentMode, amount, order, execute } = {}) {
	//console.log("consumeLimit called with:", { merchant_id, paymentMode, amount, order });
	//console.log(`Consuming limit for merchant ${merchant_id}, payment mode ${paymentMode}, amount ${amount}`);
	// Normalize merchant_id and paymentMode to avoid creating duplicate
	// payment_ledger documents due to type/case mismatches.
	let mId = merchant_id;
	if (typeof merchant_id === "string" && /^[0-9a-fA-F]{24}$/.test(merchant_id)) {
		try {
			mId = mongoose.Types.ObjectId(merchant_id);
		} catch (e) {
			mId = merchant_id;
		}
	}
	const pm = paymentMode ? paymentMode.toString().toUpperCase().trim() : undefined;

	const rule = await getActiveLimit(mId, pm);

	if (!rule) throw new Error("No active limit rule");

	// ========== HANDLE NONE FREQUENCY ==========
	if (rule.frequency === "NONE") {
		//console.log(`Handling NONE frequency for merchant ${merchant_id}`);

		// Check if there's enough balance
		const remainingAmount = (rule.amount || 0) - (rule.amountUsed || 0);
		const remainingCount = (rule.count || 0) - (rule.txnCountUsed || 0);

		if (remainingAmount < amount) {
			//console.log(`Insufficient amount for NONE frequency: remaining=${remainingAmount}, requested=${amount}`);
			return { status: false, message: "Insufficient amount limit", reversed: false };
		}

		if (remainingCount < 1) {
			//console.log(`Insufficient count for NONE frequency: remaining=${remainingCount}`);
			return { status: false, message: "Insufficient transaction count limit", reversed: false };
		}

		// Update the rule document directly
		const updatedRule = await LimitConfig.findOneAndUpdate(
			{
				_id: rule._id,
				merchant_id: merchant_id,
				paymentMode: paymentMode,
				frequency: "NONE"
			},
			{
				$inc: {
					amountUsed: amount,
					txnCountUsed: 1
				}
			},
			{ new: true }
		).lean();

		//console.log(`Updated NONE frequency rule: amountUsed=${updatedRule.amountUsed}, txnCountUsed=${updatedRule.txnCountUsed}`);

		// Check if limit is exhausted and update status to LIMIT_EXCEEDED
		const newRemainingAmount = (updatedRule.amount || 0) - (updatedRule.amountUsed || 0);
		const newRemainingCount = (updatedRule.count || 0) - (updatedRule.txnCountUsed || 0);

		// Insert a new payment_ledger entry for this transaction (do NOT update
		// existing merchant-level aggregates). We still update the LimitConfig
		// cumulative counters above; payment_ledger now stores per-transaction rows.
		let insertedNoneUsage = null;
		try {
			insertedNoneUsage = await new Usage({
				merchant_id: mId,
				merchant_name: order?.merchant_name,
				trans_id: order?.trans_id || order?.transaction_id,
				paymentMode: pm || rule.paymentMode,
				frequency: "NONE",
				windowStart: null,
				windowEnd: null,
				amountUsed: amount,
				txnCountUsed: 1,
				balanceAmount: newRemainingAmount,
				balanceCount: newRemainingCount,
				amount: amount,
				count: 1,
				createdAt: new Date(),
				updatedAt: new Date()
			}).save();
			//console.log(`Inserted payment ledger row for NONE frequency merchant ${mId}`);
		} catch (err) {
			//console.error("Failed to insert payment ledger row:", err);
		}

		// if (newRemainingAmount <= 0 || newRemainingCount <= 0) {
		// 	await LimitConfig.findByIdAndUpdate(updatedRule._id, {
		// 		$set: { status: "LIMIT_EXCEEDED" }
		// 	});
		// 	//console.log(`NONE frequency limit exhausted, status set to LIMIT_EXCEEDED`);
		// }

		if (typeof execute === "function") {
			try {
				await execute(updatedRule);
			} catch (err) {
				//console.error("Execute function failed for NONE frequency, reverting:", err);
				try {
					await LimitConfig.findByIdAndUpdate(updatedRule._id, {
						$inc: {
							amountUsed: -amount,
							txnCountUsed: -1
						}
					});
				} catch (revertErr) {
					//console.error('Failed to revert LimitConfig after execute error (NONE):', revertErr);
				}
				// remove inserted payment_ledger row if present
				try {
					if (insertedNoneUsage && insertedNoneUsage._id) {
						await Usage.deleteOne({ _id: insertedNoneUsage._id });
					}
				} catch (delErr) {
					//console.error('Failed to delete inserted NONE usage after execute error:', delErr);
				}
				return { status: false, message: err.message || "Execution error", reversed: true };
			}
		}

		return { status: true, usage: updatedRule };
	}

	// ========== HANDLE DAILY, WEEKLY, CUSTOM FREQUENCIES ==========
	const window = buildUsageWindow(rule);
	//console.log(`Usage window for merchant ${merchant_id}:`, window);

	// For CUSTOM frequency, check if we're out of range
	if (rule.frequency === "CUSTOM" && window.isOutOfRange) {
		return { status: false, message: "Transaction date is out of custom date range", reversed: false };
	}

	const fmt = (d) => {
		if (!d) return null;
		const dd = String(d.getDate()).padStart(2, "0");
		const mm = String(d.getMonth() + 1).padStart(2, "0");
		const yyyy = d.getFullYear();
		const hh = String(d.getHours()).padStart(2, "0");
		const min = String(d.getMinutes()).padStart(2, "0");
		const ss = String(d.getSeconds()).padStart(2, "0");
		const ms = String(d.getMilliseconds()).padStart(3, "0");
		return `${dd}${mm}${yyyy} ${hh}:${min}:${ss}.${ms}`;
	};



	const usageQuery = {
		merchant_id: mId,
		paymentMode: (pm || order?.paymentMode || rule.paymentMode),
		frequency: rule.frequency,
		windowStart: window.windowStart
	};

	// Insert a per-transaction payment_ledger row instead of updating an
	// aggregated row. After insertion compute the aggregated usage for the
	// current window to perform breach checks and to set balance fields.
	let insertedUsage = null;
	try {
		insertedUsage = await new Usage({
			merchant_id: mId,
			merchant_name: order?.merchant_name,
			trans_id: order?.trans_id || order?.transaction_id,
			paymentMode: usageQuery.paymentMode,
			frequency: rule.frequency,
			windowStart: window.windowStart,
			windowEnd: window.windowEnd,
			amountUsed: amount,
			txnCountUsed: 1,
			amount: amount,
			count: 1,
			createdAt: new Date(),
			updatedAt: new Date()
		}).save();
	} catch (err) {
		//console.error('Failed to insert payment ledger row:', err);
		// attempt to revert cumulative counters on failure
		try {
			await LimitConfig.findOneAndUpdate(
				{ _id: rule._id, merchant_id: mId, paymentMode: pm || rule.paymentMode, frequency: rule.frequency },
				{ $inc: { amountUsed: -amount, txnCountUsed: -1 } }
			);
		} catch (revertErr) {
			//console.error('Failed to revert LimitConfig after insert failure:', revertErr);
		}
		return { status: false, message: 'Failed to record usage', reversed: true };
	}

	// Aggregate total usage for this window (sums of amountUsed and txnCountUsed)
	const agg = await Usage.aggregate([
		{ $match: { merchant_id: mId, paymentMode: usageQuery.paymentMode, frequency: rule.frequency, windowStart: window.windowStart } },
		{ $group: { _id: null, amountUsed: { $sum: '$amountUsed' }, txnCountUsed: { $sum: '$txnCountUsed' } } }
	]).exec();
	const totalUsed = (agg && agg[0]) ? agg[0] : { amountUsed: 0, txnCountUsed: 0 };

	// Update balance fields on the inserted row
	try {
		await Usage.updateOne({ _id: insertedUsage._id }, { $set: { balanceAmount: (rule.maxAmount || 0) - (totalUsed.amountUsed || 0), balanceCount: (rule.maxTxnCount || 0) - (totalUsed.txnCountUsed || 0), updatedAt: new Date() } });
	} catch (err) {
		//console.error('Failed to update balance fields on inserted usage row:', err);
	}

	//console.log(`After consuming limit for merchant ${mId}: window amountUsed=${totalUsed.amountUsed}, txnCountUsed=${totalUsed.txnCountUsed}`);
	//console.log(`Rule limits: maxAmount=${rule.maxAmount}, maxTxnCount=${rule.maxTxnCount}`);

	// Expose `usage` variable for downstream logic (use aggregated totals)
	const usage = {
		amountUsed: totalUsed.amountUsed || 0,
		txnCountUsed: totalUsed.txnCountUsed || 0,
		_inserted: insertedUsage
	};

	// Update the load_money document with cumulative usage
	try {
		const updatedRule = await LimitConfig.findOneAndUpdate(
			{
				_id: rule._id,
				merchant_id: mId,
				paymentMode: pm || rule.paymentMode,
				frequency: rule.frequency
			},
			{
				$inc: {
					amountUsed: amount,
					txnCountUsed: 1
				}
			},
			{ new: true }
		);
		//console.log(`Updated load_money cumulative usage for merchant ${merchant_id}`);

		// Check if cumulative limits are reached and update status to LIMIT_EXCEEDED
		if (updatedRule && rule.frequency !== "NONE") {
			const amountLimitReached = updatedRule.amount && updatedRule.amountUsed >= updatedRule.amount;
			const countLimitReached = updatedRule.count && updatedRule.txnCountUsed >= updatedRule.count;
			//console.log(`Checking cumulative limits for merchant ${merchant_id}: amountUsed=${updatedRule.amountUsed}/${updatedRule.amount}, txnCountUsed=${updatedRule.txnCountUsed}/${updatedRule.count}`);

			if (amountLimitReached || countLimitReached) {
				await LimitConfig.findByIdAndUpdate(updatedRule._id, {
					$set: { status: "LIMIT_EXCEEDED" }
				});
				//console.log(`${rule.frequency} frequency: Cumulative limit exhausted, status set to LIMIT_EXCEEDED`);
			}
		}
	} catch (err) {
		//console.error("Failed to update load_money cumulative usage:", err);
	}

	const checkBreaches = (u) => {
		const breaches = [];
		if (u.amountUsed > rule.maxAmount) breaches.push("Merchant transaction amount limit");
		if (u.txnCountUsed > rule.maxTxnCount) breaches.push("Merchant transaction count limit");
		return breaches;
	};

	let breaches = checkBreaches(usage);
	if (breaches.length) {
		try {
			// Remove the inserted per-transaction usage row (if present)
			if (insertedUsage && insertedUsage._id) {
				await Usage.deleteOne({ _id: insertedUsage._id });
			} else {
				// fallback: try to remove by matching trans_id if provided
				if (order?.trans_id) {
					await Usage.deleteMany({ trans_id: order.trans_id, windowStart: usageQuery.windowStart });
				}
			}

			// Revert load_money cumulative usage
			await LimitConfig.findOneAndUpdate(
				{
					_id: rule._id,
					merchant_id: mId,
					paymentMode: pm || rule.paymentMode,
					frequency: rule.frequency
				},
				{
					$inc: {
						amountUsed: -amount,
						txnCountUsed: -1
					}
				}
			);

			//console.log(`Reverted consumption for merchant ${merchant_id} due to breach.`);
		} catch (revertErr) {
			//console.error("Failed to revert consumption after breach:", revertErr);
		}

		const message = breaches.length === 1
			? `${breaches[0]} exceeded`
			: `${breaches.join(" and ")} exceeded`;
		try {
			await payout_order_model.findOneAndUpdate(
				{ trans_id: order?.trans_id || order?.transaction_id },
				{
					$set: {
						trans_id: order?.trans_id || order?.transaction_id,
						status: "FAIL",
						message: "Merchant amount limit exceeded",
						merchant_id: order?.merchant?.id || merchant_id,
						amount,
						paymentMode: paymentMode || order?.paymentMode || order?.transferDetails?.mode,
						updatedAt: new Date()
					},
					$setOnInsert: { createdAt: new Date() }
				},
				{ upsert: true }
			);
		} catch (err) {
			//console.error("Failed to update payout order status:", err);
		}
		return { status: false, message, reversed: true };
	}

	// Usage is already tracked by findOneAndUpdate above, no need to create duplicate entry
	// 	//console.log(`Successfully tracked usage for merchant ${merchant_id}:`, {
	// 	amountUsed: usage.amountUsed,
	// 		txnCountUsed: usage.txnCountUsed,
	// 			balanceAmount: (rule.maxAmount || 0) - (usage.amountUsed || 0),
	// 				balanceCount: (rule.maxTxnCount || 0) - (usage.txnCountUsed || 0)
	// });

	// if an external operation is provided, run it and rollback on error
	if (typeof execute === "function") {
		try {
			await execute(usage);
		} catch (err) {
			//console.error("Execute function failed, reverting consumption:", err);
			try {
				// Revert payment_ledger usage
				if (insertedUsage && insertedUsage._id) {
					await Usage.deleteOne({ _id: insertedUsage._id });
				} else {
					if (order?.trans_id) {
						await Usage.deleteMany({ trans_id: order.trans_id, windowStart: usageQuery.windowStart });
					}
				}

				// Revert load_money cumulative usage
				await LimitConfig.findOneAndUpdate(
					{
						_id: rule._id,
						merchant_id: mId,
						paymentMode: pm || rule.paymentMode,
						frequency: rule.frequency
					},
					{
						$inc: {
							amountUsed: -amount,
							txnCountUsed: -1
						}
					}
				);

				//console.log(`Reverted consumption for merchant ${merchant_id} after execute error.`);
			} catch (revertErr) {
				//console.error("Failed to revert consumption after execute error:", revertErr);
			}
			return { status: false, message: err.message || "Execution error", reversed: true };
		}
	}
	return { status: true, usage };
}



module.exports = {
	getActiveLimit,
	getRemainingBalance,
	consumeLimit
};
