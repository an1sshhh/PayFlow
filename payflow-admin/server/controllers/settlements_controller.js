
const merchants = require("../models/merchant");
const order_model = require("../models/order_model");
const settlements = require("../models/settlements");

module.exports = async (req, res) => {
    try {
        const merchantsData = await merchants.find(
            { status: 'A' },
            { settlement_cycle: 1, rolling_reserve: 1, rolling_reserve_type: 1, rolling_reserve_days: 1, name: 1 }
        );
        for (const mrt of merchantsData) {
            const orders = await order_model.find({ merchant: mrt._id, status: 'CAPTURED' });
            if (!orders || !orders.length) continue;
            let settlementsData = {
                code: 'ABC1234',
                merchant: mrt._id,
                merchant_name: mrt.name,
                from_date: new Date(),
                to_date: new Date(),
                transactions: [],
                total_amount: 0,
                total_tdr: 0,
                total_tax: 0
            };
            for (const ord of orders) {
                const tdr_percent = ord.fees_details?.percent_fees || 0;
                const tdr_fixed = ord.fees_details?.fixed_fees || 0;
                const tdr_total = ord.fees_details?.total_tdr || 0;
                const tax = ord.fees_details?.tax || 0;
                settlementsData.transactions.push({
                    id: ord.trans_id,
                    order_id: ord.merchant_order_token,
                    payment_type: ord.payment_method_details?.type || '',
                    amount: ord.amount / 100,
                    tdr_percent,
                    tdr_fixed,
                    tdr_total,
                    tax
                });
                settlementsData.total_tdr += tdr_total;
                settlementsData.total_tax += tax;
                settlementsData.total_amount += ord.amount / 100;
            }
            settlementsData.total_amount = settlementsData.total_amount - (settlementsData.total_tdr + settlementsData.total_tax);
            await new settlements(settlementsData).save();
        }
        if (res) res.send({ status: true });
    } catch (err) {
        if (res) res.send({ status: false, error: err.message });
    }
};