const { callGateway } = require('./gatewayCall.js');
const AppLogger = require('../../shared/loggers/AppLogger.js');
const { GatewayOperation } = require('../../types/gatewayOutcome.js');

/** Every warning of callGateway() names the payment, the refund, the merchant and the gateway. */
describe('callGateway log lines', () => {
	const about = { merchantId: 'mer_1', paymentId: 'pay_1', refundId: 'ref_1' };
	const client = { operationTimeoutMs: 10 };

	it.each([
		['no usable credentials', { ok: false, reason: 'NO_ENTRY', message: 'none' }, () => undefined],
		['no answer in time', { ok: true, client }, () => new Promise(() => {})],
		['a client that throws', { ok: true, client }, () => Promise.reject(new Error('boom'))],
	])('%s', async (_name, resolved, invoke) => {
		const lines = [];
		for (const level of ['warn', 'error']) {
			jest.spyOn(AppLogger, level).mockImplementation((data, raw) => lines.push({ data, raw }));
		}
		await callGateway('razorpay', GatewayOperation.REFUND, 'req_1', invoke, { ...about, resolved });
		expect(lines).toHaveLength(1);
		expect(lines[0].data).toMatchObject({ ...about, gatewayCode: 'razorpay', reqId: 'req_1' });
		expect(lines[0].raw).toMatchObject({ ...about, gatewayCode: 'razorpay', operation: GatewayOperation.REFUND });
	});
});
