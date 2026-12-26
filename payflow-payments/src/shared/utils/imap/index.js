const mongoose = require('mongoose');

const { from_list, imap_bank_list } = require('./utils');
const orders_model = require('../../../database/models/order');

module.exports = async (id, config) => {
	return new Promise((resolve, reject) => {
		try {
			const is_cronjob = id == 'cronjob';
			const order_data = !is_cronjob ? orders_model.findOne({ trans_id: id }) : {};
			let matchQuery = ['UNSEEN'];
			if (!is_cronjob) {
				matchQuery = ['UNSEEN', ['TEXT', id]];
			}

			const IMAPConfig = {
				user: is_cronjob ? config.imap_user : 'vidhanenterprises@outlook.com',
				password: is_cronjob ? config.imap_password : 'Mumbai@123',
				host: is_cronjob ? config.imap_host : 'outlook.office365.com',
				port: is_cronjob ? config.imap_port : 993,
				tls: is_cronjob ? config.imap_tls : true,
			};
			const imap = new Imap(IMAPConfig);
			imap.once('ready', () => {
				imap.openBox('INBOX', false, () => {
					imap.search(matchQuery, async (err, results) => { //NOSONAR
						if (err) {
							return false;
						}
						if (results?.length) {
							const f = imap.fetch(results, { bodies: '' });
							f.on('message', (msg) => {
								msg.on('body', (stream) => {
								});
								msg.once('attributes', (attrs) => {
									const { uid } = attrs;
									imap.addFlags(uid, ['\\Seen'], () => {
									});
								});
							});
							f.once('error', async (ex) => {
								if (!is_cronjob) {
									const response = await order_controller.getStatus(order_data._id);
									if (response.transactionId == id) {
										resolve(response);
									}
								}
								return false;
							});
							f.once('end', async () => {
								imap.end();
								if (is_cronjob) {
									resolve(true);
								}
							});
						} else {
							imap.end();
							if (order_data) {
								const response = await order_controller.getStatus(order_data._id);
								resolve(response);
							} else {
								resolve({
									status: 'NOT_FOUND',
									message: 'Transaction Not Found',
								});
							}
						}
					});
				});
			});

			imap.once('error', async (err) => {
				if (!is_cronjob) {
					const response = await order_controller.getStatus(order_data._id);
					if (response.transactionId == id) {
						resolve(response);
					}
				}
			});
			imap.connect();
		} catch (ex) {
			console.log('IMAP an error occurred', ex);
		}
	});
};
