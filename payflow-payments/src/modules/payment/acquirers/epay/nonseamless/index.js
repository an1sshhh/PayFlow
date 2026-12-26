const crypto = require('crypto');

const { appUrl } = require('../../../../../config.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { FAILURE_SOURCES, FAILURE_STEPS, normalizeFailure, toStatusFailureFields } = require('../../../failureClassifier.js');
const { viewTypes } = require('../../../types.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

// EPAY statuses that indicate the payment completed successfully.
const EPAY_SUCCESS_STATUSES = ['TXN_SUCCESS', 'CHARGED'];
// EPAY statuses that indicate the payment is still in flight.
const EPAY_PENDING_STATUSES = ['TXN_PENDING', 'PENDING'];

/**
 * True when an EPAY status is a terminal failure — mirrors the webhook status
 * mapping below (anything that is neither success nor pending maps to FAIL).
 * @param {string} status - EPAY transaction status
 * @returns {boolean}
 */
function isEpayFailureStatus(status) {
	return !EPAY_SUCCESS_STATUSES.includes(status) && !EPAY_PENDING_STATUSES.includes(status);
}

/**
 * Builds the partial failure input (source/code/message/step) for a failed
 * EPAY transaction. EPAY's codes are proprietary (not ISO 8583), so the human
 * `remark` is always passed explicitly as the message. Source is USER when
 * EPAY indicates customer cancellation, otherwise ACQUIRER. Step is '3DS'
 * when the failure is authentication/OTP-related, otherwise the provided
 * default.
 * @param {object} result - Decrypted EPAY response ({ status, remark, respCode, ... })
 * @param {string} [defaultStep] - Step to use when the failure is not 3DS-related
 * @returns {{ source: string, code: string|null, message: string, step: string }}
 */
function classifyEpayFailure(result = {}, defaultStep = FAILURE_STEPS.AUTHORIZATION) {
	const code = result.respCode != null ? String(result.respCode) : result.status || null;
	const message = result.remark || `EPAY payment failed (${result.status || 'TXN_FAILURE'})`;
	const isUserCancelled = /cancel/i.test(result.remark || '') || /cancel/i.test(result.status || '');
	const is3dsFailure = /3-?d(s|\s?secure)|authenticat|otp/i.test(result.remark || '');
	return {
		source: isUserCancelled ? FAILURE_SOURCES.USER : FAILURE_SOURCES.ACQUIRER,
		code,
		message,
		step: is3dsFailure ? FAILURE_STEPS.THREE_DS : defaultStep,
	};
}

/**
 * Persists failure classification directly — some createOrder callers do not
 * persist the flat failure_* fields from the return object.
 * @param {string} orderId - Order document _id
 * @param {{ source: string, code: string|null, message: string, step: string }} failureInput - Partial failure details
 */
async function persistCreateOrderFailure(orderId, failureInput) {
	try {
		await Order.updateOne({ _id: orderId }, { failure_reason: normalizeFailure(failureInput) });
	} catch (_dbErr) {
		console.error('Failed to persist EPAY createOrder failure_reason to DB:', _dbErr);
	}
}

class EpayNonSeamlessClient extends IAcquirerClient {

	async reverseHashData(requestPayLoad, key) { //NOSONAR
		let hashString = '';
		let hashData = '';
		const jsonObject = JSON.parse(requestPayLoad);
		try {
			// Sort the keys of the JSON object
			const sortedKeys = Object.keys(jsonObject).sort((a, b) => a.localeCompare(b));
			// Construct a new object with sorted keys
			const sortedRequestBody = {};
			sortedKeys.forEach((key) => {
				sortedRequestBody[key] = jsonObject[key];
			});

			// creating hash string
			for (const key in sortedRequestBody) {
				if (Array.isArray(sortedRequestBody[key])) {
					let detailsData = sortedRequestBody[key];
					for (const data of detailsData) {
						for (const dataKey in data) {
							if (data[dataKey]) {
								hashString += `${data[dataKey]}|`;
							}
						}
					}
				} else {
					hashString += `${sortedRequestBody[key]}|`;
				}
			}

			hashString += `${key}`;

			// Creation hash of string
			if (hashString) {
				hashData = crypto.createHash('sha512').update(hashString).digest('hex');
				hashData = hashData.toLowerCase();
			}
		} catch (err) {
			console.log(JSON.stringify(err));
		}

		return hashData;
	}

	async getHashingData(postedData, hashSalt) {
		if (!postedData.mid || !postedData.tid || !postedData.porderid || !postedData.txnamount || !postedData.source) {
			// Some or all required data are missing.
			return false;
		}

		// Sort the keys in ascending order
		const sortedKeys = Object.keys(postedData).sort((a, b) => a.localeCompare(b));

		// Generate the hash string
		let hashString = '';
		for (const key of sortedKeys) {
			hashString += (postedData[key] ? String(postedData[key]) : '') + '|';
		}

		// Append the hashSalt to the hash string
		hashString += hashSalt;

		// Generate the SHA-512 hash
		// const eHash = crypto.createHash('sha512').update(hashString).digest('hex').toLowerCase();
		const eHash = crypto.createHash('sha512').update(Buffer.from(hashString, 'utf8')).digest('hex').toLowerCase();

		return eHash || false;
	}

	async createOrder(reqId, order, merchantInfo, credential) {
		try {
			const postedData = {
				mid: credential.MID,
				tid: credential.TID,
				porderid: order.trans_id,
				txnamount: Number(order.amount).toFixed(2),
				mobile: order.customer_mobile,
				return_url: `${appUrl}/core/payment/response/${order._id}`,
				api_version: credential.API_VERSION,
				source: credential.SOURCE,
			};

			const hashSalt = credential.HASHSALT;
			const hash_value = await this.getHashingData(postedData, hashSalt);

			// Validate hash generation
			if (!hash_value) {
				// EPAY createOrder builds the hosted-page form locally (no acquirer
				// call), so a hash failure is always OUR_END.
				const failureInput = {
					source: FAILURE_SOURCES.OUR_END,
					code: 'HASH_GENERATION_FAILED',
					message: 'Hash generation failed: missing or invalid required data.',
					step: FAILURE_STEPS.CREATE_ORDER,
				};
				await persistCreateOrderFailure(order._id, failureInput);
				return {
					success: false,
					message: 'Hash generation failed: missing or invalid required data.',
					render_type: viewTypes.RENDER,
					render_data: {
						view_name: 'error',
						action_url: '',
						form_fields: {},
						method: 'GET',
						errormsg: 'Create Order Failed: Hash generation error',
					},
					...toStatusFailureFields(failureInput),
				};
			}

			// Generate hash value
			postedData.hash = hash_value;

			return {
				success: true,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'process_nonseamless_form_epay',
					action_url: credential.BASE_URL,
					form_fields: postedData,
					method: 'POST',
				},
				acquirer_type: AcqName.epay + '_' + Type.nonseamless,
			};
		} catch (error) {
			console.log('--EPAY error :', error);
			const message = error.response?.data?.message || error.message || 'Unknown error with EPAY';
			const acquirerDown = error.isAxiosError && !error.response;

			// createOrder never calls the acquirer (form is built locally), so any
			// exception here is OUR_END.
			const failureInput = {
				source: FAILURE_SOURCES.OUR_END,
				code: String(error.response?.status || 'CREATE_ORDER_EXCEPTION'),
				message,
				step: FAILURE_STEPS.CREATE_ORDER,
			};
			await persistCreateOrderFailure(order._id, failureInput);

			return {
				success: false,
				message,
				acquirer_down: acquirerDown || true,
				render_type: viewTypes.RENDER,
				render_data: {
					view_name: 'error',
					action_url: '',
					form_fields: {},
					method: 'GET',
					errormsg: 'Create Order Failed',
				},
				...toStatusFailureFields(failureInput),
			};
		}
	}

	async statusCheck(reqId, order, credential) {
		try {
			const data = {
				MID: credential.MID,
				TID: credential.TID,
				EREFNO: '',
				SOURCE: credential.SOURCE,
				TXNID: '',
				PORDERID: order.trans_id,
			};
			const password = credential.ENC_DEC_KEY;
			const plaintext = JSON.stringify(data);

			// ——— Encrypt with random 8-byte salt, prepend "Salted__"+salt ———
			const salt = crypto.randomBytes(8);
			const { key, iv } = evpBytesToKey(password, salt, 32, 16);
			const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);  //NOSONAR
			const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
			const opensslPayload = Buffer.concat([Buffer.from('Salted__'), salt, encrypted]);
			const getEncryptData = opensslPayload.toString('base64');

			const response = await axios.post(
				credential.API_URL,
				{ data: getEncryptData },
				{
					headers: {
						userId: credential.USERID,
						password: credential.PASSWORD,
						'Content-Type': 'application/json',
					},
					metadata: { reqId: reqId, order, name: AcqName.epay, type: Type.nonseamless, steps: Steps.statusCheck },
				}
			);

			// ——— Decrypt the OpenSSL-formatted response ———
			const input = Buffer.from(response.data.data, 'base64');
			// header "Salted__" is first 8 bytes
			const saltResp = input.subarray(8, 16);
			const { key: key2, iv: iv2 } = evpBytesToKey(password, saltResp, 32, 16);
			const decipher = crypto.createDecipheriv('aes-256-cbc', key2, iv2);
			const decrypted = Buffer.concat([decipher.update(input.subarray(16)), decipher.final()]).toString('utf8');
			const getDecryptData = JSON.parse(decrypted);

			// ——— persist if success ———
			if (getDecryptData.status === 'TXN_SUCCESS') {
				await Order.updateOne(
					{ _id: order._id },
					{ acquirer_transaction_id: getDecryptData.walletRedemptionTxnId || '' }
				);
			}

			// Acquirer-wise failure classification: only for terminal failure
			// statuses (anything that is neither success nor pending — same rule as
			// the webhook mapping). Success/pending never produce failure_* fields,
			// so the generic clear-on-success in the persistence layer keeps working.
			let failureDetails = {};
			if (getDecryptData.status && isEpayFailureStatus(getDecryptData.status)) {
				failureDetails = toStatusFailureFields(classifyEpayFailure(getDecryptData));
			}

			return {
				success: true,
				data: {
					status_code: getDecryptData.status,
					payment_ref: order._id,
					payment_type: getDecryptData.paymentDetails || '',
					payment_id: getDecryptData.walletRedemptionTxnId || '',
					acquirer_transaction_id: getDecryptData.walletRedemptionTxnId || '',
					message: getDecryptData.remark || '',
					raw_response: getDecryptData,
					...failureDetails,
				},
			};
		} catch (error) {
			console.log('EPAY status check error:', error);
			const message = error.response?.data?.message || error.message || 'Unknown error during EPAY status check';
			const acquirerDown = error.isAxiosError && !error.response;
			return {
				success: false,
				message,
				acquirer_down: acquirerDown,
				raw_response: error.response?.data || null,
			};
		}
	}

	async webhook(webhookData) {
		const acquirerName = `${AcqName.epay}_${Type.nonseamless}`;

		try {
			// figure out whether we're in “old” mode (flat req.body) or “new” mode (payload under content.order)
			const acq_flag = webhookData.content?.order ? webhookData.content.order : webhookData;

			// map all the status codes in one go
			let status_code = '';
			if (acq_flag.status === 'TXN_SUCCESS' || acq_flag.status === 'CHARGED') {
				status_code = 'CAPTURED';
			} else if (acq_flag.status === 'TXN_PENDING' || acq_flag.status === 'PENDING') {
				status_code = 'PENDING';
			} else {
				status_code = 'FAIL';
			}

			// look up & update the order
			const lookupId = acq_flag.porderid || acq_flag.order_id;
			const txnId = acq_flag.walletRedemptionTxnId || acq_flag.id || '';
			const amount = acq_flag.txnAmount || acq_flag.amount || '';

			// Acquirer-wise failure classification for failed payments only
			// (additive — status mapping above is unchanged).
			const webhookUpdateSet = {
				status: status_code,
				acquirer_transaction_id: txnId,
			};
			let webhookFailureDetails = {};
			if (status_code === 'FAIL') {
				const failureInput = classifyEpayFailure(acq_flag, FAILURE_STEPS.WEBHOOK);
				webhookUpdateSet.failure_reason = normalizeFailure({
					...failureInput,
					raw: {
						status: acq_flag.status || null,
						remark: acq_flag.remark || null,
					},
				});
				webhookFailureDetails = toStatusFailureFields(failureInput);
			}

			const order = await Order.findOneAndUpdate(
				{ trans_id: lookupId },
				{
					$set: webhookUpdateSet,
				},
				{ new: true, lean: true }
			);

			return {
				status: true,
				order,
				status_code,
				amount,
				transaction_id: lookupId,
				pay_id: txnId,
				req_body: webhookData,
				acqName: acquirerName,
				...webhookFailureDetails,
			};
		} catch (error) {
			console.error('Error in EPAY webhook response:', error);
			return {
				status: false,
				message: 'Error processing EPAY webhook',
				error: error.message || 'Unknown error',
				raw_response: webhookData,
				acqName: acquirerName,
			};
		}
	}

	// ...existing code...
}

// ——— OpenSSL EVP_BytesToKey derivation (MD5) ———
function evpBytesToKey(pass, salt, keyLen, ivLen) {
	let keyIv = Buffer.alloc(0);
	let prev = Buffer.alloc(0);
	while (keyIv.length < keyLen + ivLen) {
		// MD5 is required here for OpenSSL EVP_BytesToKey compatibility.
		// Do NOT change to a stronger hash, or encryption/decryption will break with OpenSSL/EPAY.
		// This is not a security risk in this context.
		const m = crypto.createHash('md5'); // NOSONAR: Required for OpenSSL EVP_BytesToKey compatibility
		m.update(Buffer.concat([prev, Buffer.from(pass, 'utf8'), salt]));
		prev = m.digest();
		keyIv = Buffer.concat([keyIv, prev]);
	}
	return { key: keyIv.subarray(0, keyLen), iv: keyIv.subarray(keyLen, keyLen + ivLen) };
}

module.exports = { EpayNonSeamlessClient };
