const PollStatusService = require("../sevices/pollstatus");

module.exports.execute = async () => {
    const pollStatusService = new PollStatusService();
    
    try {
        // Get orders that need polling
        const orders = await pollStatusService.getOrdersForPolling();
        
        // Create webhook tracking data
        const webook_data = await pollStatusService.createWebhookData(orders.length);
        
        // Process each order
        for await (let order of orders) {
            await pollStatusService.processOrder(order);
        }
        
        // Update webhook status to finished
        await pollStatusService.updateWebhookStatus(webook_data._id, "FINISHED");
        
        return { "status": "finish" };
        
    } catch (error) {
        console.error("Error in pollstatus controller:", error);
        throw error;
    }
}
