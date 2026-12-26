/**
 * @fileoverview NI Wrapper Service - Business logic for XLS Rewards API integration
 * @module NiWrapper/Service
 */

const crypto = require('crypto');

const jwt = require('jsonwebtoken');

const config = require('../../config.js');
const BalanceApi = require('../../database/models/balanceApi.js');
const Merchant = require('../../database/models/merchant.js');
const axios = require('../../shared/axios/axiosLogger.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { StepStatus } = require('../../types/stepStatus.js');

// Store active token refresh timers per merchant
const tokenRefreshTimers = new Map();

/**
 * Order stub for the log lines of the XLS / NI flows.
 *
 * The redeem and cancel services run for the merchant-facing endpoints, where no order is known,
 * and for the ENBD acquirer client in the middle of a payment, where it is. When the caller hands
 * the order over, its txn id and merchant order token ride along, so these lines can be found by
 * either id. Without an order the stub identifies the merchant only.
 * @param {object} params - Stub inputs.
 * @param {string} [params.mid] - Merchant MID.
 * @param {string} [params.name] - Merchant name.
 * @param {string} params.reqId - Request id, used as the stub's id when there is no order.
 * @param {object} [params.order] - The order the call is working on, if any.
 * @returns {object} An order-shaped object the loggers can read.
 */
function buildLogOrder({ mid = '', name = '', reqId, order }) {
	try {
		return {
			merchant: { mid, name },
			_id: order?._id || reqId,
			trans_id: order?.trans_id,
			merchant_order_token: order?.merchant_order_token,
			amount: order?.amount,
			curr_code: order?.curr_code,
		};
	} catch {
		// Only reads properties, but it also runs in the catch blocks that report a real failure: an
		// odd `order` must not replace that failure with its own.
		return { merchant: { mid, name }, _id: reqId };
	}
}

/**
 * Encrypt token using AES-256-CBC with IV
 * @param {string} token - The plaintext token to encrypt
 * @param {string} aesSalt - The salt used to derive the encryption key
 * @returns {string} - Hex-encoded encrypted token with IV prepended
 */
function encryptToken(token, aesSalt) {
	// Derive 32-byte key from salt using SHA-256
	const key = crypto.createHash('sha256').update(aesSalt).digest();
	// Generate random 16-byte IV
	const iv = crypto.randomBytes(16);
	// Encrypt
	const cipher = crypto.createCipheriv('aes-256-cbc', key, iv); //NOSONAR
	let encrypted = cipher.update(token, 'utf8');
	encrypted = Buffer.concat([encrypted, cipher.final()]);
	// Prepend IV to encrypted data
	const encryptedWithIV = Buffer.concat([iv, encrypted]);
	return encryptedWithIV.toString('hex');
}

/**
 * Decrypt token using AES-256-CBC with IV
 * @param {string} encryptedToken - Hex-encoded encrypted token with IV prepended
 * @param {string} aesSalt - The salt used to derive the decryption key
 * @returns {string} - The decrypted plaintext token
 */
function decryptToken(encryptedToken, aesSalt) {
	// Derive 32-byte key from salt
	const key = crypto.createHash('sha256').update(aesSalt).digest();
	// Extract IV (first 16 bytes) and encrypted data from stored token
	const encryptedBuffer = Buffer.from(encryptedToken, 'hex');
	const iv = encryptedBuffer.slice(0, 16); //NOSONAR
	const encryptedData = encryptedBuffer.slice(16); //NOSONAR
	// Decrypt
	const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
	let decryptedToken = decipher.update(encryptedData, undefined, 'utf8');
	decryptedToken += decipher.final('utf8');
	return decryptedToken;
}

/**
 * Automatic Token Refresh Scheduler
 * Schedules automatic token refresh before expiry and stores in DB
 * @param {object} merchantInfo - Full merchant information with oauth2_config
 * @param {string} merchantMid - Merchant ID
 * @param {number} expiresIn - Token expiry time in seconds (from API response)
 * @param {object} [context] - Passed when called inline from a request, so a warning or error raised
 *   while scheduling is logged under that request's id and order instead of the scheduler's
 * @param {string} [context.reqId] - The calling request's id
 * @param {object} [context.order] - The order the calling request is working on
 */
async function scheduleTokenAutoRefresh(merchantInfo, merchantMid, expiresIn, context = {}) {
	// What the timer's own lines are logged under. It must never be the calling request's order: the
	// timer fires minutes later, long after that request, and belongs to no payment.
	const schedulerOrder = {
		merchant: { mid: merchantMid || '', name: merchantInfo?.name || '' },
		_id: 'TOKEN_SCHEDULER',
	};
	const { reqId: callerReqId, order: callerOrder } = context || {};
	const logReqId = callerReqId || 'SCHEDULER';
	const logOrder = callerOrder ?? schedulerOrder;
	//  Guard: require merchantMid to be present to avoid using undefined as Map key
	if (!merchantMid) {
		await extraLogger(
			logReqId,
			logOrder,
			{ mid: merchantMid },
			'scheduleTokenAutoRefresh: Missing merchantMid, skipping auto-refresh scheduling',
			'WARN'
		);
		return;
	}
	try {
		// Clear any existing timer for this merchant
		if (tokenRefreshTimers.has(merchantMid)) {
			clearTimeout(tokenRefreshTimers.get(merchantMid));
			tokenRefreshTimers.delete(merchantMid);
		}

		// Calculate refresh time: expires_in - 5 minutes (300 seconds)
		const bufferSeconds = 300; // 5 minutes
		const refreshAfterSeconds = expiresIn - bufferSeconds;

		// Skip if refresh time is too short (less than 1 minute)
		if (refreshAfterSeconds < 60) {
			await extraLogger(
				logReqId,
				logOrder,
				{ mid: merchantMid, expires_in: expiresIn },
				'scheduleTokenAutoRefresh: Token expiry too short, skipping auto-refresh',
				'WARN'
			);
			return;
		}

		const refreshAfterMs = refreshAfterSeconds * 1000;

		// Schedule the token refresh. Scheduling itself is not logged: it fires on every token
		// generation, and the refresh line below carries the expiry it was scheduled from.
		const timerId = setTimeout(async () => {
			// One id for the whole cycle (token request, response, result), unique per refresh
			const reqId = `AUTO_REFRESH_${Date.now()}_${merchantMid}`;
			try {
				// Call token generation service
				const tokenResult = await generateExternalTokenService({
					merchantInfo,
					reqId,
				});

				if (!tokenResult.success) {
					await extraLogger(
						reqId,
						schedulerOrder,
						{ mid: merchantMid, error: tokenResult.error_description || tokenResult.error },
						'scheduleTokenAutoRefresh: Token generation failed',
						'ERROR'
					);
					return;
				}

				const newAccessToken = tokenResult.data.access_token;
				const newExpiresIn = tokenResult.data.expires_in || 1800;

				// Encrypt and store token in DB
				const aesSalt = merchantInfo?.aes_salt || 'default-salt-key';
				const encryptedToken = encryptToken(newAccessToken, aesSalt);

				// Calculate new expiry: current_time + expires_in - 5 minutes
				const expiryDate = new Date(Date.now() + (newExpiresIn - bufferSeconds) * 1000);

				await Merchant.updateOne(
					{ mid: merchantMid },
					{
						$set: {
							token_storage: encryptedToken,
							token_updatedAt: new Date(),
							token_expiresAt: expiryDate,
						},
					}
				);

				await extraLogger(
					reqId,
					schedulerOrder,
					{ mid: merchantMid, expiresAt: expiryDate.toISOString() },
					'scheduleTokenAutoRefresh: Token refreshed and stored successfully'
				);

				// Schedule next refresh
				await scheduleTokenAutoRefresh(merchantInfo, merchantMid, newExpiresIn, { reqId });
			} catch (error) {
				// This callback runs from a timer, outside any request. Nothing may escape it: a rejection
				// without a handler would terminate the process, so even the error log is contained.
				try {
					await extraLogger(
						reqId,
						schedulerOrder,
						{ mid: merchantMid, error: error.message, stack: error.stack },
						'scheduleTokenAutoRefresh: Error during automatic token refresh',
						'ERROR'
					);
				} catch {
					// the refresh failed and so did its log; the next request regenerates the token on demand
				}
			}
		}, refreshAfterMs);

		// Store timer reference
		tokenRefreshTimers.set(merchantMid, timerId);
	} catch (error) {
		await extraLogger(
			callerReqId || 'SCHEDULER_ERROR',
			logOrder,
			{ mid: merchantMid, error: error.message, stack: error.stack },
			'scheduleTokenAutoRefresh: Error scheduling token refresh',
			'ERROR'
		);
	}
}

/**
 * Balance Inquiry Service
 * Calls the XLS Rewards Balance Inquiry API
 */
async function balanceInquiryService({ data, reqId, merchantInfo, reqHeaders = {} }) {
	// NOSONAR
	try {
		// NEW FLOW: Get merchant info from request body instead of JWT token
		const merchantMid = merchantInfo?.mid;
		const merchantPassword = merchantInfo?.password;

		// Extract order data from decrypted payload
		const orderData = data.order || {};

		if (!data.cardnumber) {
			const mockOrder = buildLogOrder({ mid: merchantMid || '', reqId, order: orderData });
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Missing required parameters: cardnumber',
				order: mockOrder,
			};
		}

		const mockOrder = buildLogOrder({ mid: merchantMid || '', reqId, order: orderData });

		const fullMerchantInfo = await Merchant.findOne(
			{ mid: merchantMid, password: merchantPassword, status: 'A' },
			{
				acquirers: 1,
				credentials: 1,
				mid: 1,
				name: 1,
				aes_salt: 1,
				balance_api: 1,
				balance_api_headers: 1,
				balance_api_body: 1,
				oauth2_config: 1,
				token_api: 1,
				token_storage: 1,
				token_expiresAt: 1,
			}
		).lean();

		if (!fullMerchantInfo) {
			await extraLogger(
				reqId,
				mockOrder,
				{ reqId, mid: merchantMid },
				'balanceInquiryService: Invalid merchant credentials',
				'ERROR'
			);
			return {
				success: false,
				statusCode: HttpStatus.UNAUTHORIZED,
				message: 'Invalid merchant credentials',
				order: mockOrder,
			};
		}

		// Update mockOrder with full merchant info
		mockOrder.merchant = {
			mid: fullMerchantInfo.mid,
			name: fullMerchantInfo.name || '',
			id: fullMerchantInfo._id,
		};

		// STEP 2: Check if token exists in token_storage and try using it first
		let accessToken = null;
		let useStoredToken = false;

		if (fullMerchantInfo?.token_storage) {
			// Check if token has expired
			const tokenExpiresAt = fullMerchantInfo?.token_expiresAt;
			const isExpired = !tokenExpiresAt || new Date() >= new Date(tokenExpiresAt);

			if (isExpired) {
				await extraLogger(
					reqId,
					mockOrder,
					{ mid: merchantMid, tokenExpiresAt },
					'balanceInquiryService: Stored token expired, will generate new token'
				);
				useStoredToken = false;
			} else {
				await extraLogger(
					reqId,
					mockOrder,
					{ mid: merchantMid, tokenExpiresAt },
					'balanceInquiryService: Stored token is not expired, will use stored token'
				);
				try {
					const aesSalt = fullMerchantInfo?.aes_salt || 'default-salt-key';
					const decryptedToken = decryptToken(fullMerchantInfo.token_storage, aesSalt);
					accessToken = decryptedToken;
					useStoredToken = true;
				} catch (decryptError) {
					await extraLogger(
						reqId,
						mockOrder,
						{ mid: merchantMid, tokenExpiresAt },
						'balanceInquiryService: Failed to decrypt stored token, will generate new token',
						'ERROR'
					);
					useStoredToken = false;
				}
			}
		}

		// STEP 3: ONLY generate new token if no stored token OR decryption failed
		if (!useStoredToken) {
			const tokenResult = await generateExternalTokenService({
				merchantInfo: fullMerchantInfo,
				reqId,
				order: mockOrder,
			});

			if (!tokenResult.success) {
				await extraLogger(
					reqId,
					mockOrder,
					{ reqId, error: tokenResult.error_description || tokenResult.error },
					'balanceInquiryService: Token generation failed',
					'ERROR'
				);
				return {
					success: false,
					statusCode: tokenResult.statusCode,
					message: tokenResult.error_description || tokenResult.error || 'Token generation failed',
					order: mockOrder,
				};
			}

			accessToken = tokenResult.data.access_token;
			const expiresIn = tokenResult.data.expires_in || 1800; // Default 30 minutes

			// Store encrypted token in database
			try {
				const aesSalt = fullMerchantInfo?.aes_salt || 'default-salt-key';
				const encryptedToken = encryptToken(accessToken, aesSalt);

				// Calculate expiry: current_time + expires_in - 5 minutes
				const bufferSeconds = 300;
				const expiryDate = new Date(Date.now() + (expiresIn - bufferSeconds) * 1000);

				await Merchant.updateOne(
					{ mid: fullMerchantInfo.mid },
					{
						$set: {
							token_storage: encryptedToken,
							token_updatedAt: new Date(),
							token_expiresAt: expiryDate,
						},
					}
				);

				// Trigger automatic token refresh scheduler
				await scheduleTokenAutoRefresh(fullMerchantInfo, fullMerchantInfo.mid, expiresIn, { reqId, order: mockOrder });
			} catch (storageError) {
				// Token storage failed - not critical, continue with API call
			}
		}

		// Generate request headers from database and request headers
		const merchantHeaders = JSON.parse(fullMerchantInfo?.balance_api_headers) || {};
		const requestId = Date.now().toString().slice(-12);
		// Build clean headers for external API - DON'T forward all incoming headers
		let modifiedHeaders = {
			...merchantHeaders, // Headers from merchant config (X-Correlation-ID, X-Channel, X-SrcApp, X-OrgId)
			'X-Request-ID': requestId,
			'X-Timestamp': new Date().toISOString().split('T')[0],
		};
		// Get baseURL from merchant's balance_api
		const baseURL = fullMerchantInfo?.balance_api || '';

		// Parse balance_api_body - handle both object and JSON string
		let balanceApiBody = {};
		try {
			if (fullMerchantInfo?.balance_api_body) {
				// Check if it's already an object or a JSON string
				if (typeof fullMerchantInfo.balance_api_body === 'string') {
					balanceApiBody = JSON.parse(fullMerchantInfo.balance_api_body);
				} else if (typeof fullMerchantInfo.balance_api_body === 'object') {
					balanceApiBody = fullMerchantInfo.balance_api_body;
				}
			}
		} catch (parseError) {
			await extraLogger(
				reqId,
				mockOrder,
				{ reqId, mid: merchantMid, parseError: parseError.message, rawBody: fullMerchantInfo?.balance_api_body },
				'balanceInquiryService: Failed to parse balance_api_body JSON',
				'ERROR'
			);
			return {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: 'Invalid balance_api_body configuration',
				order: mockOrder,
			};
		}

		// Prepare request body
		const requestBody = {
			cardnumber: data.cardnumber,
			channel: balanceApiBody?.channel,
			mid: balanceApiBody?.mid,
			tid: balanceApiBody?.tid,
		};

		// Make API call with encrypted payload (with token retry logic)
		let response;
		let tokenRetryAttempted = false;

		try {
			response = await axios.post(
				`${baseURL}`,
				requestBody, // Send requestBody directly, not wrapped
				{
					headers: {
						...modifiedHeaders,
						'Content-Type': 'application/json',
						accept: 'application/json',
						Authorization: `Bearer ${accessToken}`,
					},
					metadata: {
						reqId,
						order: mockOrder,
						name: 'XLS_Rewards_Balance',
						type: 'external',
						steps: 'balanceInquiry',
						evaluateResponse: (responseData) => {
							// Handle undefined responseData (network errors where error.response doesn't exist)
							if (!responseData) {
								return {
									customStatusCode: StepStatus.FAIL,
								};
							}
							const isSuccess = responseData.statuscode === '000' || responseData.status === 'success';
							return {
								customStatusCode: isSuccess ? StepStatus.SUCCESS : StepStatus.FAIL,
							};
						},
					},
				}
			);
		} catch (apiError) {
			// Check if it's a network error (no response from server)
			if (!apiError.response) {
				await extraLogger(
					reqId,
					mockOrder,
					{
						reqId,
						error: apiError.message,
						code: apiError.code,
					},
					'balanceInquiryService: Network error - unable to reach API server',
					'ERROR'
				);
				return {
					success: false,
					statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
					message: `Network error: ${apiError.message}. Unable to reach external API.`,
				};
			}

			// Check if error is due to invalid/expired token (401 Unauthorized or 403 Forbidden)
			const isTokenError =
				apiError.response?.status === 401 ||
				apiError.response?.status === 403 ||
				apiError.message?.toLowerCase().includes('token') ||
				apiError.message?.toLowerCase().includes('unauthorized') ||
				apiError.message?.toLowerCase().includes('forbidden');

			if (isTokenError && useStoredToken && !tokenRetryAttempted) {
				await extraLogger(
					reqId,
					mockOrder,
					{
						reqId,
						error: apiError.message,
						statusCode: apiError.response?.status,
					},
					'balanceInquiryService: Stored token failed, regenerating new token',
					'WARN'
				);

				// Generate new token
				const tokenResult = await generateExternalTokenService({
					merchantInfo: fullMerchantInfo,
					reqId,
					order: mockOrder,
				});
				if (!tokenResult.success) {
					await extraLogger(
						reqId,
						mockOrder,
						{ reqId, error: tokenResult.error_description || tokenResult.error },
						'balanceInquiryService: Token regeneration failed',
						'ERROR'
					);
					throw apiError; // Re-throw original error
				}

				accessToken = tokenResult.data.access_token;
				const expiresIn = tokenResult.data.expires_in || 1800;
				const aesSalt = fullMerchantInfo?.aes_salt || 'default-salt-key';
				const encryptedToken = encryptToken(accessToken, aesSalt);

				// Calculate expiry: current_time + expires_in - 5 minutes
				const bufferSeconds = 300;
				const expiryDate = new Date(Date.now() + (expiresIn - bufferSeconds) * 1000);

				await Merchant.updateOne(
					{ mid: fullMerchantInfo.mid },
					{
						$set: {
							token_storage: encryptedToken,
							token_updatedAt: new Date(),
							token_expiresAt: expiryDate,
						},
					}
				);

				// Trigger automatic token refresh scheduler
				await scheduleTokenAutoRefresh(fullMerchantInfo, fullMerchantInfo.mid, expiresIn, { reqId, order: mockOrder });

				await extraLogger(
					reqId,
					mockOrder,
					{ reqId, tokenRegenerated: true },
					'balanceInquiryService: New token generated, retrying API call'
				);
				// Retry API call with new token
				response = await axios.post(`${baseURL}`, requestBody, {
					headers: {
						...modifiedHeaders,
						'Content-Type': 'application/json',
						accept: 'application/json',
						Authorization: `Bearer ${accessToken}`,
					},
					metadata: {
						reqId,
						order: mockOrder,
						name: 'XLS_Rewards_Balance',
						type: 'external',
						steps: 'balanceInquiry_retry',
						evaluateResponse: (responseData) => {
							// Handle undefined responseData (network errors where error.response doesn't exist)
							if (!responseData) {
								return {
									customStatusCode: StepStatus.FAIL,
								};
							}
							const isSuccess = responseData.statuscode === '000' || responseData.status === 'success';
							return {
								customStatusCode: isSuccess ? StepStatus.SUCCESS : StepStatus.FAIL,
							};
						},
					},
				});

				await extraLogger(
					reqId,
					mockOrder,
					{ reqId, retrySuccessful: true },
					'balanceInquiryService: API call successful after token regeneration'
				);
			} else {
				// Not a token error or retry already attempted, re-throw the error
				throw apiError;
			}
		}

		const result = {
			success: true,
			statusCode: HttpStatus.OK,
			order: mockOrder,
			data: {
				balancevalues: response.data?.balancevalues || [],
				statuscode: response.data?.statuscode,
				lgstatuscode: response.data?.lgstatuscode,
				message: response.data?.message,
				lgmessage: response.data?.lgmessage,
			},
			stepStatus: StepStatus.BALANCE_INQUIRY_SUCCESS,
		};

		// await extraLogger(
		// 	reqId,
		// 	mockOrder,
		// 	{ result, rawResponse: response.data },
		// 	'balanceInquiryService: Balance inquiry completed successfully'
		// );
		// Only include rawResponse if verifySupplier is true
		if (data.verifySupplier === true) {
			result.rawResponse = response.data;
		}
		return result;
	} catch (error) {
		// Extract order data from decrypted payload for error logging
		const orderData = data?.order || {};
		const mockOrder = buildLogOrder({ mid: data?.mid || merchantInfo?.mid || '', reqId, order: orderData });

		await extraLogger(
			reqId,
			mockOrder,
			{
				reqId,
				error: error.message,
				response: error.response?.data,
			},
			'balanceInquiryService: Balance inquiry failed',
			'ERROR'
		);

		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: error.message || 'Internal server error',
			order: mockOrder,
			data: error.response?.data || null,
			stepStatus: StepStatus.BALANCE_INQUIRY_FAILED,
		};
	}
}

/**
 * Points Redeem Service
 * Calls the XLS Rewards Points Redeem API
 * @param {object} params - Service parameters
 * @param {object} params.data - Request data
 * @param {string} params.reqId - Request ID
 * @param {object} params.merchantInfo - Merchant credentials {mid, password}
 * @param {object} params.reqHeaders - Request headers
 * @param {object} params.fullMerchantInfo - Complete merchant info (used when isBypass=true)
 * @param {boolean} isBypass - If true, skip DB lookup and use fullMerchantInfo
 */
async function pointsRedeemService(
	{ data, reqId, merchantInfo = null, reqHeaders = {}, fullMerchantInfo = null, order = null },
	isBypass = false
) {
	try {
		const merchantMid = merchantInfo.mid;
		const merchantPassword = merchantInfo.password;

		if (!data.pointstoreedem || !data.cardnumber || !data.entityid) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Missing required parameter: pointstoreedem or cardnumber or entityid',
			};
		}

		const mockOrder = buildLogOrder({ mid: merchantMid || '', reqId, order });

		// MID and password validation - SKIP if bypass is enabled and fullMerchantInfo is provided
		let merchantData = fullMerchantInfo;

		if (!isBypass || !fullMerchantInfo) {
			// Normal flow: fetch merchant info from database
			merchantData = await Merchant.findOne(
				{ mid: merchantMid, password: merchantPassword, status: 'A' },
				{
					acquirers: 1,
					credentials: 1,
					mid: 1,
					name: 1,
					aes_salt: 1,
					reedem_api: 1,
					reedem_api_headers: 1,
					reedem_api_body: 1,
					oauth2_config: 1,
					token_api: 1,
					token_storage: 1,
					token_expiresAt: 1,
				}
			).lean();
		}

		if (!merchantData) {
			await extraLogger(
				reqId,
				mockOrder,
				{ reqId, mid: merchantMid },
				'pointsRedeemService: Invalid merchant credentials',
				'ERROR'
			);
			return {
				success: false,
				statusCode: HttpStatus.UNAUTHORIZED,
				message: 'Invalid merchant credentials',
			};
		}

		// Check if token exists in token_storage
		let accessToken = null;
		let useStoredToken = false;

		if (merchantData?.token_storage) {
			// Check if token has expired
			const tokenExpiresAt = merchantData?.token_expiresAt;
			const isExpired = !tokenExpiresAt || new Date() >= new Date(tokenExpiresAt);

			if (isExpired) {
				await extraLogger(
					reqId,
					mockOrder,
					{ mid: merchantMid, tokenExpiresAt },
					'pointsRedeemService: Stored token expired, will generate new token',
					'WARN'
				);
				useStoredToken = false;
			} else {
				try {
					const aesSalt = merchantData?.aes_salt || 'default-salt-key';
					const decryptedToken = decryptToken(merchantData.token_storage, aesSalt);
					accessToken = decryptedToken;
					useStoredToken = true;
				} catch (decryptError) {
					useStoredToken = false;
				}
			}
		}

		// Generate new token if needed
		if (!useStoredToken) {
			const tokenResult = await generateExternalTokenService({
				merchantInfo: merchantData,
				reqId,
				order: mockOrder,
			});

			if (!tokenResult.success) {
				await extraLogger(
					reqId,
					mockOrder,
					{ reqId, error: tokenResult.error_description || tokenResult.error },
					'pointsRedeemService: Token generation failed',
					'ERROR'
				);
				return {
					success: false,
					statusCode: tokenResult.statusCode,
					message: tokenResult.error_description || tokenResult.error || 'Token generation failed',
				};
			}

			accessToken = tokenResult.data.access_token;
			const expiresIn = tokenResult.data.expires_in || 1800;

			// Store encrypted token in database
			try {
				const aesSalt = merchantData?.aes_salt || 'default-salt-key';
				const encryptedToken = encryptToken(accessToken, aesSalt);

				// Calculate expiry: current_time + expires_in - 5 minutes
				const bufferSeconds = 300;
				const expiryDate = new Date(Date.now() + (expiresIn - bufferSeconds) * 1000);

				await Merchant.updateOne(
					{ mid: merchantData.mid },
					{
						$set: {
							token_storage: encryptedToken,
							token_updatedAt: new Date(),
							token_expiresAt: expiryDate,
						},
					}
				);

				// Trigger automatic token refresh scheduler
				await scheduleTokenAutoRefresh(merchantData, merchantData.mid, expiresIn, { reqId, order: mockOrder });
			} catch (storageError) {
				// Token storage failed - not critical, continue with API call
			}
		}
		// Generate request headers
		const merchantHeaders = JSON.parse(merchantData?.reedem_api_headers) || {};
		const requestId = Date.now().toString().slice(-12);
		let modifiedHeaders = {
			...merchantHeaders,
			'X-Request-ID': requestId,
			'X-Timestamp': new Date().toISOString().split('T')[0],
		};

		// Get baseURL from merchant's reedem_api
		const baseURL = merchantData?.reedem_api || ''; // Prepare request body
		const requestBody = {
			cardnumber: data.cardnumber,
			pointstoreedem: data.pointstoreedem || '',
			entityid: data.entityid || '',
			channel: merchantData?.reedem_api_body?.channel || '',
			mid: merchantData?.reedem_api_body?.mid,
			tid: merchantData?.reedem_api_body?.tid,
		};

		// Make API call with encrypted payload
		let response;
		let tokenRetryAttempted = false;

		try {
			response = await axios.post(`${baseURL}`, requestBody, {
				headers: {
					...modifiedHeaders,
					'Content-Type': 'application/json',
					accept: 'application/json',
					Authorization: `Bearer ${accessToken}`,
				},
				metadata: {
					reqId,
					order: mockOrder,
					name: 'XLS_Rewards_Redeem',
					type: 'external',
					steps: 'pointsRedeem',
					evaluateResponse: (responseData) => {
						const isSuccess = responseData?.statuscode === '000' || responseData?.status === 'success';
						return {
							customStatusCode: isSuccess ? StepStatus.SUCCESS : StepStatus.FAIL,
						};
					},
				},
			});
		} catch (apiError) {
			// Check if error is due to invalid/expired token
			const isTokenError =
				apiError.response?.status === 401 ||
				apiError.response?.status === 403 ||
				apiError.message?.toLowerCase().includes('token') ||
				apiError.message?.toLowerCase().includes('unauthorized') ||
				apiError.message?.toLowerCase().includes('forbidden');

			if (isTokenError && useStoredToken && !tokenRetryAttempted) {
				await extraLogger(
					reqId,
					mockOrder,
					{
						reqId,
						error: apiError.message,
						statusCode: apiError.response?.status,
					},
					'pointsRedeemService: Stored token failed, regenerating new token',
					'WARN'
				);

				// Generate new token
				const tokenResult = await generateExternalTokenService({
					merchantInfo: merchantData,
					reqId,
					order: mockOrder,
				});

				if (!tokenResult.success) {
					await extraLogger(
						reqId,
						mockOrder,
						{ reqId, error: tokenResult.error_description || tokenResult.error },
						'pointsRedeemService: Token regeneration failed',
						'ERROR'
					);
					throw apiError;
				}

				accessToken = tokenResult.data.access_token;
				const expiresIn = tokenResult.data.expires_in || 1800;
				const aesSalt = merchantData?.aes_salt || 'default-salt-key';
				const encryptedToken = encryptToken(accessToken, aesSalt);

				// Calculate expiry: current_time + expires_in - 5 minutes
				const bufferSeconds = 300;
				const expiryDate = new Date(Date.now() + (expiresIn - bufferSeconds) * 1000);

				await Merchant.updateOne(
					{ mid: merchantData.mid },
					{
						$set: {
							token_storage: encryptedToken,
							token_updatedAt: new Date(),
							token_expiresAt: expiryDate,
						},
					}
				);

				// Trigger automatic token refresh scheduler
				await scheduleTokenAutoRefresh(merchantData, merchantData.mid, expiresIn, { reqId, order: mockOrder });

				await extraLogger(
					reqId,
					mockOrder,
					{ reqId, tokenRegenerated: true },
					'pointsRedeemService: New token generated, retrying API call'
				);

				// Retry API call with new token
				response = await axios.post(`${baseURL}`, requestBody, {
					headers: {
						...modifiedHeaders,
						'Content-Type': 'application/json',
						accept: 'application/json',
						Authorization: `Bearer ${accessToken}`,
					},
					metadata: {
						reqId,
						order: mockOrder,
						name: 'XLS_Rewards_Redeem',
						type: 'external',
						steps: 'pointsRedeem_retry',
						evaluateResponse: (responseData) => {
							const isSuccess = responseData?.statuscode === '00' || responseData?.status === 'success';
							return {
								customStatusCode: isSuccess ? StepStatus.SUCCESS : StepStatus.FAIL,
							};
						},
					},
				});

				await extraLogger(
					reqId,
					mockOrder,
					{ reqId, retrySuccessful: true },
					'pointsRedeemService: API call successful after token regeneration'
				);
			} else {
				throw apiError;
			}
		}

		let result = {};

		if (!response.data.refId) {
			const redeemErrMsg =
				response.data?.lgstatuscode || response.data?.lgmessage || response.data?.message || 'Redemption failed';
			result = {
				success: false,
				statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
				message: redeemErrMsg,
				data: {
					statuscode: response.data?.statuscode || null,
					lgstatuscode: response.data?.lgstatuscode || null,
					lgmessage: response.data?.lgmessage || null,
					message: response.data?.message || null,
				},
			};
			await extraLogger(
				reqId,
				mockOrder,
				{ returnData: result, responseData: response.data },
				'pointsRedeemService: Points redemption failed',
				'ERROR'
			);
		} else {
			result = {
				success: true,
				statusCode: HttpStatus.OK,
				data: {
					numberofpointsredeemed: response.data.numberofpointsredeemed,
					requestID: requestId,
					refId: response.data.refId,
					message: response.data.lgmessage,
				},
			};
			// await extraLogger(
			// 	reqId,
			// 	mockOrder,
			// 	{ returnData: result, responseData: response.data },
			// 	'pointsRedeemService: Points redemption completed successfully'
			// );
		}

		// // Only include rawResponse if verifySupplier is true
		if (data.verifySupplier === true) {
			result.rawResponse = response.data;
		}

		return result;
	} catch (error) {
		const mockOrder = buildLogOrder({ mid: data?.mid || merchantInfo?.mid || '', reqId, order });

		await extraLogger(
			reqId,
			mockOrder,
			{
				reqId,
				error: error.message,
				response: error.response?.data,
			},
			'pointsRedeemService: Points redemption failed',
			'ERROR'
		);

		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: error.message || 'Internal server error',
			data: error.response?.data || null,
		};
	}
}

/**
 * Cancel Redemption Service
 * Calls the XLS Rewards Cancel Redeem API
 * @param {object} params - Service parameters
 * @param {object} params.data - Request data
 * @param {string} params.reqId - Request ID
 * @param {object} params.merchantInfo - Merchant credentials {mid, password}
 * @param {object} params.reqHeaders - Request headers
 * @param {object} params.fullMerchantInfo - Complete merchant info (used when isBypass=true)
 * @param {boolean} isBypass - If true, skip DB lookup and use fullMerchantInfo
 */
async function cancelRedemptionService(
	{ data, reqId, merchantInfo = null, reqHeaders = {}, fullMerchantInfo = null, order = null },
	isBypass = false
) {
	try {
		const merchantMid = merchantInfo.mid;
		const merchantPassword = merchantInfo.password;

		if (!data.refid || !data.cardnumber) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Missing required parameter: refid or cardnumber',
			};
		}

		const mockOrder = buildLogOrder({ mid: merchantMid || '', reqId, order });

		// MID and password validation - SKIP if bypass is enabled and fullMerchantInfo is provided
		let merchantData = fullMerchantInfo;

		if (!isBypass || !fullMerchantInfo) {
			// Normal flow: fetch merchant info from database
			await extraLogger(reqId, mockOrder, { reqId, data }, 'cancelRedemptionService: Starting redemption cancellation');

			merchantData = await Merchant.findOne(
				{ mid: merchantMid, password: merchantPassword, status: 'A' },
				{
					acquirers: 1,
					credentials: 1,
					mid: 1,
					name: 1,
					aes_salt: 1,
					cancel_reedem_api: 1,
					cancel_reedem_api_headers: 1,
					cancel_reedem_api_body: 1,
					oauth2_config: 1,
					token_api: 1,
					token_storage: 1,
					token_expiresAt: 1,
				}
			).lean();
		}

		if (!merchantData) {
			await extraLogger(
				reqId,
				mockOrder,
				{ reqId, mid: merchantMid },
				'cancelRedemptionService: Invalid merchant credentials',
				'ERROR'
			);
			return {
				success: false,
				statusCode: HttpStatus.UNAUTHORIZED,
				message: 'Invalid merchant credentials',
			};
		}

		let accessToken = null;
		let useStoredToken = false;

		if (merchantData?.token_storage) {
			// Check if token has expired
			const tokenExpiresAt = merchantData?.token_expiresAt;
			const isExpired = !tokenExpiresAt || new Date() >= new Date(tokenExpiresAt);

			if (isExpired) {
				await extraLogger(
					reqId,
					mockOrder,
					{ mid: merchantMid, tokenExpiresAt },
					'cancelRedemptionService: Stored token expired, will generate new token',
					'WARN'
				);
				useStoredToken = false;
			} else {
				try {
					const aesSalt = merchantData?.aes_salt || 'default-salt-key';
					const decryptedToken = decryptToken(merchantData.token_storage, aesSalt);
					accessToken = decryptedToken;
					useStoredToken = true;
				} catch (decryptError) {
					useStoredToken = false;
				}
			}
		}

		// Generate new token if needed
		if (!useStoredToken) {
			const tokenResult = await generateExternalTokenService({
				merchantInfo: merchantData,
				reqId,
				order: mockOrder,
			});

			if (!tokenResult.success) {
				await extraLogger(
					reqId,
					mockOrder,
					{ reqId, error: tokenResult.error_description || tokenResult.error },
					'cancelRedemptionService: Token generation failed',
					'ERROR'
				);
				return {
					success: false,
					statusCode: tokenResult.statusCode,
					message: tokenResult.error_description || tokenResult.error || 'Token generation failed',
				};
			}

			accessToken = tokenResult.data.access_token;
			const expiresIn = tokenResult.data.expires_in || 1800;

			// Store encrypted token in database
			try {
				const aesSalt = merchantData?.aes_salt || 'default-salt-key';
				const encryptedToken = encryptToken(accessToken, aesSalt);

				// Calculate expiry: current_time + expires_in - 5 minutes
				const bufferSeconds = 300;
				const expiryDate = new Date(Date.now() + (expiresIn - bufferSeconds) * 1000);

				await Merchant.updateOne(
					{ mid: merchantData.mid },
					{
						$set: {
							token_storage: encryptedToken,
							token_updatedAt: new Date(),
							token_expiresAt: expiryDate,
						},
					}
				);

				// Trigger automatic token refresh scheduler
				await scheduleTokenAutoRefresh(merchantData, merchantData.mid, expiresIn, { reqId, order: mockOrder });
			} catch (storageError) {
				// Token storage failed - not critical, continue with API call
			}
		}

		// Generate request headers
		const merchantHeaders = JSON.parse(merchantData?.cancel_reedem_api_headers) || {};
		const requestId = Date.now().toString().slice(-12);

		let modifiedHeaders = {
			...merchantHeaders,
			'X-Request-ID': requestId,
			'X-Timestamp': new Date().toISOString().split('T')[0],
		};

		// Get baseURL from merchant's cancel_reedem_api
		const baseURL = merchantData?.cancel_reedem_api || '';
		// Prepare request body
		const requestBody = {
			cardnumber: data.cardnumber, // Use cardnumber from request data
			refId: data.refid,
			channel: merchantData?.cancel_reedem_api_body?.channel || '',
			mid: merchantData?.cancel_reedem_api_body?.mid,
			tid: merchantData?.cancel_reedem_api_body?.tid || '',
		};
		// Make API call with encrypted payload
		let response;
		let tokenRetryAttempted = false;

		try {
			response = await axios.post(`${baseURL}`, requestBody, {
				headers: {
					...modifiedHeaders,
					'Content-Type': 'application/json',
					accept: 'application/json',
					Authorization: `Bearer ${accessToken}`,
				},
				metadata: {
					reqId,
					order: mockOrder,
					name: 'XLS_Rewards_Cancel',
					type: 'external',
					steps: 'cancelRedemption',
					evaluateResponse: (responseData) => {
						const isSuccess = responseData?.statuscode === '00' || responseData?.status === 'success';
						return {
							customStatusCode: isSuccess ? StepStatus.SUCCESS : StepStatus.FAIL,
						};
					},
				},
			});
		} catch (apiError) {
			// Check if error is due to invalid/expired token
			const isTokenError =
				apiError.response?.status === 401 ||
				apiError.response?.status === 403 ||
				apiError.message?.toLowerCase().includes('token') ||
				apiError.message?.toLowerCase().includes('unauthorized') ||
				apiError.message?.toLowerCase().includes('forbidden');

			if (isTokenError && useStoredToken && !tokenRetryAttempted) {
				await extraLogger(
					reqId,
					mockOrder,
					{
						reqId,
						error: apiError.message,
						statusCode: apiError.response?.status,
					},
					'cancelRedemptionService: Stored token failed, regenerating new token',
					'WARN'
				);

				// Generate new token
				const tokenResult = await generateExternalTokenService({
					merchantInfo: merchantData,
					reqId,
					order: mockOrder,
				});

				if (!tokenResult.success) {
					await extraLogger(
						reqId,
						mockOrder,
						{ reqId, error: tokenResult.error_description || tokenResult.error },
						'cancelRedemptionService: Token regeneration failed',
						'ERROR'
					);
					throw apiError;
				}

				accessToken = tokenResult.data.access_token;
				const expiresIn = tokenResult.data.expires_in || 1800;
				const aesSalt = merchantData?.aes_salt || 'default-salt-key';
				const encryptedToken = encryptToken(accessToken, aesSalt);

				// Calculate expiry: current_time + expires_in - 5 minutes
				const bufferSeconds = 300;
				const expiryDate = new Date(Date.now() + (expiresIn - bufferSeconds) * 1000);

				await Merchant.updateOne(
					{ mid: merchantData.mid },
					{
						$set: {
							token_storage: encryptedToken,
							token_updatedAt: new Date(),
							token_expiresAt: expiryDate,
						},
					}
				);

				// Trigger automatic token refresh scheduler
				await scheduleTokenAutoRefresh(merchantData, merchantData.mid, expiresIn, { reqId, order: mockOrder });

				await extraLogger(
					reqId,
					mockOrder,
					{ reqId, tokenRegenerated: true },
					'cancelRedemptionService: New token generated, retrying API call'
				);

				// Retry API call with new token
				response = await axios.post(`${baseURL}`, requestBody, {
					headers: {
						...modifiedHeaders,
						'Content-Type': 'application/json',
						accept: 'application/json',
						Authorization: `Bearer ${accessToken}`,
					},
					metadata: {
						reqId,
						order: mockOrder,
						name: 'XLS_Rewards_Cancel',
						type: 'external',
						steps: 'cancelRedemption_retry',
						evaluateResponse: (responseData) => {
							const isSuccess = responseData?.statuscode === '00' || responseData?.status === 'success';
							return {
								customStatusCode: isSuccess ? StepStatus.SUCCESS : StepStatus.FAIL,
							};
						},
					},
				});
				await extraLogger(
					reqId,
					mockOrder,
					{ reqId, retrySuccessful: true },
					'cancelRedemptionService: API call successful after token regeneration'
				);
			} else {
				throw apiError;
			}
		}

		await extraLogger(
			reqId,
			mockOrder,
			{ reqId, statusCode: response.data.statuscode },
			'cancelRedemptionService: API successful'
		);

		await extraLogger(
			reqId,
			mockOrder,
			response.data,
			'cancelRedemptionService: Redemption cancellation completed successfully'
		);

		// Check if cancellation actually succeeded
		const isCanceled = response.data.isRedeemCanceled === 'Yes' || response.data.statuscode === '00';
		// return response.data;
		const result = {
			success: isCanceled,
			statusCode: isCanceled ? HttpStatus.OK : HttpStatus.BAD_REQUEST,
			data: {
				isRedeemCanceled: response.data.isRedeemCanceled,
				requestID: requestId,
				statuscode: response.data.statuscode,
				message: response.data.lgmessage || response.data.message,
			},
		};
		// Only include rawResponse if verifySupplier is true
		if (data.verifySupplier === true) {
			result.rawResponse = response.data;
		}

		return result;
	} catch (error) {
		const mockOrder = buildLogOrder({ mid: data?.mid || merchantInfo?.mid || '', reqId, order });

		await extraLogger(
			reqId,
			mockOrder,
			{
				reqId,
				error: error.message,
				response: error.response?.data,
			},
			'cancelRedemptionService: Redemption cancellation failed',
			'ERROR'
		);

		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: error.message || 'Internal server error',
			data: error.response?.data || null,
		};
	}
}

/**
 * OAuth 2.0 Token Generation Service
 * Validates merchant credentials and generates JWT access token
 */
async function generateTokenService({ mid, password, reqId }) {
	try {
		const mockOrder = {
			merchant: { mid: mid || '', name: '' },
			_id: reqId,
		};

		await extraLogger(
			reqId,
			mockOrder,
			{
				reqId,
				mid,
			},
			'generateTokenService: Starting token generation'
		);

		// Validate required parameters
		if (!mid || !password) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				error: 'invalid_request',
				error_description: 'The request is missing a required parameter (mid or password).',
			};
		}

		// Validate merchant credentials
		const merchantDetails = await Merchant.findOne(
			{ mid: mid, password: password, status: 'A' },
			{
				name: 1,
				mid: 1,
				_id: 1,
				status: 1,
				oauth2_config: 1,
				token_api: 1,
			}
		).lean();

		if (!merchantDetails) {
			await extraLogger(
				reqId,
				mockOrder,
				{
					reqId,
					mid,
				},
				'generateTokenService: Invalid merchant credentials',
				'ERROR'
			);

			return {
				success: false,
				statusCode: HttpStatus.UNAUTHORIZED,
				error: 'invalid_client',
				error_description:
					'Client authentication failed due to unknown client, no client authentication included, or unsupported authentication method.',
			};
		}

		// Get oauth2_config from merchant record
		const oauth2Config = merchantDetails.oauth2_config || {};

		// MANDATORY FIELDS - Must be present in oauth2_config
		const requiredFields = ['iss', 'aud', 'sub', 'scope'];
		const missingFields = requiredFields.filter((field) => !oauth2Config[field]);

		if (missingFields.length > 0) {
			await extraLogger(
				reqId,
				mockOrder,
				{
					reqId,
					mid,
					missingFields,
				},
				'generateTokenService: Missing required OAuth2 config fields',
				'ERROR'
			);

			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				error: 'invalid_configuration',
				error_description: `Merchant OAuth2 configuration is missing required fields: ${missingFields.join(', ')}. Please contact administrator.`,
			};
		}

		// Remove old timestamps from oauth2_config (never use from DB)
		const { ...cleanOauth2Config } = oauth2Config;

		// Generate fresh timestamps - ALWAYS generate new
		const now = Math.floor(Date.now() / 1000);

		// Build JWT payload
		// 1. Spread all extra fields from oauth2_config (allows any custom fields)
		// 2. Override with mandatory fields and fresh timestamps
		const payload = {
			...cleanOauth2Config, // Include ALL fields from oauth2_config (except exp/iat/nbf)

			// Standard OAuth 2.0 REQUIRED claims (override any from cleanOauth2Config)
			iss: oauth2Config.iss, // Issuer (MANDATORY from DB)
			aud: oauth2Config.aud, // Audience (MANDATORY from DB)
			sub: oauth2Config.sub, // Subject (MANDATORY from DB)
			iat: now, // Issued At (ALWAYS fresh)
			exp: now + 3600, // Expiration (ALWAYS fresh - 1 hour from now)

			// OAuth 2.0 RECOMMENDED claims
			scope: oauth2Config.scope, // Scope (MANDATORY from DB)
			client_id: merchantDetails.mid, // Client ID (from merchant record)

			// YOUR REQUIRED CUSTOM claim (for business logic)
			mid: merchantDetails.mid, // Merchant ID (must for your system)
		};

		const jwtSecret = config.jwtSecret || process.env.JWT_SECRET || 'your_jwt_secret_key';

		const signOptions = {
			algorithm: 'HS256',
		};

		const access_token = jwt.sign(payload, jwtSecret, signOptions);

		await extraLogger(
			reqId,
			mockOrder,
			{
				reqId,
				mid,
				merchant_id: merchantDetails._id.toString(),
				token_api: merchantDetails.token_api || '',
				payload_keys: Object.keys(payload), // Log all keys in payload
			},
			'generateTokenService: Token generated successfully'
		);

		// Return CLEAN OAuth 2.0 standard response
		return {
			success: true,
			statusCode: HttpStatus.OK,
			access_token,
			token_type: 'Bearer',
			expires_in: 3600, // 1 hour in seconds
			scope: payload.scope,
			token_api: merchantDetails.token_api || '', // Optional: for your frontend
		};
	} catch (error) {
		const mockOrder = {
			merchant: { mid: mid || '', name: '' },
			_id: reqId,
		};

		await extraLogger(
			reqId,
			mockOrder,
			{
				reqId,
				error: error.message,
				stack: error.stack,
			},
			'generateTokenService: Token generation failed',
			'ERROR'
		);

		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			error: 'server_error',
			error_description:
				'The authorization server encountered an unexpected condition that prevented it from fulfilling the request.',
		};
	}
}

/**
 * External Token Generation Service
 * Calls the external NI API Gateway to generate access token using merchant's oauth2_config
 */
async function generateExternalTokenService({ merchantInfo, reqId, order = null }) {
	try {
		const mockOrder = buildLogOrder({
			mid: merchantInfo?.mid || '',
			name: merchantInfo?.name || 'External Token Generation',
			reqId,
			order,
		});

		// await extraLogger(
		// 	reqId,
		// 	mockOrder,
		// 	{ reqId, mid: merchantInfo?.mid },
		// 	'generateExternalTokenService: Starting external token generation'
		// );

		// Get oauth2_config from merchant record
		const oauth2Config = merchantInfo?.oauth2_config || {};

		// Extract credentials from oauth2_config
		const client_id = oauth2Config.client_id;
		const client_secret = oauth2Config.client_secret;
		const grant_type = oauth2Config.grant_type;

		if (!client_id || !client_secret) {
			// await extraLogger(
			// 	reqId,
			// 	mockOrder,
			// 	{ reqId, mid: merchantInfo?.mid },
			// 	'generateExternalTokenService: Missing client credentials in oauth2_config',
			// 	'ERROR'
			// );

			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				error: 'invalid_configuration',
				error_description: 'Client credentials not found in merchant oauth2_config',
			};
		}

		// Encode credentials in base64

		// Prepare request body - using grant_type from oauth2_config
		const requestBody = {
			grant_type: grant_type,
			client_id: client_id,
			client_secret: client_secret,
		};
		// Make API call to external NI API Gateway using regular axios to avoid interceptor issues
		const tokenUrl = merchantInfo?.token_api;
		const response = await axios.post(tokenUrl, new URLSearchParams(requestBody).toString(), {
			headers: {
				'Content-Type': 'application/x-www-form-urlencoded',
			},
			metadata: {
				reqId,
				order: mockOrder,
				name: 'NI_External_Token',
				type: 'OAuth',
				steps: 'generateToken',
				evaluateResponse: (responseData) => {
					const isSuccess = responseData.access_token && responseData.token_type;
					return {
						customStatusCode: isSuccess ? StepStatus.SUCCESS : StepStatus.FAIL,
					};
				},
			},
		});

		// await extraLogger(
		// 	reqId,
		// 	mockOrder,
		// 	{
		// 		reqId,
		// 		statusCode: response.status,
		// 	},
		// 	'generateExternalTokenService: External API Request Successful'
		// );

		// await extraLogger(
		// 	reqId,
		// 	mockOrder,
		// 	response.data,
		// 	'generateExternalTokenService: External token generation completed successfully'
		// );

		// Return plaintext token for immediate use by calling service
		return {
			success: true,
			statusCode: response.status,
			data: {
				access_token: response.data.access_token,
				token_type: response.data.token_type,
				expires_in: response.data.expires_in,
			},
		};
	} catch (error) {
		const mockOrder = buildLogOrder({
			mid: merchantInfo?.mid || '',
			name: merchantInfo?.name || 'External Token Generation',
			reqId,
			order,
		});

		await extraLogger(
			reqId,
			mockOrder,
			{
				reqId,
				error: error.message,
				response: error.response?.data,
			},
			'generateExternalTokenService: External token generation failed',
			'ERROR'
		);

		if (error.response) {
			return {
				success: false,
				statusCode: error.response.status,
				data: error.response.data,
			};
		}

		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			error: 'server_error',
			error_description: 'External token generation failed',
		};
	}
}

module.exports = {
	balanceInquiryService,
	pointsRedeemService,
	cancelRedemptionService,
	generateTokenService,
	generateExternalTokenService,
	scheduleTokenAutoRefresh,
};
