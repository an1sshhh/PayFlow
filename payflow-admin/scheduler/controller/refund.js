const RefundService = require("../sevices/refund");

module.exports.execute = async () => {
    const refundService = new RefundService();

    try {
        // Get eligible orders for refund
        const eligibleOrders = await refundService.getEligibleOrdersForRefund();


        // Process refunds for eligible orders
        if (eligibleOrders.length > 0) {
            const results = [];
            for (const order of eligibleOrders) {
                const result = await refundService.processRefund(order);
                results.push(result);
            }


            return { status: "finish", processed: results.length, successful: results.filter(r => r.success).length };
        } else {
            return { status: "finish", processed: 0, successful: 0 };
        }

    } catch (error) {
        console.error("Error in refund controller:", error);
        throw error;
    }
}
