const Merchant = require('../models/merchant');
async function getMerchantTimezone(merchant_id) {
	try {
		const merchant = await Merchant.findById(merchant_id, 'timezone').lean();
		return merchant?.timezone || 'Asia/Kolkata';
	} catch (err) {
		console.error('Error fetching merchant timezone:', err);
		return 'Asia/Kolkata';
	}
}

async function getTimezoneAdjustedTime(merchant_id) {
	try {
		const timezone = await getMerchantTimezone(merchant_id);
		const now = new Date();

		const parts = new Intl.DateTimeFormat('en-US', {
			timeZone: timezone,
			timeZoneName: 'shortOffset',
		})
			.format(now)
			.split(' ');
		const tzName = parts.pop();

		const match = /GMT([+-])(\d{2}):(\d{2})/.exec(tzName);
		let utcOffset = 0;
		if (match) {
			const sign = match[1] === '-' ? -1 : 1;
			const hours = parseInt(match[2], 10);
			const minutes = parseInt(match[3], 10);
			utcOffset = (hours * 60 + minutes) * sign;
		}

		const adjustedTime = new Date(now.getTime() + utcOffset * 60000);

		const formattedTime = adjustedTime.toISOString().slice(0, 19).replace('T', ' ');

		return { timezone, utcOffset, adjustedTime, formattedTime };
	} catch (err) {
		console.error('Error calculating timezone adjusted time:', err);

		const utcOffset = 5 * 60 + 30;
		const adjustedTime = new Date(Date.now() + utcOffset * 60000);
		const formattedTime = adjustedTime.toISOString().slice(0, 19).replace('T', ' ');

		return {
			timezone: 'Asia/Kolkata',
			utcOffset,
			adjustedTime,
			formattedTime,
		};
	}
}

module.exports = {
	getMerchantTimezone,
	getTimezoneAdjustedTime,
};
