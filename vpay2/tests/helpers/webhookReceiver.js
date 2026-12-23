const http = require('http');

/**
 * A real HTTP server on 127.0.0.1:<random port> that plays the merchant's webhook endpoint in
 * cross-module tests. Every request is recorded with its headers and exact raw body, so a test can
 * verify the X-PayFlow-Signature itself.
 *
 *   const receiver = await startWebhookReceiver((request, n) => (n === 1 ? { status: 500 } : { status: 200 }));
 *   ... create an endpoint with receiver.url ...
 *   await receiver.close();
 *
 * @param {(request: { headers: object, rawBody: string, body: object|null, at: number },
 *          count: number) => { status: number, body?: string }} [respond] decides the answer to the
 *        n-th request (1-based); default 200
 * @returns {Promise<{ url: string, requests: object[], close: () => Promise<void> }>}
 */
async function startWebhookReceiver(respond = () => ({ status: 200 })) {
	const requests = [];
	const server = http.createServer((req, res) => {
		const chunks = [];
		req.on('data', (chunk) => chunks.push(chunk));
		req.on('end', () => {
			const rawBody = Buffer.concat(chunks).toString('utf8');
			let body = null;
			try {
				body = JSON.parse(rawBody);
			} catch {
				body = null;
			}
			const request = { headers: req.headers, rawBody, body, at: Date.now() };
			requests.push(request);
			const answer = respond(request, requests.length) || { status: 200 };
			res.writeHead(answer.status, { 'Content-Type': 'text/plain' });
			res.end(answer.body ?? '');
		});
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address();
	return {
		url: `http://127.0.0.1:${port}/payflow-events`,
		requests,
		close: () =>
			new Promise((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}

module.exports = { startWebhookReceiver };
