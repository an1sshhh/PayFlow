jest.mock('../loggers/AppLogger.js', () => ({ info: jest.fn(), error: jest.fn() }));
jest.mock('./timezone.js', () => ({
	getTimezoneAdjustedTime: jest.fn().mockResolvedValue({ timezone: 'UTC', formattedTime: 'now' }),
}));

const {
	compactAcquirerResult,
	compactRenderData,
	enrichLogWithOrder,
	omitServerAttachedFields,
	requestHeadersForLog,
	responseHeadersForLog,
	summarizeAcquirerPriority,
} = require('./logger.js');

describe('compactRenderData', () => {
	it('keeps only the view name and error message of a render payload', () => {
		const result = {
			success: true,
			statusCode: 200,
			render_type: 'render',
			render_data: { view_name: 'nexus-checkout', order: { amount: 800 }, offers: new Array(50).fill({ id: 1 }) },
		};

		expect(compactRenderData(result)).toEqual({
			success: true,
			statusCode: 200,
			render_type: 'render',
			render_data: { view_name: 'nexus-checkout' },
		});
	});

	it('keeps the error message of an error page', () => {
		const compacted = compactRenderData({
			render_data: { view_name: 'error', errormsg: 'Acquirer processing failed' },
		});
		expect(compacted.render_data).toEqual({ view_name: 'error', errormsg: 'Acquirer processing failed' });
	});

	it('does not mutate its input and passes through anything without render_data', () => {
		const result = { render_data: { view_name: 'v', order: { a: 1 } } };
		compactRenderData(result);
		expect(result.render_data.order).toEqual({ a: 1 });

		const plain = { success: false, message: 'x' };
		expect(compactRenderData(plain)).toBe(plain);
		expect(compactRenderData('text')).toBe('text');
		expect(compactRenderData(null)).toBeNull();
	});
});

describe('compactAcquirerResult', () => {
	const result = {
		success: true,
		data: {
			status_code: 'CAPTURED',
			message: 'Payment captured',
			acquirer_transaction_id: 'txn-1',
			payment_type: { type: 'card', card_details: { brand: 'VISA' } },
			raw_response: {
				status: 'CAPTURED',
				amount: 800,
				_links: { self: { href: 'https://acq.test/x' } },
				paymentMethods: ['VISA', 'MASTERCARD'],
				note: 'n'.repeat(500),
			},
		},
	};

	it('reduces raw_response to scalar fields and leaves the normalised fields intact', () => {
		const compacted = compactAcquirerResult(result);

		expect(compacted.success).toBe(true);
		expect(compacted.data.status_code).toBe('CAPTURED');
		expect(compacted.data.payment_type).toEqual({ type: 'card', card_details: { brand: 'VISA' } });
		expect(compacted.data.raw_response.status).toBe('CAPTURED');
		expect(compacted.data.raw_response.amount).toBe(800);
		expect(compacted.data.raw_response._links).toBe('[object:1 keys]');
		expect(compacted.data.raw_response.paymentMethods).toBe('[array:2]');
		expect(compacted.data.raw_response.note).toMatch(/^n{200}\.\.\.\[TRUNCATED:500chars\]$/);
	});

	it('is much smaller than the original for a nested acquirer body', () => {
		const big = { success: true, data: { raw_response: { status: 'OK', nested: { blob: 'x'.repeat(4000) } } } };
		expect(JSON.stringify(compactAcquirerResult(big)).length).toBeLessThan(JSON.stringify(big).length / 10);
	});

	it('also compacts a top-level raw_response and does not mutate its input', () => {
		const refund = { success: true, raw_response: { status: 'OK', meta: { a: 1 } } };
		expect(compactAcquirerResult(refund).raw_response).toEqual({ status: 'OK', meta: '[object:1 keys]' });
		expect(refund.raw_response.meta).toEqual({ a: 1 });
	});

	it('returns values it cannot interpret unchanged', () => {
		const date = new Date();
		expect(compactAcquirerResult(undefined)).toBeUndefined();
		expect(compactAcquirerResult('text')).toBe('text');
		expect(compactAcquirerResult({ at: date }).at).toBe(date);
	});
});

describe('summarizeAcquirerPriority', () => {
	it('drops the credential block and keeps the ordering information', () => {
		const summary = summarizeAcquirerPriority([
			{
				identifier: 'a1',
				name: '66b0',
				proprity: 1,
				type: 'URBANLEDGER_SEAMLESS',
				credential: { mid: 'secret-mid', 'public-key': 'pk' },
				status: true,
			},
		]);

		expect(summary).toEqual([{ identifier: 'a1', name: '66b0', type: 'URBANLEDGER_SEAMLESS', proprity: 1 }]);
		expect(JSON.stringify(summary)).not.toContain('secret-mid');
	});

	it('passes a non-array through unchanged', () => {
		expect(summarizeAcquirerPriority(undefined)).toBeUndefined();
	});
});

describe('enrichLogWithOrder', () => {
	it('stores a compacted render payload as the response raw message', async () => {
		const res = { locals: { __payflowLog: { req: { step: 'PayFlow_Merchant_Capture_Req' } } } };

		await enrichLogWithOrder(
			{ _id: 'order-1', merchant: { id: 'm1' } },
			res,
			{ orderId: 'order-1' },
			{ success: true, render_data: { view_name: 'nexus-checkout', order: { amount: 800 } } },
			'SUCCESS'
		);

		expect(res.locals.__payflowLog.req.rawMessageForRes.render_data).toEqual({ view_name: 'nexus-checkout' });
		expect(res.locals.__payflowLog.req.rawMessage).toEqual({ orderId: 'order-1' });
	});
});

describe('omitServerAttachedFields', () => {
	const merchant = { mid: 'm1', hash_secret: 'secret', acquirers: [{ credential: { API_KEY: 'k' } }] };

	it('removes the merchant record from a body', () => {
		expect(omitServerAttachedFields({ amount: '2000', merchant })).toEqual({ amount: '2000' });
	});

	it('removes it inside the { body } and { reqData } wrappers controllers use', () => {
		expect(omitServerAttachedFields({ body: { amount: '2000', merchant }, orderId: 'o1' })).toEqual({
			body: { amount: '2000' },
			orderId: 'o1',
		});
		expect(omitServerAttachedFields({ reqData: { amount: '2000', merchant } })).toEqual({
			reqData: { amount: '2000' },
		});
	});

	it("leaves a deeper key of the same name alone, since that is the client's own data", () => {
		const body = { additional_info: { merchant: { note: 'client supplied' } } };
		expect(omitServerAttachedFields({ body })).toEqual({ body });
	});

	it('does not mutate its input and passes non-objects through', () => {
		const message = { body: { merchant } };
		omitServerAttachedFields(message);
		expect(message.body.merchant).toBe(merchant);

		expect(omitServerAttachedFields('text')).toBe('text');
		expect(omitServerAttachedFields(undefined)).toBeUndefined();
		const params = new URLSearchParams('a=1');
		expect(omitServerAttachedFields(params)).toBe(params);
	});
});

describe('requestHeadersForLog', () => {
	const build = (rawHeaders) => ({ rawHeaders });

	it('keeps the original header names and values', () => {
		expect(requestHeadersForLog(build(['mid', 'm1', 'Content-Type', 'application/json', 'Accept', '*/*']))).toEqual({
			mid: 'm1',
			'Content-Type': 'application/json',
			Accept: '*/*',
		});
	});

	it.each(['password', 'Password', 'Authorization', 'Proxy-Authorization', 'Cookie'])(
		'fully masks the %s header whatever its length',
		(name) => {
			const headers = requestHeadersForLog(build([name, 'a-very-long-secret-value-that-must-not-leak-0123456789']));
			expect(headers[name]).toBe('********');
		}
	);

	it('masks a credential header of any length to the same fixed mask', () => {
		expect(requestHeadersForLog(build(['password', 'x']))).toEqual({ password: '********' });
		expect(requestHeadersForLog(build(['password', 'x'.repeat(40)]))).toEqual({ password: '********' });
	});

	it('joins a repeated header and does not repeat a mask', () => {
		const headers = requestHeadersForLog(
			build(['X-Forwarded-For', '1.1.1.1', 'X-Forwarded-For', '2.2.2.2', 'Cookie', 'a=1', 'Cookie', 'b=2'])
		);
		expect(headers).toEqual({ 'X-Forwarded-For': '1.1.1.1, 2.2.2.2', Cookie: '********' });
	});

	it('cuts a very long value', () => {
		const headers = requestHeadersForLog(build(['Referer', 'x'.repeat(700)]));
		expect(headers.Referer).toBe(`${'x'.repeat(500)}...(+200 chars)`);
	});

	it('falls back to req.headers when there are no raw headers', () => {
		expect(requestHeadersForLog({ headers: { mid: 'm1', cookie: 'sid=1' } })).toEqual({
			mid: 'm1',
			cookie: '********',
		});
	});

	it('copes with a header named like an Object property', () => {
		const headers = requestHeadersForLog(build(['constructor', 'a', '__proto__', 'b']));
		expect(Object.keys(headers)).toEqual(['constructor', '__proto__']);
		expect(headers.constructor).toBe('a');
	});

	it('returns an empty object for a request without headers', () => {
		expect(requestHeadersForLog({})).toEqual({});
		expect(requestHeadersForLog(undefined)).toEqual({});
	});
});

describe('responseHeadersForLog', () => {
	it('reads the headers Node wrote, including the ones it adds itself', () => {
		const res = {
			_header:
				'HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: 198\r\n' +
				'Date: Mon, 26 Oct 2026 10:07:46 GMT\r\nConnection: keep-alive\r\nKeep-Alive: timeout=5\r\n\r\n',
		};

		expect(responseHeadersForLog(res)).toEqual({
			'Content-Type': 'application/json; charset=utf-8',
			'Content-Length': '198',
			Date: 'Mon, 26 Oct 2026 10:07:46 GMT',
			Connection: 'keep-alive',
			'Keep-Alive': 'timeout=5',
		});
	});

	it('keeps the colons inside a value and masks Set-Cookie completely', () => {
		const res = {
			_header:
				'HTTP/1.1 302 Found\r\nLocation: https://merchant.test:8443/done?a=1\r\nSet-Cookie: sid=abc; HttpOnly\r\n\r\n',
		};

		expect(responseHeadersForLog(res)).toEqual({
			Location: 'https://merchant.test:8443/done?a=1',
			'Set-Cookie': '********',
		});
	});

	it('falls back to getHeaders() before the header block exists', () => {
		const res = { getHeaders: () => ({ 'content-type': 'text/html', 'set-cookie': ['a=1', 'b=2'], 'x-count': 3 }) };

		expect(responseHeadersForLog(res)).toEqual({
			'content-type': 'text/html',
			'set-cookie': '********',
			'x-count': '3',
		});
	});

	it('returns an empty object when there is nothing to read', () => {
		expect(responseHeadersForLog({})).toEqual({});
		expect(responseHeadersForLog(undefined)).toEqual({});
	});
});

describe('log preparation helpers never throw', () => {
	let errorSpy;
	beforeEach(() => {
		errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
	});
	afterEach(() => errorSpy.mockRestore());

	// An object that blows up on any inspection, standing in for whatever odd value reaches a log call
	const hostile = () =>
		new Proxy(
			{},
			{
				getPrototypeOf() {
					throw new Error('hostile');
				},
				ownKeys() {
					throw new Error('hostile');
				},
				get() {
					throw new Error('hostile');
				},
			}
		);
	const hostileArray = () =>
		new Proxy([{ credential: { API_KEY: 'must-not-appear' } }], {
			get() {
				throw new Error('hostile');
			},
		});

	it('compactRenderData hands the value back unchanged', () => {
		const value = hostile();
		expect(() => compactRenderData(value)).not.toThrow();
		expect(compactRenderData(value)).toBe(value);
	});

	it('compactAcquirerResult hands the value back unchanged', () => {
		const value = hostile();
		expect(compactAcquirerResult(value)).toBe(value);
	});

	it('summarizeAcquirerPriority falls back to a placeholder, never to the credentials', () => {
		const result = summarizeAcquirerPriority(hostileArray());
		expect(result).toBe('[acquirer list unavailable]');
		expect(JSON.stringify(result)).not.toContain('must-not-appear');
	});

	it('omitServerAttachedFields falls back to a placeholder, never to the unfiltered body', () => {
		expect(omitServerAttachedFields(hostile())).toBe('[request body omitted]');
	});

	it('the header helpers fall back to an empty object', () => {
		const req = {
			get rawHeaders() {
				throw new Error('hostile');
			},
		};
		const res = {
			get _header() {
				throw new Error('hostile');
			},
		};
		expect(requestHeadersForLog(req)).toEqual({});
		expect(responseHeadersForLog(res)).toEqual({});
	});

	it('says what failed, so a broken helper is not silent', () => {
		omitServerAttachedFields(hostile());
		expect(errorSpy).toHaveBeenCalledWith('omitServerAttachedFields: log preparation failed:', 'hostile');
	});

	it('enrichLogWithOrder still completes when preparing the response message fails', async () => {
		const res = { locals: { __payflowLog: { req: { step: 'S' } } } };
		await expect(
			enrichLogWithOrder({ _id: 'o1', merchant: { id: 'm1' } }, res, { orderId: 'o1' }, hostile(), 'SUCCESS')
		).resolves.not.toThrow();
		expect(res.locals.__payflowLog.req.merchantOrderToken).toBeUndefined();
		expect(res.locals.__payflowLog.req.orderId).toBe('o1');
	});
});
