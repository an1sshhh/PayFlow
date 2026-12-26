const axios = require('../../../../../shared/axios/axiosLogger.js');
const { HttpStatus } = require('../../../../../types/enums/httpStatusCode.js');
const { AcqName, Type, Steps } = require('../../acqNames.js');
const IAcquirerClient = require('../../IAcquirerClient.js');

class RazorpaySubscriptionNonSeamlessClient extends IAcquirerClient {

	// Helper method to safely extract credential values
	getCredentialValue(credential, key) {
		try {
			// Try multiple access patterns
			return (
				credential[key] ||
				credential.get?.(key) || // Mongoose document getter
				credential.toObject?.()?.[key] || // Convert Mongoose doc to plain object
				Object.getOwnPropertyDescriptor(credential, key)?.value ||
				JSON.parse(JSON.stringify(credential))[key]
			); // Force serialization/deserialization
		} catch (error) {
			console.error(`Error accessing credential key ${key}:`, error);
			return undefined;
		}
	}

	// Helper method to handle common error response structure
	handleError(err, req) {
		const message = err.response?.data?.error?.description || err.message;
		const acqDown = err.isAxiosError && !err.response;
		const errorResp = err.response?.data || {};

		return {
			status: false,
			acq_req: req,
			acq_resp: errorResp,
			message: message,
			status_code: err.response?.data?.error?.code || HttpStatus.BAD_REQUEST,
			acquirer_down: acqDown,
		};
	}

	async createPlan(reqId, order, credential) {
		const auth = this.getCredentialValue(credential, 'RAZORPAY_AUTHENTICATION');
		const baseUrl = this.getCredentialValue(credential, 'RAZORPAY_URL') || 'https://api.razorpay.com/v1';

		// Validate that auth exists
		if (!auth) {
			console.error('RAZORPAY_AUTHENTICATION not found in credential');
			console.error('Credential JSON:', JSON.stringify(credential, null, 2));

			// Last resort - iterate through all properties
			console.log('All credential properties:');
			for (let key in credential) {
				console.log(`${key}:`, credential[key]);
			}

			return {
				status: false,
				acq_req: order,
				acq_resp: {},
				message: 'RAZORPAY_AUTHENTICATION is missing from credentials',
				status_code: HttpStatus.BAD_REQUEST,
			};
		}

		try {
			// Remove merchant_order_token from the request payload sent to Razorpay
			const { merchant_order_token, merchant, ...sendReq } = order; // eslint-disable-line no-unused-vars

			// Validate required fields
			const period = ['daily', 'weekly', 'monthly', 'quarterly', 'yearly'];
			if (!sendReq.period || !period.includes(sendReq.period)) {
				return {
					status: false,
					acq_req: sendReq,
					acq_resp: {},
					message: 'Please enter period as: ' + period.join(', '),
					status_code: HttpStatus.BAD_REQUEST,
				};
			}

			if (!sendReq.interval) {
				return {
					status: false,
					acq_req: sendReq,
					acq_resp: {},
					message: 'Please enter interval',
					status_code: HttpStatus.BAD_REQUEST,
				};
			}

			const response = await axios.post(`${baseUrl}/plans`, sendReq, {
				headers: { Authorization: auth, 'Content-Type': 'application/json' },
				metadata: { reqId, order: sendReq, name: AcqName.razorpay, type: Type.nonseamless, steps: Steps.createPlan },
			});

			const plan = response.data;
			return {
				status: true,
				acq_req: sendReq,
				acq_resp: plan,
				message: `${plan.id} plan has created`,
				status_code: HttpStatus.OK,
			};
		} catch (err) {
			return this.handleError(err, order);
		}
	}

	async fetchPlan(reqId, req, credential) {
		const auth = this.getCredentialValue(credential, 'RAZORPAY_AUTHENTICATION');
		const baseUrl = this.getCredentialValue(credential, 'RAZORPAY_URL') || 'https://api.razorpay.com/v1';
		const planId = req.body?.plan_id || req.plan_id;
		const count = req.body?.count || req.count || 100;
		const url = planId ? `${baseUrl}/plans/${planId}` : `${baseUrl}/plans?count=${count}`;

		try {
			const response = await axios.get(url, {
				headers: { Authorization: auth, 'Content-Type': 'application/json' },
				metadata: { reqId, req, name: AcqName.razorpay, type: Type.nonseamless, steps: Steps.fetchPlan },
			});

			return {
				status: true,
				acq_resp: response.data,
				message: 'Plan fetch Successfully',
				status_code: HttpStatus.OK,
			};
		} catch (err) {
			return this.handleError(err, req);
		}
	}

	async createSubscription(reqId, order, credential) {
		const auth = this.getCredentialValue(credential, 'RAZORPAY_AUTHENTICATION');
		const baseUrl = this.getCredentialValue(credential, 'RAZORPAY_URL') || 'https://api.razorpay.com/v1';

		try {
			const { merchant_order_token, merchant, ...sendReq } = order; // eslint-disable-line no-unused-vars
			const response = await axios.post(`${baseUrl}/subscriptions`, sendReq, {
				headers: { Authorization: auth, 'Content-Type': 'application/json' },
				metadata: {
					reqId,
					order: sendReq,
					name: AcqName.razorpay,
					type: Type.nonseamless,
					steps: Steps.createSubscription,
				},
			});
			return {
				status: true,
				acq_req: sendReq,
				acq_resp: response.data,
				message: 'Subscription created successfully',
				status_code: HttpStatus.OK,
			};
		} catch (err) {
			return this.handleError(err, order);
		}
	}

	async cancelSubscription(reqId, req, credential) {
		const auth = this.getCredentialValue(credential, 'RAZORPAY_AUTHENTICATION');
		const baseUrl = this.getCredentialValue(credential, 'RAZORPAY_URL') || 'https://api.razorpay.com/v1';
		const subId = req.body?.subscription_id || req.subscription_id;
		const { merchant_order_token, merchant, subscription_id, ...sendReq } = req.body || req; // eslint-disable-line no-unused-vars

		try {
			const response = await axios.post(`${baseUrl}/subscriptions/${subId}/cancel`, sendReq, {
				headers: { Authorization: auth, 'Content-Type': 'application/json' },
				metadata: { req: sendReq, name: AcqName.razorpay, type: Type.nonseamless, steps: Steps.cancelSubscription },
			});

			return {
				status: true,
				acq_req: sendReq,
				acq_resp: response.data,
				message: 'Subscription Cancelled',
				status_code: HttpStatus.OK,
			};
		} catch (err) {
			return this.handleError(err, req);
		}
	}

	async updateSubscription(reqId, req, credential) {
		const auth = this.getCredentialValue(credential, 'RAZORPAY_AUTHENTICATION');
		const baseUrl = this.getCredentialValue(credential, 'RAZORPAY_URL') || 'https://api.razorpay.com/v1';
		const subId = req.body?.subscription_id || req.subscription_id;
		const { merchant_order_token, merchant, subscription_id, ...sendReq } = req.body || req; // eslint-disable-line no-unused-vars

		try {
			const response = await axios.patch(`${baseUrl}/subscriptions/${subId}`, sendReq, {
				headers: { Authorization: auth, 'Content-Type': 'application/json' },
				metadata: { req: sendReq, name: AcqName.razorpay, type: Type.nonseamless, steps: Steps.updateSubscription },
			});
			return {
				status: true,
				acq_req: sendReq,
				acq_resp: response.data,
				message: 'Subscription updated successfully',
				status_code: HttpStatus.OK,
			};
		} catch (err) {
			return this.handleError(err, req);
		}
	}

	async fetchSubscription(reqId, req, credential) {
		const auth = this.getCredentialValue(credential, 'RAZORPAY_AUTHENTICATION');
		const baseUrl = this.getCredentialValue(credential, 'RAZORPAY_URL') || 'https://api.razorpay.com/v1';
		const subId = req.body?.subscription_id || req.subscription_id;
		const count = req.body?.count || req.count || 100;
		const url = subId ? `${baseUrl}/subscriptions/${subId}` : `${baseUrl}/subscriptions?count=${count}`;

		try {
			const response = await axios.get(url, {
				headers: { Authorization: auth, 'Content-Type': 'application/json' },
				metadata: { req, name: AcqName.razorpay, type: Type.nonseamless, steps: Steps.fetchSubscription },
			});

			return {
				status: true,
				acq_req: req,
				acq_resp: response.data,
				message: 'Subscription fetched successfully',
				status_code: HttpStatus.OK,
			};
		} catch (err) {
			return this.handleError(err, req);
		}
	}

	async pauseSubscription(reqId, req, credential) {
		const auth = this.getCredentialValue(credential, 'RAZORPAY_AUTHENTICATION');
		const baseUrl = this.getCredentialValue(credential, 'RAZORPAY_URL') || 'https://api.razorpay.com/v1';
		const subId = req.body?.subscription_id || req.subscription_id;
		const { merchant_order_token, subscription_id, ...sendReq } = req.body || req; // eslint-disable-line no-unused-vars

		try {
			const response = await axios.post(`${baseUrl}/subscriptions/${subId}/pause`, sendReq, {
				headers: { Authorization: auth, 'Content-Type': 'application/json' },
				metadata: { req: sendReq, name: AcqName.razorpay, type: Type.nonseamless, steps: Steps.pauseSubscription },
			});

			return {
				status: true,
				acq_req: sendReq,
				acq_resp: response.data,
				message: 'Subscription paused successfully',
				status_code: HttpStatus.OK,
			};
		} catch (err) {
			return this.handleError(err, req);
		}
	}

	async resumeSubscription(reqId, req, credential) {
		const auth = this.getCredentialValue(credential, 'RAZORPAY_AUTHENTICATION');
		const baseUrl = this.getCredentialValue(credential, 'RAZORPAY_URL') || 'https://api.razorpay.com/v1';
		const subId = req.body?.subscription_id || req.subscription_id;
		const { merchant_order_token, subscription_id, ...sendReq } = req.body || req; // eslint-disable-line no-unused-vars

		try {
			const response = await axios.post(`${baseUrl}/subscriptions/${subId}/resume`, sendReq, {
				headers: { Authorization: auth, 'Content-Type': 'application/json' },
				metadata: { req: sendReq, name: AcqName.razorpay, type: Type.nonseamless, steps: Steps.resumeSubscription },
			});

			return {
				status: true,
				acq_req: sendReq,
				acq_resp: response.data,
				message: 'Subscription resumed successfully',
				status_code: HttpStatus.OK,
			};
		} catch (err) {
			return this.handleError(err, req);
		}
	}

	async subscriptionInvoice(reqId, req, credential) {
		const auth = this.getCredentialValue(credential, 'RAZORPAY_AUTHENTICATION');
		const baseUrl = this.getCredentialValue(credential, 'RAZORPAY_URL') || 'https://api.razorpay.com/v1';
		const subId = req.body?.subscription_id || req.subscription_id;

		try {
			const response = await axios.get(`${baseUrl}/invoices?subscription_id=${subId}`, {
				headers: { Authorization: auth, 'Content-Type': 'application/json' },
				metadata: { req, name: AcqName.razorpay, type: Type.nonseamless, steps: Steps.subscriptionInvoice },
			});

			return {
				status: true,
				acq_req: req,
				acq_resp: response.data,
				message: 'Invoices fetched successfully',
				status_code: HttpStatus.OK,
			};
		} catch (err) {
			return this.handleError(err, req);
		}
	}

	async fetchPendingUpdate(reqId, req, credential) {
		const auth = this.getCredentialValue(credential, 'RAZORPAY_AUTHENTICATION');
		const baseUrl = this.getCredentialValue(credential, 'RAZORPAY_URL') || 'https://api.razorpay.com/v1';
		const subId = req.body?.subscription_id || req.subscription_id;

		try {
			const response = await axios.get(`${baseUrl}/subscriptions/${subId}/retrieve_scheduled_changes`, {
				headers: { Authorization: auth, 'Content-Type': 'application/json' },
				metadata: { req, name: AcqName.razorpay, type: Type.nonseamless, steps: Steps.fetchPendingUpdate },
			});

			return {
				status: true,
				acq_req: req,
				acq_resp: response.data,
				message: 'Pending updates fetched successfully',
				status_code: HttpStatus.OK,
			};
		} catch (err) {
			return this.handleError(err, req);
		}
	}

	async cancelUpdate(reqId, req, credential) {
		const auth = this.getCredentialValue(credential, 'RAZORPAY_AUTHENTICATION');
		const baseUrl = this.getCredentialValue(credential, 'RAZORPAY_URL') || 'https://api.razorpay.com/v1';
		const subId = req.body?.subscription_id || req.subscription_id;
		const { merchant_order_token, subscription_id, ...sendReq } = req.body || req; // eslint-disable-line no-unused-vars

		try {
			const response = await axios.post(`${baseUrl}/subscriptions/${subId}/cancel_scheduled_changes`, sendReq, {
				headers: { Authorization: auth, 'Content-Type': 'application/json' },
				metadata: { req: sendReq, name: AcqName.razorpay, type: Type.nonseamless, steps: Steps.cancelUpdate },
			});

			return {
				status: true,
				acq_req: sendReq,
				acq_resp: response.data,
				message: 'Scheduled changes cancelled successfully',
				status_code: HttpStatus.OK,
			};
		} catch (err) {
			return this.handleError(err, req);
		}
	}

	async deleteOffer(reqId, req, credential) {
		const auth = this.getCredentialValue(credential, 'RAZORPAY_AUTHENTICATION');
		const baseUrl = this.getCredentialValue(credential, 'RAZORPAY_URL') || 'https://api.razorpay.com/v1';
		const { subscription_id, offer_id } = req.body || req;

		try {
			const response = await axios.delete(`${baseUrl}/subscriptions/${subscription_id}/${offer_id}`, {
				headers: { Authorization: auth, 'Content-Type': 'application/json' },
				metadata: { req, name: AcqName.razorpay, type: Type.nonseamless, steps: Steps.deleteOffer },
			});

			return {
				status: true,
				acq_req: req,
				acq_resp: response.data,
				message: 'Offer deleted successfully',
				status_code: HttpStatus.OK,
			};
		} catch (err) {
			return this.handleError(err, req);
		}
	}

	async createAddOn(reqId, req, credential) {
		const auth = this.getCredentialValue(credential, 'RAZORPAY_AUTHENTICATION');
		const baseUrl = this.getCredentialValue(credential, 'RAZORPAY_URL') || 'https://api.razorpay.com/v1';
		const subId = req.body?.subscription_id || req.subscription_id;
		const { merchant_order_token, merchant, subscription_id, ...sendReq } = req.body || req; // eslint-disable-line no-unused-vars

		try {
			const response = await axios.post(`${baseUrl}/subscriptions/${subId}/addons`, sendReq, {
				headers: { Authorization: auth, 'Content-Type': 'application/json' },
				metadata: { req: sendReq, name: AcqName.razorpay, type: Type.nonseamless, steps: Steps.createAddOn },
			});
			return {
				status: true,
				acq_req: sendReq,
				acq_resp: response.data,
				message: 'Add-on created successfully',
				status_code: HttpStatus.OK,
			};
		} catch (err) {
			return this.handleError(err, req);
		}
	}

	async fetchAddOn(reqId, req, credential) {
		const auth = this.getCredentialValue(credential, 'RAZORPAY_AUTHENTICATION');
		const baseUrl = this.getCredentialValue(credential, 'RAZORPAY_URL') || 'https://api.razorpay.com/v1';
		const addOnId = req.body?.addOn_id || req.addOn_id;
		const count = req.body?.count || req.count || 100;
		const url = addOnId ? `${baseUrl}/addons/${addOnId}` : `${baseUrl}/addons?count=${count}`;

		try {
			const response = await axios.get(url, {
				headers: { Authorization: auth, 'Content-Type': 'application/json' },
				metadata: { req, name: AcqName.razorpay, type: Type.nonseamless, steps: Steps.fetchAddOn },
			});
			return {
				status: true,
				acq_req: req,
				acq_resp: response.data,
				message: 'Add-on fetched successfully',
				status_code: HttpStatus.OK,
			};
		} catch (err) {
			return this.handleError(err, req);
		}
	}

	async deleteAddOn(reqId, req, credential) {
		const auth = this.getCredentialValue(credential, 'RAZORPAY_AUTHENTICATION');
		const baseUrl = this.getCredentialValue(credential, 'RAZORPAY_URL') || 'https://api.razorpay.com/v1';
		const { addOn_id } = req.body || req;
		try {
			const response = await axios.delete(`${baseUrl}/addons/${addOn_id}`, {
				headers: { Authorization: auth, 'Content-Type': 'application/json' },
				metadata: { req, name: AcqName.razorpay, type: Type.nonseamless, steps: Steps.deleteAddOn },
			});

			return {
				status: true,
				acq_req: req,
				acq_resp: response.data,
				message: 'AddOn deleted successfully',
				status_code: HttpStatus.OK,
			};
		} catch (err) {
			return this.handleError(err, req);
		}
	}
}

module.exports = { RazorpaySubscriptionNonSeamlessClient };
