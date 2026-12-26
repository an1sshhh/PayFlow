const { v4: uuidv4 } = require('uuid');

const {
	formatTimestamp,
	isEndpointEnabled,
	logWithEnrichment,
	getStep,
	omitServerAttachedFields,
	requestHeadersForLog,
	responseHeadersForLog,
} = require('../shared/utils');

// A caller-supplied reqId is printed into a bracket-delimited line, so only a plain token is
// accepted: anything with `]`, `[` or a newline could forge or break log lines.
const SAFE_REQ_ID = /^[\w-]{1,64}$/;

// A rendered page is HTML; logging it adds tens of KB and no information beyond "a page was sent".
const HTML_BODY = /^\s*<(!doctype|html)/i;

const loggableBody = (body) => {
	if (typeof body === 'string' && HTML_BODY.test(body)) {
		return { contentType: 'text/html', bytes: Buffer.byteLength(body) };
	}
	return body;
};

// Log preparation that runs on the request path. Whatever goes wrong in it costs a log field, never
// the request.
const safely = (fn, fallback) => {
	try {
		return fn();
	} catch (error) {
		console.error('centralizedLogger: log preparation failed:', error?.message);
		return fallback;
	}
};

// The request line should show what the client sent. This logger keeps a reference to req.body, and
// validateMerchant and its siblings attach the merchant record to that same object afterwards, so
// the line would otherwise carry every acquirer credential. Run when the response goes out, it
// covers both the body captured here and any body a controller handed to enrichLogWithOrder. The
// merchant's identity moves to the structured slot, which is all a failed request has to find it by.
const finalizeRequestLog = (req, res) => {
	const requestLog = res.locals.__payflowLog.req;
	if (!requestLog.merchantId && req.body?.merchant?.mid) {
		requestLog.merchantId = req.body.merchant.mid;
	}
	requestLog.rawMessage = omitServerAttachedFields(requestLog.rawMessage);
};

exports.centralizedLogger = (req, res, next) => {
	const reqTimestamp = new Date();
	const apiEndPoint = req.originalUrl;
	const queryReqId = req.query.reqId;
	req.requestId = typeof queryReqId === 'string' && SAFE_REQ_ID.test(queryReqId) ? queryReqId : uuidv4();

	// Check if the endpoint is enabled for logging
	if (!isEndpointEnabled(apiEndPoint)) {
		return next(); // Skip logging if the endpoint is not in the config
	}

	// Format the timestamp to 'YYYY-MM-DD HH:mm:ss'
	const formattedTimestamp = formatTimestamp(reqTimestamp);

	// Extract user's IP address
	const ipAddress = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'Unknown IP';

	// Extract user agent
	const userAgent = {
		agent: req.headers['user-agent'] || 'Unknown User Agent',
		ipAddress: ipAddress,
	};

	const step = getStep(apiEndPoint, 'req');

	// Start logging with only request data
	res.locals.__payflowLog = {
		req: {
			step,
			reqId: req.requestId,
			apiEndPoint,
			userAgent: userAgent,
			orderId: req.body?.orderId || req.params?.orderId || '',
			title: `${step}: ${formattedTimestamp}`,
			type: 'req',
			timestamp: reqTimestamp.toISOString(),
			rawMessage: {
				body: req.body || req.query || req.params?.orderId || {},
			},
			// Every header the client sent; credential headers are masked (see requestHeadersForLog).
			// requestHeadersForLog does not throw, but this runs before next(), so a request must not
			// depend on that: it would lose its headers in the log, nothing else.
			extraData: { method: req.method, headers: safely(() => requestHeadersForLog(req), {}) },
		},
		res: null,
		reqStartTime: reqTimestamp.getTime(), // For duration
	};

	// Logs the pair of lines once the response has been handed to Node. Doing it afterwards is what
	// makes the response headers complete (Content-Length, ETag, Date, ...), and a failure here must
	// never turn into a failed response, so it is contained.
	const logResponse = (buildResponseLog) => {
		try {
			const log = res.locals.__payflowLog;
			// Logged already: send() calls itself again for an object body
			if (log.res || log.skip) return;
			finalizeRequestLog(req, res);
			const resTimestamp = new Date();
			const duration = resTimestamp.getTime() - log.reqStartTime;
			log.res = {
				...log.req,
				...buildResponseLog(resTimestamp, duration),
				type: 'res',
				timestamp: resTimestamp.toISOString(),
				apiResTime: duration,
			};
			// Log both request and response with enriched fields
			logWithEnrichment(log);
		} catch (error) {
			console.error('centralizedLogger: failed to log the response:', error?.message);
		}
	};

	// Intercept the response body
	const originalSend = res.send.bind(res);
	const originalRedirect = res.redirect.bind(res);

	res.send = function (body) {
		// Skip Kibana req/res logging when explicitly suppressed (e.g. status check limit exceeded)
		if (res.locals.__payflowLog?.skip) {
			return originalSend(body);
		}

		try {
			return originalSend(body);
		} finally {
			logResponse((resTimestamp) => {
				const stepRes = getStep(apiEndPoint, 'res');
				const { rawMessageForRes } = res.locals.__payflowLog.req;
				return {
					step: stepRes,
					title: `${stepRes}: ${formatTimestamp(resTimestamp)}`,
					statusCode: res.statusCode,
					extraData: { headers: responseHeadersForLog(res) },
					rawMessage: rawMessageForRes ? rawMessageForRes : loggableBody(body),
				};
			});
		}
	};

	res.redirect = function (status, url) {
		// Handle optional status argument: if only one argument is given, it's the URL, and status defaults to 302.
		let redirectUrl;
		let statusCode;

		if (typeof status === 'number') {
			statusCode = status;
			redirectUrl = url;
		} else {
			statusCode = 302; // Default redirect status
			redirectUrl = status;
		}

		try {
			// Call the original redirect method
			if (typeof status === 'number') {
				return originalRedirect(status, url);
			}
			return originalRedirect(status);
		} finally {
			logResponse((resTimestamp, duration) => {
				const stepRes = getStep(apiEndPoint, 'res');
				const redirectInfo = {
					timeTaken: `${duration} ms`,
					statusCode: statusCode,
					redirectUrl: redirectUrl,
				};
				return {
					step: stepRes,
					title: `${stepRes}: ${formatTimestamp(resTimestamp)} (Redirect)`,
					statusCode: statusCode,
					extraData: { ...redirectInfo, headers: responseHeadersForLog(res) },
					rawMessage: {
						message: `Redirecting to ${redirectUrl}`,
						...redirectInfo,
					},
				};
			});
		}
	};

	next();
};
