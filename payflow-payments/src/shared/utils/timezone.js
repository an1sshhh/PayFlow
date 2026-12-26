const Merchant = require('../../database/models/merchant');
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

		// Get the time directly in the target timezone
		const formatter = new Intl.DateTimeFormat('en-CA', {
			timeZone: timezone,
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
			hour: '2-digit',
			minute: '2-digit',
			second: '2-digit',
			hour12: false,
		});

		const formattedTime = formatter.format(now).replace(',', '');

		// Get timezone offset for reference
		const offsetFormatter = new Intl.DateTimeFormat('en-US', {
			timeZone: timezone,
			timeZoneName: 'shortOffset',
		});
		const parts = offsetFormatter.format(now).split(' ');
		const tzName = parts.pop();

		// Parse offset for reference (optional)
		const match = /GMT([+-])(\d{1,2}):?(\d{2})?/.exec(tzName);
		let utcOffset = 0;
		if (match) {
			const sign = match[1] === '-' ? -1 : 1;
			const hours = parseInt(match[2], 10);
			const minutes = parseInt(match[3] || '0', 10);
			utcOffset = (hours * 60 + minutes) * sign;
		}

		return {
			timezone,
			utcOffset,
			formattedTime,
			// Create adjusted time object from the formatted string
			adjustedTime: new Date(formattedTime.replace(' ', 'T') + 'Z'),
		};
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
