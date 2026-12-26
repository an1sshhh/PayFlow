const order_model = require('../../database/models/order');
const restrictupi = require('../../database/models/restrictUpi');

module.exports = async (req, res, next) => {
	if (req.body.payment_method_details?.type === 'UPI' && req.body.payment_method_details?.upi?.vpa) {
		const restrictupi_data = await restrictupi.findOne({
			value: req.body.payment_method_details.upi.vpa,
		});
		if (restrictupi_data) {
			const order_model_data = await order_model.findById(req.body.payment_token, {
				fail_url: 1,
			});
			if (order_model_data) {
				await order_model.updateOne(
					{
						_id: req.body.payment_token,
					},
					{
						status: 'FAIL',
						message: 'VPA Restricted',
						supplier_message: 'VPA Restricted',
					}
				);
				console.dblog('Restricted VPA request', {
					body: req.body,
					header: req.headers,
				});
				res.status(401);
				res.send({
					status: false,
					message: 'Access Restricted',
					failed_url: order_model_data.fail_url,
				});
			} else {
				next();
			}
		} else {
			next();
		}
	} else {
		next();
	}
};
