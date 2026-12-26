const payment_links = require('../../database/models/paymentLinks');
module.exports = function statusUpdatePlugin(schema, options) {
	schema.post(['find', 'findOne'], function (docs) { //NOSONAR
		if (docs instanceof Array) {
			for (let doc of docs) {
				if (doc.status) {
					let cur_date = new Date();
					let doc_date = doc.createdAt;
					const days = parseInt((cur_date - doc_date) / (1000 * 60 * 60 * 24));
					const minutes = Math.round((((cur_date - doc_date) % 86400000) % 3600000) / 60000);
					const hours = Math.round(((cur_date - doc_date) % 86400000) % 3600000);
					if (doc.expire_in == 'M' && doc.expire_time != '' && doc.type == 'Q') {
						if (days > 0 && minutes > Number.parseInt(doc.expire_time)) {
							doc.status = false;
						}
					} else {
						doc.status = true;
					}
					if (doc.expire_in == 'H' && doc.expire_time != '' && doc.type == 'Q') {
						if (days > 0 && hours > Number.parseInt(doc.expire_time)) {
							doc.status = false;
						}
					} else {
						doc.status = true;
					}
					if (doc.expire_in == 'D' && doc.expire_time != '' && doc.type == 'Q') {
						if (days > Number.parseInt(doc.expire_time)) {
							doc.status = false;
						}
					} else {
						doc.status = true;
					}
				}
			}
		}
	});
};
