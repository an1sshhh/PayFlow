module.exports.is_valid_ip = function (req, whitelist_ips) {
	// Extract IP address from request
	let req_ip = req;
	try {
		// Handle case where no IP could be extracted
		if (!req_ip) {
			return { status: false, req_ip: 'unknown' };
		}

		// Extract the first IP if x-forwarded-for contains multiple IPs
		if (req_ip.includes(',')) {
			req_ip = req_ip.split(',')[0].trim();
		}

		// Handle IPv6-mapped IPv4 addresses (::ffff:192.168.1.1 -> 192.168.1.1)
		if (req_ip.includes('::ffff:')) {
			req_ip = req_ip.replace('::ffff:', '');
		}

		// Handle localhost variations
		if (req_ip === '::1' || req_ip === '::') {
			req_ip = '127.0.0.1';
		}

		// Validate IP format (basic check for IPv4)
		if (isNaN(req_ip.toString().replace(/\./g, ''))) {
			req_ip = '127.0.0.1';
		}

		// If no whitelist provided, deny access
		if (!whitelist_ips?.length) {
			return { status: false, req_ip };
		}

		const check = whitelist_ips.map((data) => { //NOSONAR
			// Check if allow property is explicitly false (deny rule)
			if (data.allow === false) {
				return false;
			}

			// Validate that type field exists
			if (!data.type) {
				return false;
			}

			if (data.type === 'single') {
				if (!data.value) {
					return false;
				}

				const current_ip = req_ip.split('.');
				const value = data.value.trim().split('.');

				// Validate both IPs have 4 octets
				if (current_ip.length !== 4 || value.length !== 4) {
					return false;
				}

				// Compare each octet (supports wildcard *)
				for (let i = 0; i <= 3; i++) {
					if (value[i] !== '*' && Number(value[i]) !== Number(current_ip[i])) {
						return false;
					}
				}
				return true;
			}

			if (data.type === 'range') {
				if (!data.from || !data.to) {
					return false;
				}

				const current_ip = req_ip.split('.');
				const from = data.from.trim().split('.');
				const to = data.to.trim().split('.');

				// Validate all IPs have 4 octets
				if (current_ip.length !== 4 || from.length !== 4 || to.length !== 4) {
					return false;
				}

				// Check each octet is within range
				for (let i = 0; i <= 3; i++) {
					const currentOctet = Number(current_ip[i]);
					const fromOctet = Number(from[i]);
					const toOctet = Number(to[i]);

					if (currentOctet < fromOctet || currentOctet > toOctet) {
						return false;
					}
				}
				return true;
			}

			return false;
		});

		if (check.includes(true)) {
			return { status: true, req_ip };
		}
		return { status: false, req_ip };
	} catch (error) {
		console.log('is_valid_ip error ====>', error);
		return { status: false, req_ip };
	}
};
