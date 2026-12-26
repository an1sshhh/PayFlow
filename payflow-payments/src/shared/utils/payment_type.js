module.exports.payment_type = (payment_type) => {
	switch (payment_type) {
		case 'DC':
			return 'DC';
		case 'CC':
			return 'CC';
		case 'UPI':
			return 'UPI';
		case 'NETBANKING':
			return 'NB';
		case 'WL':
			return 'WL';
		case 'NeuCoins':
			return 'NeuCoins';
		default:
			break;
	}
};
