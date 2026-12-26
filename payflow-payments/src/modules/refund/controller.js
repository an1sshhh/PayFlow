const refundService = require('./service');

exports.raiseRefund = async (req, res) => {
	try {
		const { transactions } = req.body || {};
		if (!Array.isArray(transactions) || transactions.length === 0) {
			return res.status(400).json({ status: false, message: 'transactions[] required' });
		}
		const result = await refundService.processRefund(transactions);
		res.json(result);
	} catch (err) {
		res.status(500).json({ status: false, message: 'Internal error', error: err.message });
	}
};
