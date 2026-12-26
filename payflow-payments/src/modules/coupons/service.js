const mongoose = require('mongoose');

const coupon = require('../../database/models/coupons');
const customer = require('../../database/models/customer');

const timezone = 'Asia/Kolkata';

function getISTDate(date, type) {
	const d = date ? new Date(date) : new Date();
	const options = { timeZone: timezone, hour12: false };
	const dateString = d.toLocaleString('en-US', options);
	const istDate = new Date(dateString);

	if (type === 'start') {
		istDate.setHours(0, 0, 0, 0);
	} else if (type === 'end') {
		istDate.setHours(23, 59, 59, 999);
	}
	return istDate;
}

async function getCouponService(req) {
	const cust_id = req.body.authcode;
	let { startfrom, endon } = req.query;

	startfrom = getISTDate(startfrom, 'start');
	endon = getISTDate(endon, 'end');

	const customer_data = await customer.findOne({ _id: mongoose.Types.ObjectId(cust_id) }, { email: 1, phone: 1 });

	if (!customer_data) {
		return [{ msg: 'Customer Not Found' }];
	}

	const result = await coupon.aggregate([
		{
			$match: {
				startfrom: { $gte: startfrom },
				endon: { $lte: endon },
				$or: [
					{ taget_audience: { $elemMatch: { emailId: customer_data.email } } },
					{ taget_audience: { $elemMatch: { contact: customer_data.phone } } },
				],
			},
		},
		{
			$project: {
				code: 1,
				offer_desc: 1,
				terms: 1,
				startfrom: 1,
				endon: 1,
				outcome: 1,
				status: 1,
				amount_threshold: 1,
			},
		},
	]);

	if (!result.length) {
		return [{ msg: 'No Data Found' }];
	}
	return result;
}

module.exports = { getCouponService };
