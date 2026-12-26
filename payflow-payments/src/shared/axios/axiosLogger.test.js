jest.mock('../utils/index.js', () => ({
	formatTimestamp: () => 'ts',
	enrichLogWithOrderAxios: jest.fn(() => ({ payflowTxnId: 'T1' })),
	logWithEnrichment: jest.fn(),
}));

const axios = require('axios');

const { AxiosApiCall } = require('./axiosLogger.js');
const { logWithEnrichment } = require('../utils/index.js');

const metadata = (evaluateResponse) => ({
	order: { _id: 'o1' },
	name: 'TEST',
	type: 'SL',
	steps: 'Status',
	evaluateResponse,
});

beforeEach(() => {
	jest.clearAllMocks();
});

describe('AxiosApiCall — error path', () => {
	it('uses the custom status code when the acquirer did answer', async () => {
		const client = AxiosApiCall({
			adapter: (config) =>
				Promise.reject(
					new axios.AxiosError('Bad Request', 'ERR_BAD_REQUEST', config, null, {
						status: 400,
						data: { status: 'DECLINED' },
						headers: {},
						config,
					})
				),
		});

		await expect(
			client.get('http://acq.test/status', { metadata: metadata((data) => ({ customStatusCode: data.status })) })
		).rejects.toMatchObject({ code: 'ERR_BAD_REQUEST' });

		const errorLog = logWithEnrichment.mock.calls.map(([log]) => log.res).find((res) => res?.type === 'axiosError');
		expect(errorLog).toMatchObject({ statusCode: 400, status: 'DECLINED' });
	});
});
