const order_model = require("../models/order_model");
const xlsPoints = require("../models/xlsPoints");
const merchant = require("../models/merchant");
const order_logs = require("../models/order_logs");
const config = require("../config");
const axios = require("axios");

class RefundService {

    async getEligibleOrdersForRefund() {
        const refundTime = new Date(Date.now() - config.refundTime * 60 * 60 * 1000);

        // Fetch all orders matching the basic criteria
        const orders = await order_model.find({
            status: "CAPTURED",
            amount: 100,
            prev_amount: { $exists: true, $ne: null },
            $or: [
                { createdAt: { $gte: refundTime } },
                { updatedAt: { $gte: refundTime } }
            ]
        }).lean();

        // Filter orders based on xlsPoints condition using JavaScript
        const eligibleOrders = [];

        for (const order of orders) {
            // Fetch xlsPoints data for this order
            const xlsPointsData = await xlsPoints.findOne({ orderId: order._id }).lean();

            // Check if xlsPointsData exists and has required fields
            if (xlsPointsData?.used != null && xlsPointsData?.ratio != null) {

                let isEligible = false;

                // If conversionType is POINT_TO_POINT, only check if amount is 100
                if (xlsPointsData.conversionType === "POINT_TO_POINT") {
                    isEligible = order.amount === 100;
                } else {
                    // Apply the condition: (prev_amount / 100) - (used * ratio) <= 0
                    const calculatedValue = (order.prev_amount / 100) - (xlsPointsData.used * xlsPointsData.ratio);
                    isEligible = calculatedValue <= 0;
                }

                if (isEligible) {
                    eligibleOrders.push({
                        _id: order._id,
                        amount: order.amount,
                        prev_amount: order.prev_amount,
                        trans_id: order.trans_id,
                        merchant: order.merchant,
                        xlsPoints: xlsPointsData
                    });
                }
            }
        }

        return eligibleOrders;
    }

    async getMerchantCredentials(mid) {
        const merchantData = await merchant.findOne({ mid: mid }).lean();
        return merchantData;
    }
    async processRefund(order) {
        try {
            const { trans_id, amount, merchant: orderMerchant, _id } = order;

            if (!orderMerchant?.mid) {
                return { success: false, trans_id, reason: "Missing merchant MID" };
            }

            // Fetch merchant details from merchant table to get password
            const merchantData = await this.getMerchantCredentials(orderMerchant.mid);

            if (!merchantData?.password) {
                return { success: false, trans_id, reason: "Merchant not found or password missing" };
            }

            const refundAmount = amount;
            const url = `${config.hosted_page_url}/api/payment/refund`;

            const requestPayload = {
                transaction_id: trans_id,
                amount: refundAmount
            };


            const response = await axios.post(url, requestPayload, {
                headers: {
                    'mid': merchantData.mid,
                    'password': merchantData.password,
                    'Content-Type': 'application/json'
                }
            });
            // Log successful refund
            await this.logRefundAttempt(_id, trans_id, 'success', {
                request: requestPayload,
                response: response.data
            });

            return { success: true, trans_id, data: response.data };
        } catch (error) {
            const errorData = error.response?.data ?? error.message;

            // Log failed refund
            await this.logRefundAttempt(order._id, order.trans_id, 'failed', {
                request: {
                    transaction_id: order.trans_id,
                    amount: order.amount
                },
                error: errorData
            });

            return { success: false, trans_id: order.trans_id, error: errorData };
        }
    }

    async logRefundAttempt(orderId, transId, status, data) {
        try {
            const now = new Date();
            const formattedDate = now.toISOString().slice(0, 19).replace('T', ' ');

            const logEntry = new order_logs({
                orderid: orderId,
                title: `Refund ${status} ${formattedDate}`,
                rawdata: {
                    body: data
                }
            });

            await logEntry.save();
        } catch (error) {
        }
    }
}


module.exports = RefundService;
