const Acquirer = require('../../database/models/acquirer.js');

const GetTest = async (req, res) => {
	const acquirer = await Acquirer.findOne({ code: 'TESTSEAMLESS' });

	res.status(200).json({
		status: 'success',
		data: {
			acquirer,
		},
	});
};

module.exports = { GetTest };
