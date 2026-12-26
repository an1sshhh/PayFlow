const mongoose = require('mongoose');

const order_model = require('./order.js');

const balksmsSchema = new mongoose.Schema(
	{
		smsid: { type: String },
		sender: { type: String },
		message: { type: String, unique: true },
		status: { type: String },
	},
	{ timestamps: true }
);

balksmsSchema.pre('save', async function (next) {
	if (this.message.includes(' is credited to A/C No.')) {
		let amount = this.message.substring(4, this.message.indexOf(' is credited'));
		amount = amount.replace(/,/g, '');
		amount = Number.parseInt(amount) * 100;
		let accountstr = this.message.substring(this.message.indexOf(' - UPI/'), this.message.indexOf('.Tot avbl bal-'));
		let datas = accountstr.split('/');

		const order_data = await order_model.findOne(
			{
				trans_id: datas[4].replace(/\s/g, ''),
				amount: amount,
			},
			{
				status: 1,
			}
		);
		if (order_data) {
			if (order_data.status == 'PENDING' || order_data.status == 'INPROGRESS' || order_data.status == 'DROPED') {
				await order_model.updateOne(
					{
						trans_id: datas[4].replace(' ', ''),
						amount: amount,
						$or: [
							{
								status: 'PENDING',
							},
							{
								status: 'INPROGRESS',
							},
						],
					},
					{
						status: 'CAPTURED',
						supplier_message: accountstr,
					}
				);
				// we've to implement our app loger
				// order_controler.webhhokcall(order_data._id);
				this.status = 'CAPTURED';
				next();
			} else {
				this.status = order_data.status;
				next();
			}
		} else {
			this.status = 'FAILED';
			next();
		}
	} else if (this.message.includes('UPI TCC DTD:') || this.message.includes('UPI Ref No.')) {
		this.status = 'FAILED';
		next();
	} else { //NOSONAR
		this.status = 'FAILED';
		next();
	}
});
balksmsSchema.index({ createdAt: 1 }, { expireAfterSeconds: 1296000 });
// balksmsSchema.index( { "smsid": 1,"sender":1,"message":1 }, { unique: true } )
module.exports = mongoose.model('bulksms', balksmsSchema);
