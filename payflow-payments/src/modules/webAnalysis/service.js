const logClickEvent = require('../analytics/event_analytics');

async function log(orderId, event, eventData, eventReq, eventRes, ua, ip) {
	return logClickEvent(orderId, event, eventData, eventReq, eventRes, ua, ip);
}

module.exports = { log };
