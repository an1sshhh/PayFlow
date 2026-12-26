const merchantService = require('./service');

module.exports.merchantDetails = async function (req, res) {
	try {
		const data = await merchantService.getMerchantDetails();
		res.render('core/merchant_list', data);
	} catch (error) {
		console.log('-----error while fetching data from multiple hosts:', error);
		res.status(500).send('Internal Server Error');
	}
};
