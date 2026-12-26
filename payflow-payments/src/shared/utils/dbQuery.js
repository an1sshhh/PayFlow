const orderJourney = require('../../database/models/orderJourney');

// Basic User Agent information extractor (no external libraries)
const getBasicUserAgentInfo = (uaString) => { //NOSONAR
	if (!uaString) {
		return { browser: 'Unknown', os: 'Unknown', device: 'Unknown' };
	}

	let browser = 'Unknown';
	let os = 'Unknown';
	let device = 'Desktop'; // Default assumption

	// Simplified browser detection
	if (uaString.includes('Firefox/')) browser = 'Firefox';
	else if (uaString.includes('Edg/'))
		browser = 'Edge'; // Must be before Chrome
	else if (uaString.includes('Chrome/') && !uaString.includes('Chromium/')) browser = 'Chrome';
	else if (uaString.includes('Chromium/')) browser = 'Chromium';
	else if (uaString.includes('Safari/') && !uaString.includes('Chrome/') && !uaString.includes('Chromium/'))
		browser = 'Safari';
	else if (uaString.includes('MSIE ') || uaString.includes('Trident/')) browser = 'IE';
	else if (uaString.includes('Opera') || uaString.includes('OPR/')) browser = 'Opera';

	// Simplified OS detection
	if (uaString.includes('Windows NT')) os = 'Windows';
	else if (uaString.includes('Mac OS X') || uaString.includes('Macintosh')) os = 'MacOS';
	else if (uaString.includes('Android')) {
		os = 'Android';
		device = 'Mobile';
	} else if (uaString.includes('iPhone')) {
		os = 'iOS';
		device = 'Mobile';
	} else if (uaString.includes('iPad')) {
		os = 'iOS';
		device = 'Tablet';
	} else if (uaString.includes('Linux')) os = 'Linux'; // Generic Linux

	// Refine device type if not already set by OS detection
	if (device === 'Desktop') {
		// Only if not already mobile/tablet from OS
		if (uaString.match(/Mobi/i))
			device = 'Mobile'; // General mobile keyword
		else if (uaString.match(/Tablet/i) && os !== 'iOS') device = 'Tablet'; // General tablet keyword, avoid re-classifying iPad
	}

	return { browser, os, device };
};

const saveJourny = async (orderid, title, req, failure_reason) => {
	if (!orderid || !title) {
		throw new Error('Order ID and title are required.');
	}
	if (!req) {
		throw new Error('Request object is required.');
	}

	let rawUserAgent = null;
	let ip = null;
	let basicUAInfo = { browser: 'Unknown', os: 'Unknown', device: 'Unknown' };

	if (req.headers?.['user-agent']) {
		rawUserAgent = req.headers['user-agent']; // Store raw user-agent string
		basicUAInfo = getBasicUserAgentInfo(rawUserAgent);
	}

	if (req?.socket?.remoteAddress) {
		ip = req.socket.remoteAddress;
	} else if (req.ip) {
		// Fallback for Express req.ip
		ip = req.ip;
	}

	try {
		await new orderJourney({
			orderid: orderid,
			title: title,
			useragent: basicUAInfo, // Save the raw user-agent string to DB
			ipaddress: ip,
			failure_reason: failure_reason
		}).save();
		return true;
	} catch (error) {
		console.error('Error saving journey to database:', error);
		throw new Error('Failed to save journey data.'); // Or re-throw the original error
	}
};

module.exports = {
	saveJourny,
};
