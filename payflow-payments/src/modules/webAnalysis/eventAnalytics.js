const WebLog = require('../../database/models/webAnalyics'); // Adjust the path as necessary

// Function to log click events
const logClickEvent = async (orderId, event, eventData, eventReq, eventResponse, ua, ip) => {
	try {
		const logEntry = new WebLog({
			order_id: orderId,
			event: event,
			event_data: eventData,
			event_req: eventReq,
			event_response: eventResponse,
			useragent: ua,
			ipaddress: ip,
		});

		// Save the looing entry to the database
		await logEntry.save();
	} catch (error) {
		console.error('Error logging event:', error);
	}
};

module.exports = logClickEvent;
