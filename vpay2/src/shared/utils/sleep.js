/** @param {number} ms @returns {Promise<void>} resolves after `ms` milliseconds */
function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = { sleep };
