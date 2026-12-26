// razorpaySubscriptionNonseamless.test.js
const { RazorpaySubscriptionNonSeamlessClient } = require('./index.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');

jest.mock('../../../../../shared/axios/axiosLogger.js');

describe('RazorpaySubscriptionNonSeamlessClient', () => {
	let client;
	let cred;

	beforeEach(() => {
		client = new RazorpaySubscriptionNonSeamlessClient();

		cred = {
			RAZORPAY_AUTHENTICATION: 'auth-token',
			RAZORPAY_URL: 'https://api.razorpay.com/v1',
			MID: 'mid',
			PASSWORD: 'pwd',
		};
		jest.clearAllMocks();
	});

	describe('createPlan', () => {
		it('successfully posts to /plans', async () => {
			const order = { period: 'monthly', interval: 1, amount: 500 };
			axios.post.mockResolvedValue({ data: { id: 'plan_1' } });
			const res = await client.createPlan(order, cred);

			expect(axios.post).toHaveBeenCalledWith(
				'https://api.razorpay.com/v1/plans',
				{ period: 'monthly', interval: 1, amount: 500 },
				expect.objectContaining({ headers: expect.any(Object) })
			);
			expect(res.status).toBe(true);
			expect(res.acq_resp.id).toBe('plan_1');
		});

		it('validates missing period', async () => {
			const order = { interval: 2, amount: 500 };
			const res = await client.createPlan(order, cred);
			expect(res.status).toBe(false);
			expect(res.message).toMatch(/Please enter period/);
		});

		it('handles API error', async () => {
			const order = { period: 'weekly', interval: 1 };
			const err = new Error('Fail');
			err.response = { data: { error: { description: 'Oops' } } };
			axios.post.mockRejectedValue(err);

			const res = await client.createPlan(order, cred);
			expect(res.status).toBe(false);
			expect(res.message).toBe('Oops');
		});
	});

	describe('fetchPlan', () => {
		it('fetches single plan', async () => {
			const req = { body: { plan_id: 'p123' } };
			axios.get.mockResolvedValue({ data: { id: 'p123' } });

			const res = await client.fetchPlan(req, cred);
			expect(axios.get).toHaveBeenCalledWith('https://api.razorpay.com/v1/plans/p123', expect.any(Object));
			expect(res.status).toBe(true);
		});

		it('fetches list when none provided', async () => {
			const req = { body: {} };
			axios.get.mockResolvedValue({ data: { items: [] } });

			await client.fetchPlan(req, cred);
			expect(axios.get).toHaveBeenCalledWith('https://api.razorpay.com/v1/plans?count=100', expect.any(Object));
		});

		it('handles fetchPlan error', async () => {
			const err = new Error('404');
			err.response = { data: { error: { description: 'Not found' } } };
			axios.get.mockRejectedValue(err);

			const res = await client.fetchPlan({ body: { plan_id: 'x' } }, cred);
			expect(res.status).toBe(false);
			expect(res.message).toBe('Not found');
		});
	});

	describe('createSubscription', () => {
		it('posts to /subscriptions', async () => {
			const order = { plan_id: 'p1', customer_notify: 1 };
			axios.post.mockResolvedValue({ data: { id: 's1' } });

			const res = await client.createSubscription(order, cred);
			expect(axios.post).toHaveBeenCalledWith('https://api.razorpay.com/v1/subscriptions', order, expect.any(Object));
			expect(res.acq_resp.id).toBe('s1');
		});

		it('handles createSubscription error', async () => {
			const err = new Error('Bad');
			err.response = { data: { error: { description: 'Invalid' } } };
			axios.post.mockRejectedValue(err);

			const res = await client.createSubscription({ plan_id: 'x' }, cred);
			expect(res.status).toBe(false);
			expect(res.message).toBe('Invalid');
		});
	});

	describe('cancelSubscription', () => {
		it('cancels with POST', async () => {
			const req = { body: { subscription_id: 's1' } };
			axios.post.mockResolvedValue({ data: { status: 'cancelled' } });

			const res = await client.cancelSubscription(req, cred);
			expect(axios.post).toHaveBeenCalledWith(
				'https://api.razorpay.com/v1/subscriptions/s1/cancel',
				{},
				expect.any(Object)
			);
			expect(res.status).toBe(true);
		});

		it('handles cancel error', async () => {
			const err = new Error('Nope');
			err.response = { data: { error: { description: 'Not found' } } };
			axios.post.mockRejectedValue(err);

			const res = await client.cancelSubscription({ body: { subscription_id: 'x' } }, cred);
			expect(res.status).toBe(false);
			expect(res.message).toBe('Not found');
		});
	});

	describe('updateSubscription', () => {
		it('patches to /subscriptions/:id', async () => {
			const req = { body: { subscription_id: 's1', plan_id: 'p2' } };
			axios.patch.mockResolvedValue({ data: { status: 'active' } });

			const res = await client.updateSubscription(req, cred);
			expect(axios.patch).toHaveBeenCalledWith(
				'https://api.razorpay.com/v1/subscriptions/s1',
				{ plan_id: 'p2' },
				expect.any(Object)
			);
			expect(res.status).toBe(true);
		});

		it('handles update error', async () => {
			const err = new Error('Err');
			err.response = { data: { error: { description: 'Bad plan' } } };
			axios.patch.mockRejectedValue(err);

			const res = await client.updateSubscription({ body: { subscription_id: 'x' } }, cred);
			expect(res.message).toBe('Bad plan');
		});
	});

	describe('fetchSubscription', () => {
		it('gets a single subscription', async () => {
			const req = { body: { subscription_id: 's1' } };
			axios.get.mockResolvedValue({ data: { id: 's1' } });

			const res = await client.fetchSubscription(req, cred);
			expect(axios.get).toHaveBeenCalledWith('https://api.razorpay.com/v1/subscriptions/s1', expect.any(Object));
			expect(res.status).toBe(true);
		});

		it('gets list when none provided', async () => {
			const req = { body: {} };
			axios.get.mockResolvedValue({ data: { items: [] } });

			await client.fetchSubscription(req, cred);
			expect(axios.get).toHaveBeenCalledWith('https://api.razorpay.com/v1/subscriptions?count=100', expect.any(Object));
		});
	});

	describe('pauseSubscription & resumeSubscription', () => {
		it('pauses successfully', async () => {
			const req = { body: { subscription_id: 's1' } };
			axios.post.mockResolvedValue({ data: { status: 'paused' } });
			const res = await client.pauseSubscription(req, cred);
			expect(axios.post).toHaveBeenCalledWith(
				'https://api.razorpay.com/v1/subscriptions/s1/pause',
				{},
				expect.any(Object)
			);
			expect(res.acq_resp.status).toBe('paused');
		});

		it('resumes successfully', async () => {
			const req = { body: { subscription_id: 's1' } };
			axios.post.mockResolvedValue({ data: { status: 'active' } });
			const res = await client.resumeSubscription(req, cred);
			expect(axios.post).toHaveBeenCalledWith(
				'https://api.razorpay.com/v1/subscriptions/s1/resume',
				{},
				expect.any(Object)
			);
			expect(res.acq_resp.status).toBe('active');
		});
	});

	describe('subscriptionInvoice', () => {
		it('fetches invoices', async () => {
			const req = { body: { subscription_id: 's1' } };
			axios.get.mockResolvedValue({ data: { items: [] } });

			const res = await client.subscriptionInvoice(req, cred);
			expect(axios.get).toHaveBeenCalledWith(
				'https://api.razorpay.com/v1/invoices?subscription_id=s1',
				expect.any(Object)
			);
			expect(res.status).toBe(true);
		});
	});

	describe('fetchPendingUpdate & cancelUpdate', () => {
		it('retrieves scheduled changes', async () => {
			const req = { body: { subscription_id: 's1' } };
			axios.get.mockResolvedValue({ data: { items: [] } });
			const res = await client.fetchPendingUpdate(req, cred);
			expect(axios.get).toHaveBeenCalledWith(
				'https://api.razorpay.com/v1/subscriptions/s1/retrieve_scheduled_changes',
				expect.any(Object)
			);
			expect(res.acq_resp.items).toBeInstanceOf(Array);
		});

		it('cancels scheduled changes', async () => {
			const req = { body: { subscription_id: 's1' } };
			axios.post.mockResolvedValue({ data: { status: 'active' } });
			const res = await client.cancelUpdate(req, cred);
			expect(axios.post).toHaveBeenCalledWith(
				'https://api.razorpay.com/v1/subscriptions/s1/cancel_scheduled_changes',
				{},
				expect.any(Object)
			);
			expect(res.status).toBe(true);
		});
	});

	describe('deleteOffer', () => {
		it('deletes an offer', async () => {
			const req = { body: { subscription_id: 's1', offer_id: 'o1' } };
			axios.delete.mockResolvedValue({ data: { success: true } });

			const res = await client.deleteOffer(req, cred);
			expect(axios.delete).toHaveBeenCalledWith('https://api.razorpay.com/v1/subscriptions/s1/o1', expect.any(Object));
			expect(res.acq_resp.success).toBe(true);
		});
	});

	describe('add-ons (createAddOn, fetchAddOn, deleteAddOn)', () => {
		it('creates an add-on', async () => {
			const req = { body: { subscription_id: 's1', item: { name: 'A', amount: 100 } } };
			axios.post.mockResolvedValue({ data: { id: 'a1' } });
			const res = await client.createAddOn(req, cred);
			expect(axios.post).toHaveBeenCalledWith(
				'https://api.razorpay.com/v1/subscriptions/s1/addons',
				{ item: { name: 'A', amount: 100 } },
				expect.any(Object)
			);
			expect(res.acq_resp.id).toBe('a1');
		});

		it('fetches an add-on', async () => {
			const req = { body: { addOn_id: 'a1' } };
			axios.get.mockResolvedValue({ data: { id: 'a1' } });
			const res = await client.fetchAddOn(req, cred);
			expect(axios.get).toHaveBeenCalledWith('https://api.razorpay.com/v1/addons/a1', expect.any(Object));
			expect(res.status).toBe(true);
		});

		it('deletes an add-on', async () => {
			const req = { body: { addOn_id: 'a1' } };
			axios.delete.mockResolvedValue({ data: { success: true } });
			const res = await client.deleteAddOn(req, cred);
			expect(axios.delete).toHaveBeenCalledWith('https://api.razorpay.com/v1/addons/a1', expect.any(Object));
			expect(res.acq_resp.success).toBe(true);
		});
	});
});
