// Parse INDIGO_HEADERS from environment variable
const parseIndigoHeaders = () => {
	const defaultHeaders = {
		'Content-Security-Policy': "default-src111 'self'; object-src 'none'; form-action 'none'; report-to csp-endpoint;",
		'X-Content-Type-Options': 'nosniff',
		'Strict-Transport-Security': 'max-age=3153607; includeSubDomains; preload',
		'Cache-Control': 'max-age=900, must-revalidate',
	};

	if (!process.env.INDIGO_HEADERS) {
		return defaultHeaders;
	}

	try {
		const headers = {};
		// Split by | for segregation, then by : for key-value pairs
		const pairs = process.env.INDIGO_HEADERS.split('|');

		pairs.forEach((pair) => {
			const colonIndex = pair.indexOf(':');
			if (colonIndex > 0) {
				const key = pair.substring(0, colonIndex).trim();
				const value = pair.substring(colonIndex + 1).trim();
				if (key && value) {
					headers[key] = value;
				}
			}
		});

		return { ...defaultHeaders, ...headers };
	} catch (error) {
		console.warn('Error parsing INDIGO_HEADERS, using defaults:', error.message);
		return defaultHeaders;
	}
};

// INDIGO_HEADERS constant with security headers from environment variable
const INDIGO_HEADERS = parseIndigoHeaders();

const securityHeaders = (req, res, next) => {
	if (req.body?.additional_info?.merchant_view_url) {
		// Dynamic CSP based on host
		const hostPolicy = `default-src 'self' ${req.headers.host} *.${req.headers.host}`;

		// Get CSP from INDIGO_HEADERS and combine with host policy
		const indigoCSP = INDIGO_HEADERS['Content-Security-Policy'];
		const combinedCSP = `${hostPolicy}; ${indigoCSP.replace(/default-src\s+'self';\s*/, '')}`;

		// Set security headers using INDIGO_HEADERS
		res.append('Content-Security-Policy', combinedCSP);
		res.append('Cache-Control', INDIGO_HEADERS['Cache-Control']); // Override for merchant view
		res.append('X-Content-Type-Options', INDIGO_HEADERS['X-Content-Type-Options']);
		res.setHeader('Strict-Transport-Security', INDIGO_HEADERS['Strict-Transport-Security']);
	}

	next();
};

module.exports = securityHeaders;
