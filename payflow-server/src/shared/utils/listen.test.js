const http = require('http');

const express = require('express');

const { listen } = require('./listen.js');

describe('listen', () => {
	it('gives the server once it listens, and rejects when the port is taken', async () => {
		const first = await listen(express(), 0);
		try {
			expect(first).toBeInstanceOf(http.Server);
			await expect(listen(express(), first.address().port)).rejects.toMatchObject({ code: 'EADDRINUSE' });
		} finally {
			await new Promise((resolve) => first.close(resolve));
		}
	});
});
