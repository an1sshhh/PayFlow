jest.mock('./controller.js', () => ({ getPublicKey: jest.fn() }));

const { getPublicKey } = require('./controller.js');
const router = require('./route.js');

describe('checkout router', () => {
	it('exposes GET /checkout/public-key with exactly one handler and no auth middleware', () => {
		const layer = router.stack.find((l) => l.route?.path === '/checkout/public-key');
		expect(layer).toBeDefined();
		expect(layer.route.methods).toEqual({ get: true });
		expect(layer.route.stack).toHaveLength(1);
		expect(layer.route.stack[0].handle).toBe(getPublicKey);
	});

	it('exposes nothing else', () => {
		expect(router.stack.filter((l) => l.route)).toHaveLength(1);
	});
});
