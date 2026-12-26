module.exports.from_list = [
	{
		from: 'alerts@yesbank.in',
		subject: 'YES BANK - Credit Alert',
		bank: 'yes_bank',
	},
];

module.exports.imap_bank_list = {
	yes_bank: yes_bank,
};

function yes_bank(parsed, is_cronjob, order_data) {
	const { html } = parsed;
	// Validate required substrings exist before parsing
	if (
		html.indexOf('INR') === -1 ||
		html.indexOf('has been credited') === -1 ||
		html.indexOf(' UPI/') === -1 ||
		html.indexOf('account of') === -1
	) {
		return null;
	}

	let amount = html.substring(html.indexOf('INR') + 4, html.indexOf('has been credited'));
	amount = Number(amount.replace(',', '')) * 100;

	const account_str = html.substring(html.indexOf(' UPI/'), html.indexOf('.', html.indexOf('account of')));
	const data = account_str.split('/');
	if (data.length < 5) {
		return null;
	}
	if (!is_cronjob && data[4] == order_data.trans_id) {
		return { amount, trans_id: data[4], account_str };
	}
	if (is_cronjob) {
		return { amount, trans_id: data[4], account_str };
	}
	return null;
}
