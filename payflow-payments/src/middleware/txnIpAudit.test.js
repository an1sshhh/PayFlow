const { EventEmitter } = require('node:events');

jest.mock('../shared/utils/txnIpAudit.js', () => ({ recordTxnIpAudit: jest.fn() }));
jest.mock('../database/models/txnIpAudit.js', () => ({
	TXN_IP_AUDIT_TYPES: {
		INTENT: 'intent',
		REFUND: 'refund',
	},
}));

const { startTxnIpAudit } = require('./txnIpAudit.js');
const { recordTxnIpAudit } = require('../shared/utils/txnIpAudit.js');

const buildRes = ({ loggedReq } = {}) => {
	const res = new EventEmitter();
	res.writableEnded = true; // a normal, completed response unless a test says otherwise
	res.closed = false;
	res.locals = loggedReq ? { __payflowLog: { req: loggedReq } } : {};
	return res;
};

describe('startTxnIpAudit', () => {
	beforeEach(() => jest.clearAllMocks());

	it('does nothing for an unknown type or a missing mid', () => {
		const res = buildRes();
		startTxnIpAudit({ body: {} }, res, 'status_check', 'MID001');
		startTxnIpAudit({ body: {} }, res, 'intent', undefined);
		res.emit('finish');
		res.emit('close');
		expect(recordTxnIpAudit).not.toHaveBeenCalled();
	});

	it('writes nothing until the response finishes, then writes once with the given mid', () => {
		const req = { headers: {}, body: { merchant_order_token: 'mot-1' } };
		const res = buildRes({ loggedReq: { merchantOrderToken: 'mot-1' } });
		startTxnIpAudit(req, res, 'intent', 'MID001');
		expect(recordTxnIpAudit).not.toHaveBeenCalled();

		res.emit('finish');
		res.emit('close');
		expect(recordTxnIpAudit).toHaveBeenCalledTimes(1);
		expect(recordTxnIpAudit).toHaveBeenCalledWith({
			req,
			type: 'intent',
			order: { trans_id: undefined, merchant_order_token: 'mot-1', merchant: { mid: 'MID001' } },
		});
	});

	it('passes the IP whitelisting comment through to the row', () => {
		const res = buildRes();
		startTxnIpAudit({ body: { transaction_id: 'vp1' } }, res, 'refund', 'MID001', 'IP not whitelisted');
		res.emit('finish');

		expect(recordTxnIpAudit.mock.calls[0][0].comment).toBe('IP not whitelisted');
	});

	it('uses the order context the controller logged, so a created intent keeps its trans_id', () => {
		const res = buildRes();
		startTxnIpAudit({ headers: {}, body: { merchant_order_token: 'mot-1' } }, res, 'intent', 'MID001');
		// enrichLogWithOrder runs in the controller after validateMerchant.
		res.locals.__payflowLog = { req: { merchantOrderToken: 'mot-1', payflowTxnId: 'vp123' } };
		res.emit('finish');

		expect(recordTxnIpAudit.mock.calls[0][0].order).toMatchObject({ trans_id: 'vp123', merchant_order_token: 'mot-1' });
	});

	it('falls back to the refund transaction_id and drops a token that is only a copy of it', () => {
		const res = buildRes({ loggedReq: { merchantOrderToken: 'vp999', payflowTxnId: 'vp999' } });
		startTxnIpAudit({ headers: {}, body: { transaction_id: 'vp999' } }, res, 'refund', 'MID001');
		res.emit('finish');

		expect(recordTxnIpAudit.mock.calls[0][0].order).toMatchObject({
			trans_id: 'vp999',
			merchant_order_token: undefined,
		});
	});

	it('ignores non-scalar identifiers and keeps scalar ones exactly as sent', () => {
		const res = buildRes();
		startTxnIpAudit({ body: { merchant_order_token: { $ne: null }, transaction_id: ' vp1 ' } }, res, 'intent', 'M');
		res.emit('finish');

		expect(recordTxnIpAudit.mock.calls[0][0].order).toMatchObject({
			trans_id: ' vp1 ',
			merchant_order_token: undefined,
		});
	});

	it('still records when the client disconnects mid-request, once the pipeline ends the response', () => {
		const res = buildRes();
		res.writableEnded = false;
		const originalEnd = jest.fn();
		res.end = originalEnd;
		startTxnIpAudit({ body: { merchant_order_token: 'mot-1' } }, res, 'intent', 'MID001');

		res.emit('close'); // client gone, controller still creating the order
		expect(recordTxnIpAudit).not.toHaveBeenCalled();

		res.locals.__payflowLog = { req: { payflowTxnId: 'vp123' } };
		res.end('body');
		expect(originalEnd).toHaveBeenCalledWith('body');
		expect(recordTxnIpAudit).toHaveBeenCalledTimes(1);
		expect(recordTxnIpAudit.mock.calls[0][0].order.trans_id).toBe('vp123');
	});

	it('still records when the client had already disconnected before the audit was started', () => {
		const res = buildRes();
		res.writableEnded = false;
		res.closed = true;
		res.end = jest.fn();
		startTxnIpAudit({ body: { merchant_order_token: 'mot-1' } }, res, 'intent', 'MID001');

		res.end();
		expect(recordTxnIpAudit).toHaveBeenCalledTimes(1);
	});
});
