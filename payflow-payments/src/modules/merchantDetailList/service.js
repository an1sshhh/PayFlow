const axios = require('axios');
const mongoose = require('mongoose');

const config = require('../../config');
const { payment_ledgerSchema } = require('../../database/models/paymentLedger');
const { selfLedgerSchema } = require('../../database/models/selfLedger');
const { SiteConfigSchema } = require('../../database/models/siteConfig');

async function host_total(host_data) {
	let final_amount = 0;
	for (const total of host_data.data) {
		final_amount += total.ballance;
	}
	return final_amount;
}

async function getMultipleHostData(host) {
	try {
		let conn = mongoose.createConnection(host);
		let payment_ledger_model = conn.model('payment_ledger', payment_ledgerSchema);
		let site_config_model = conn.model('sites_config', SiteConfigSchema);
		let self_ledger_model = conn.model('self_ledger', selfLedgerSchema);
		let data = await payment_ledger_model.aggregate([
			{ $sort: { createdAt: -1, _id: -1 } },
			{
				$group: {
					_id: '$merchant_id',
					name: { $first: '$merchant' },
					ballance: { $first: '$ballance' },
				},
			},
		]);
		let selfLedgerData = await self_ledger_model.findOne({}).sort({ _id: -1 });
		let site = await site_config_model.findOne({}, { name: 1, desc: 1 });
		conn.close();
		return { status: true, data, site, selfLedgerData };
	} catch (err) {
		console.log('----error :', err);
		return { status: false };
	}
}

function get_acquirer_balance() {
	return new Promise((resolve, reject) => {
		(async () => {
			try {
				const response = await axios({
					method: 'POST',
					url: config.payout_acquirer_balance.url,
					headers: {
						'x-api-key': config.payout_acquirer_balance.api_key,
						merchantid: config.payout_acquirer_balance.merchantid,
						sec: config.payout_acquirer_balance.sec,
						'Content-Type': 'application/json',
					},
					data: {
						url: config.payout_acquirer_balance.site_url,
						type: 'json',
					},
				});
				resolve({ status: true, parse_response: response.data });
			} catch (error) {
				resolve({ status: false });
			}
		})();
	});
}

async function getMerchantDetails() {
	let merchant_data_array = [];
	for (const host of config.admin_hosts_list) {
		let host_data = await getMultipleHostData(host);
		let merchantTotalBalance = await host_total(host_data);
		host_data.total = merchantTotalBalance;
		if (host_data.site) {
			host_data.site = host_data.site.name;
		}
		merchant_data_array.push(host_data);
	}
	let acquirer_balance = await get_acquirer_balance();
	return {
		acquirer_balance: acquirer_balance.parse_response?.status ? acquirer_balance.parse_response.walletBalance : '',
		merchant_data_array,
		currency: config.currency.symbol,
	};
}

module.exports = {
	getMerchantDetails,
};
