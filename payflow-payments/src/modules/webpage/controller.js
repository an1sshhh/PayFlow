const GetWebPage = (req, res) => {
	const product = {
		id: 111,
		name: 'Wireless Mouse',
		price: 1299,
		inStock: true,
	};

	res.render('product', { product });
};

module.exports = { GetWebPage };
