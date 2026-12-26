/**
 * The country data must be loaded when the module is required. Without the
 * preload() call at the bottom of geoip.js every lookup returns null, and every
 * IP-country check (Block User Country, Issuer Country, risk score) silently
 * lets the request through.
 */

'use strict';

const geoip = require('./geoip.js');

describe('geoip country lookup', () => {
	it('resolves an IPv4 address to its country', () => {
		expect(geoip.lookup('8.8.8.8')?.country).toBe('US');
	});

	it('resolves an IPv4-mapped IPv6 address, as Node reports it', () => {
		expect(geoip.lookup('::ffff:8.8.8.8')?.country).toBe('US');
	});

	it('returns null for a private or loopback address', () => {
		expect(geoip.lookup('127.0.0.1')).toBeNull();
		expect(geoip.lookup('10.0.0.1')).toBeNull();
	});
});
