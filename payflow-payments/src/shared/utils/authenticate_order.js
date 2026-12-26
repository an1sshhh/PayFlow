const merchants = require('../../database/models/merchant');
const order_model = require('../../database/models/order');
module.exports = async (req, res, next) => {
	const checkmerchant = await merchants.findOne(
		{ mid: req.headers.mid, password: req.headers.password, status: 'A' },
		{ name: 1, is_qr_code: 1, services: 1, is_bank_transfer: 1, min_bank_transfer_amt: 1 }
	); //Check merchant validations
	if (checkmerchant) {
		const order = await order_model.findOne({
			'merchant.id': checkmerchant._id,
			merchant_order_token: req.body.merchant_order_token,
		}); //Find duplicate order
		if (order) {
			console.log('Duplicate order', { body: req.body, header: req.headers });
			res.status(406);
			res.send({ status: false, message: 'Duplicate request' });
		} else {
			//check if the request has only bank transfer option on and the order amount is not less that min. bank transfer amt
			// if(checkmerchant.services && checkmerchant.services.creditcards && heckmerchant.services && heckmerchant.services.debitcards){

			if (!Number.isInteger(req.body.amount)) {
				console.log('Invalid Request, Amount should be in integer', { body: req.body, header: req.headers });
				res.status(406);
				res.send({ status: false, message: 'Invalid Request, Amount should be in integer' });
				return;
			}
			if (
				!checkmerchant.services.creditcards.selected &&
				!checkmerchant.services.debitcards.selected &&
				!checkmerchant.services.upis.selected &&
				!checkmerchant.services.wallets.selected &&
				!checkmerchant.services.banks.selected &&
				!checkmerchant.is_qr_code &&
				checkmerchant.is_bank_transfer &&
				req.body.amount / 100 < checkmerchant.min_bank_transfer_amt
			) {
				console.log('Invalid Request', { body: req.body, header: req.headers });
				res.status(406);
				res.send({
					status: false,
					message: 'Invalid Request, Amount should be more than ' + checkmerchant.min_bank_transfer_amt + ' amount',
				});
			} else {
				req.body['merchant'] = {
					id: checkmerchant._id,
					name: checkmerchant.name,
				};
				next();
			}
		}
	} else {
		console.log('Unauthorized request', { body: req.body, header: req.headers });
		res.status(401);
		res.send({ status: false, message: 'Unauthorized request' });
	}
};
module.exports.merchant = async (req, res, next) => {
	const checkmerchant = await merchants.findOne(
		{ mid: req.headers.mid, password: req.headers.password, status: 'A' },
		{ name: 1 }
	); //Check merchant validations
	if (checkmerchant) {
		req.body['merchant'] = {
			id: checkmerchant._id,
			name: checkmerchant.name,
		};
		next();
	} else {
		console.log('Unauthorized request', { body: req.body, header: req.headers });
		res.status(401);
		res.send({ status: false, message: 'Unauthorized request' });
	}
};
