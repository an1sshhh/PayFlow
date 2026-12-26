/**
 * Starts the HTTP server. Express hands a failed listen (port in use, no permission) to the callback
 * instead of throwing it, so the callback must look at its argument.
 * @param {import('express').Express} app
 * @param {number} port
 * @returns {Promise<import('http').Server>} once it accepts connections; rejects when it cannot listen
 */
function listen(app, port) {
	return new Promise((resolve, reject) => {
		const server = app.listen(port, (error) => (error ? reject(error) : resolve(server)));
	});
}

module.exports = { listen };
