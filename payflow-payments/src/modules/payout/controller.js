const { processPayoutService } = require('./service');
const { createPayoutService } = require('./service');
const { generatePayoutHashService } = require('./service');
const { checkPayoutStatusService } = require('./service');
const { checkMerchantBalanceService } = require('./service');
const { checkLastTransactionsService } = require('./service');
const { createContactService } = require('./service');
const { fetchContactsService } = require('./service');
const { createFundBankAccountService } = require('./service');
const { createFundCardAccountService } = require('./service');
const { createFundVPAaccountService } = require('./service');
const { fetchContactByIDService } = require('./service');
const { fetchAllFundAccountsService } = require('./service');
const { fetchFundAccByIDService } = require('./service');
const { createPayoutVPAaccountService } = require('./service');
const { fetchAllPayoutsService } = require('./service');
const { fetchPayoutByIDService } = require('./service');
const { cancelQueuedPayoutsService } = require('./service');
const { dashhPeAuthorizeService } = require('./service');
const { dashhpeVerifyTokenService } = require('./service');
const { accountGetBalanceService } = require('./service');
const { addBeneficiaryService } = require('./service');
const { getBeneficiaryService } = require('./service');
const { getBeneficiaryIDService } = require('./service');
const { removeBeneficiaryService } = require('./service');
const { checkBeneficiaryStatusService } = require('./service');
const { createCIBRegistrationService } = require('./service');
const { requestAsyncTransferService } = require('./service');
const { getTransferStatusService } = require('./service');
const { upiDetailsService } = require('./service');
const { payoutProcessStatusService } = require('./service');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { createFundBenAaccountService } = require('./service');
const { encryptionPayoutDataService } = require('./service');
const { decryptionPayoutDataService } = require('./service');
const { extractIp, enrichLogWithOrder } = require('../../shared/utils/index.js');
const { logType } = require('../../shared/loggers/types.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');

const createPayout = async (req, res, next) => {
	try {
		const reqId = req.requestId;
		const ip = extractIp(req);
		const result = await createPayoutService({ data: req.body, ip, host: req.headers.host, reqId, headers: req.headers });
		const { order, ...otherData } = result;
		if (!result?.response?.status) {
			await enrichLogWithOrder(order, res, req.body, otherData, result.stepStatus, logType.error);
			if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest('Failed to create payment intent', result.response);
			} else if (result.statusCode === HttpStatus.NOT_FOUND) {
				throw ApiError.notFound('Order not found for payment intent', result.response);
			} else if (result.statusCode === HttpStatus.INTERNAL_SERVER_ERROR) {
				throw ApiError.internal('Internal server error while creating payment intent', result.response);
			} else if (result.statusCode === HttpStatus.UNAUTHORIZED) {
				throw ApiError.unauthorized('Unauthorized access to create payment intent', result.response);
			} else if (result.statusCode === HttpStatus.CONFLICT) {
				throw ApiError.conflict('Order created with same merchant order token. Duplicate Request', result.response);
			} else if (result.statusCode === HttpStatus.NOT_ACCEPTABLE) {
				throw ApiError.notAcceptable(
					'Order created with same merchant order token. Duplicate Request',
					result.response
				);
			}
			else if (result.statusCode === 400) {
				throw ApiError.notFound('Beneficiary Not Found', result.response);
			}
			throw ApiError.internal('Failed to create payment intent', result.response);
		} else {
			await enrichLogWithOrder(order, res, undefined, undefined, result.stepStatus);
			ApiResponse.success(res, result.response, 'Order created');
		}
	} catch (error) {
		next(error);
	}
};

const processPayout = async (req, res) => {
	try {
		const result = await processPayoutService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const checkPayoutStatus = async (req, res, next) => {
	try {
		const reqId = req.query.reqId || req.requestId;
		const { identifier, verifySupplier } = req.body;

		const result = await checkPayoutStatusService(req, reqId);
		const { order, ...otherData } = result;
		if (!result?.response?.status) {
			await enrichLogWithOrder(order, res, req.body, otherData, result.stepStatus, logType.error);
			if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest(result.message, result.data);
			} else if (result.statusCode === HttpStatus.NOT_FOUND) {
				throw ApiError.notFound(result.message, result.data);
			} else {
				throw ApiError.internal('An unexpected error occurred while checking payment status', result.data);
			}
		} else {
			await enrichLogWithOrder(order, res, undefined, undefined, result.stepStatus);
			return ApiResponse.success(res, result, 'Status Check successful');
		}
	} catch (error) {
		next(error);
	}
};

const checkMerchantBalance = async (req, res) => {
	try {
		const result = await checkMerchantBalanceService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const checkLastTransactions = async (req, res) => {
	try {
		const result = await checkLastTransactionsService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const createContact = async (req, res) => {
	try {
		const result = await createContactService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const fetchContacts = async (req, res) => {
	try {
		const result = await fetchContactsService();
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const fetchContactByID = async (req, res) => {
	try {
		const result = await fetchContactByIDService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const createFundBankAccount = async (req, res) => {
	try {
		const result = await createFundBankAccountService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const createFundCardAccount = async (req, res) => {
	try {
		const result = await createFundCardAccountService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const createFundVPAaccount = async (req, res) => {
	try {
		const result = await createFundVPAaccountService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const fetchAllFundAccounts = async (req, res) => {
	try {
		const result = await fetchAllFundAccountsService();
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const fetchFundAccByID = async (req, res) => {
	try {
		const result = await fetchFundAccByIDService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const createPayoutVPAaccount = async (req, res) => {
	try {
		const result = await createPayoutVPAaccountService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const fetchAllPayouts = async (req, res) => {
	try {
		const result = await fetchAllPayoutsService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const fetchPayoutByID = async (req, res) => {
	try {
		const result = await fetchPayoutByIDService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const cancelQueuedPayouts = async (req, res) => {
	try {
		const result = await cancelQueuedPayoutsService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const dashhPeAuthorize = async (req, res) => {
	try {
		const result = await dashhPeAuthorizeService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const dashhpeVerifyToken = async (req, res) => {
	try {
		const result = await dashhpeVerifyTokenService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const accountGetBalance = async (req, res) => {
	try {
		const result = await accountGetBalanceService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const addBeneficiary = async (req, res) => {
	try {
		const result = await addBeneficiaryService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const getBeneficiary = async (req, res) => {
	try {
		const result = await getBeneficiaryService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const getBeneficiaryID = async (req, res) => {
	try {
		const result = await getBeneficiaryIDService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const removeBeneficiary = async (req, res) => {
	try {
		const result = await removeBeneficiaryService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const checkBeneficiaryStatus = async (req, res) => {
	try {
		const result = await checkBeneficiaryStatusService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const requestAsyncTransfer = async (req, res) => {
	try {
		const result = await requestAsyncTransferService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const getTransferStatus = async (req, res) => {
	try {
		const result = await getTransferStatusService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const upiDetails = async (req, res) => {
	try {
		const result = await upiDetailsService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const payoutProcessStatus = async (req, res) => {
	try {
		const result = await payoutProcessStatusService(req);
		res.json(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ status: false, message: 'Internal Server Error' });
	}
};

const createBeneficiaryAccount = async (req, res) => {
	try {
		const result = await createFundBenAaccountService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const cibRegister = async (req, res) => {
	try {
		const result = await createCIBRegistrationService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const encryptionPayoutData = async (req, res) => {
	try {
		const result = await encryptionPayoutDataService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
}

const decryptionPayoutData = async (req, res) => {
	try {
		const result = await decryptionPayoutDataService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

const generatePayoutHash = async (req, res) => {
	try {
		const result = await generatePayoutHashService(req);
		res.send(result);
	} catch (err) {
		res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ status: false, message: 'Internal Server Error' });
	}
};

module.exports = {
	decryptionPayoutData,
	encryptionPayoutData,
	generatePayoutHash,
	createPayout,
	processPayout,
	checkPayoutStatus,
	checkMerchantBalance,
	checkLastTransactions,
	createContact,
	fetchContacts,
	fetchContactByID,
	createFundBankAccount,
	createFundCardAccount,
	createFundVPAaccount,
	fetchAllFundAccounts,
	fetchFundAccByID,
	createPayoutVPAaccount,
	fetchAllPayouts,
	fetchPayoutByID,
	cancelQueuedPayouts,
	dashhPeAuthorize,
	dashhpeVerifyToken,
	accountGetBalance,
	addBeneficiary,
	getBeneficiary,
	getBeneficiaryID,
	removeBeneficiary,
	requestAsyncTransfer,
	getTransferStatus,
	upiDetails,
	payoutProcessStatus,
	createBeneficiaryAccount,
	checkBeneficiaryStatus,
	cibRegister,
};
