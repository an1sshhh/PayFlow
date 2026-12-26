const {
	createOrderService,
	processOrderService,
	captureOrderService,
	checkoutService,
	checkoutOrderService,
	paymentConfirmationService,
	statusCheck1Service,
} = require('./service');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js'); // same enum you used in payout

const createOrder = async (req, res) => {
	try {
		const result = await createOrderService(req);
		res.send(result);
	} catch (err) {
		console.error('Error in createOrder:', err);
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const processOrder = async (req, res) => {
	try {
		const result = await processOrderService(req);
		res.send(result);
	} catch (err) {
		console.error('Error in processOrder:', err);
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const captureOrder = async (req, res) => {
	try {
		await captureOrderService(req, res);
	} catch (err) {
		console.error('Error in captureOrder:', err);
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).render('core/errorpage');
	}
};

const checkout = async (req, res) => {
	try {
		await checkoutService(req, res);
	} catch (err) {
		console.error('Error in checkout:', err);
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const checkoutOrder = async (req, res) => {
	try {
		await checkoutOrderService(req, res);
	} catch (err) {
		console.error('Error in checkoutOrder:', err);
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const paymentConfirmation = async (req, res) => {
	try {
		await paymentConfirmationService(req, res);
	} catch (err) {
		console.error('Error in paymentConfirmation:', err);
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const statusCheck1 = async (req, res) => {
	try {
		const result = await statusCheck1Service(req);
		res.send(result);
	} catch (err) {
		console.error('Error in statusCheck1:', err);
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

module.exports = {
	createOrder,
	processOrder,
	captureOrder,
	checkout,
	checkoutOrder,
	paymentConfirmation,
	statusCheck1,
};
