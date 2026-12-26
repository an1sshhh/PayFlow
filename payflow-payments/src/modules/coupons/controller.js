const { getCouponService } = require('./service.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');

module.exports.getCoupon = async function (req, res, next) {
	try {
		const data = await getCouponService(req);
		// If the service returns an error message, treat as not found
		if (Array.isArray(data) && data[0]?.msg === 'Customer Not Found') {
			return res.status(HttpStatus.NOT_FOUND).send({ data });
		}
		if (Array.isArray(data) && data[0]?.msg === 'No Data Found') {
			return res.status(HttpStatus.NO_CONTENT).send({ data });
		}
		res.status(HttpStatus.OK).send({ data });
	} catch (err) {
		console.error('Error in getCoupon:', err);
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ data: [{ msg: 'Internal Server Error' }] });
	}
};
