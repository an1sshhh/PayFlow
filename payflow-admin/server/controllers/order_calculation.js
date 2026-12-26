
const merchant_model = require("../models/merchant");
const acquirer_model = require("../models/acquirer");
const exchange_rates = require("../models/exchange_rates");


module.exports.calculateMerchant_tdr = async (order_data) => {
    if (!order_data) return {};
    const merchant_data = await merchant_model.findById(order_data.merchant.id, { services: 1 });
    if (!merchant_data) return {};
    let fees_details = { percent_fees: 0, fixed_fees: 0, total_tdr: 0, tax: 0 };
    try {
        const type = order_data.payment_method_details?.type;
        if (type) {
            if (type === "UPI") {
                fees_details = checkUPITdr(merchant_data.services?.upis || {}, order_data.amount, fees_details);
            } else if (type === "WL") {
                fees_details = checkWalletTdr(merchant_data.services?.wallets || {}, order_data.amount, fees_details, order_data.payment_method_details);
            } else if (type === "NETBANKING") {
                fees_details = checkNBTdr(merchant_data.services?.banks || {}, order_data.amount, fees_details, order_data.payment_method_details);
            } else if (type === "CARD") {
                fees_details = checkCardTdr(merchant_data.services || {}, order_data.amount, fees_details);
            }
        } else {
            const arr_fee_details = [
                checkUPITdr(merchant_data.services?.upis || {}, order_data.amount, fees_details),
                checkWalletTdr(merchant_data.services?.wallets || {}, order_data.amount, fees_details),
                checkNBTdr(merchant_data.services?.banks || {}, order_data.amount, fees_details),
                checkCardTdr(merchant_data.services || {}, order_data.amount, fees_details)
            ];
            fees_details = getMax(arr_fee_details, "total_tdr");
        }
        return fees_details;
    } catch (e) { //NOSONAR
        return {};//NOSONAR
    }
};
function checkUPITdr(fees_info, ord_amount, fees_details) {
    return calculateFees(ord_amount / 100, fees_info, fees_details);
}
function checkWalletTdr(arr_fees_info, ord_amount, fees_details, payment_method_details) {
    if (payment_method_details?.provider && arr_fees_info.methods?.[payment_method_details.provider]) {
        return calculateFees(ord_amount / 100, arr_fees_info.methods[payment_method_details.provider], fees_details);
    }
    const final_fee = Object.values(arr_fees_info.methods || {}).map(wallet =>
        calculateFees(ord_amount / 100, wallet, fees_details)
    );
    return getMax(final_fee, "total_tdr");
}
function checkNBTdr(arr_fees_info, order, fees_details, payment_method_details) {
    if (payment_method_details?.bank_code && arr_fees_info.methods?.[payment_method_details.bank_code]) {
        return calculateFees(order / 100, arr_fees_info.methods[payment_method_details.bank_code], fees_details);
    }
    const final_fee = Object.values(arr_fees_info.methods || {}).map(bank =>
        calculateFees(order / 100, bank, fees_details)
    );
    return getMax(final_fee, "total_tdr");
}
function checkCardTdr(arr_fees_info, order, fees_details) {
    const final_fee = [];
    if (arr_fees_info.creditcards?.methods) {
        for (const method of Object.values(arr_fees_info.creditcards.methods)) {
            final_fee.push(calculateFees(order.amount / 100, method, fees_details));
        }
    }
    if (arr_fees_info.debitcards?.methods) {
        for (const method of Object.values(arr_fees_info.debitcards.methods)) {
            final_fee.push(calculateFees(order.amount / 100, method, fees_details));
        }
    }
    return getMax(final_fee, "total_tdr");
}

function calculateFees(amount, fees_info, fees_details) {
    if (!fees_info.percentfees) {
        if (amount > Number.parseFloat(fees_info.above)) {
            fees_details.percent_fees = fees_info.abovetype === "percent"
                ? Math.max(fees_details.percent_fees, (amount * fees_info.abovecharge) / 100)
                : Math.max(fees_details.percent_fees, fees_info.abovecharge);
        } else {
            fees_details.percent_fees = fees_info.belowtype === "percent"
                ? Math.max(fees_details.percent_fees, (amount * fees_info.belowcharge) / 100)
                : Math.max(fees_details.percent_fees, fees_info.belowcharge);
        }
        fees_details.fixed_fees = Math.max(fees_details.fixed_fees, Number.parseFloat(fees_info.fixedfees));
        fees_details.total_tdr = fees_details.percent_fees + fees_details.fixed_fees;
        fees_details.tax = Math.max(fees_details.tax, (fees_details.total_tdr * fees_info.gst) / 100);
    } else {
        fees_details.percent_fees = (amount * fees_info.percentfees) / 100;
        fees_details.fixed_fees = fees_info.fixedfees ? Number.parseFloat(fees_info.fixedfees) : 0;
        fees_details.total_tdr = fees_details.percent_fees + fees_details.fixed_fees;
        fees_details.tax = (fees_details.total_tdr * fees_info.gst) / 100;
    }
    return fees_details;
}
function getMax(arr, prop) {
    return arr.reduce((max, item) => {
        if (!item) return max;
        return (!max || parseFloat(item[prop]) > parseFloat(max[prop])) ? item : max;
    }, null);
}

module.exports.calculateMerchant_surcharge = async (order_data, merchant_info) => {
    if (!order_data) return {};
    try {
        return await checkSurcharge(order_data, merchant_info);
    } catch { //NOSONAR
        return {};
    }
};

async function checkSurcharge(order, merchant_info) {
    const fees_details = { percent_amount: 0, fixed_amount: 0, old_amount: 0 };
    if (merchant_info.surcharge_percentfees && !merchant_info.surcharge_fixedfees) {
        fees_details.old_amount = order.amount;
        fees_details.percent_amount = (order.amount * Number(merchant_info.surcharge_percentfees)) / 100;
        order.amount += fees_details.percent_amount;
    } else if (merchant_info.surcharge_fixedfees && !merchant_info.surcharge_percentfees) {
        fees_details.old_amount = order.amount;
        fees_details.fixed_amount = Number(merchant_info.surcharge_fixedfees * 100);
        order.amount += fees_details.fixed_amount;
    } else if (merchant_info.surcharge_percentfees && merchant_info.surcharge_fixedfees) {
        fees_details.percent_amount = (order.amount * Number(merchant_info.surcharge_percentfees)) / 100;
        fees_details.fixed_amount = Number(merchant_info.surcharge_fixedfees * 100);
        fees_details.old_amount = order.amount;
        order.amount += fees_details.percent_amount + fees_details.fixed_amount;
    }
    order.surcharge_details = fees_details;
    return order;
}

module.exports.calculateAcquirer_tdr = async (order_data) => {
    if (!order_data) return {};
    const acquirer_data = await acquirer_model.findById(order_data.acquirer_id, { services: 1 });
    if (!acquirer_data) return {};
    let fees_details = { percent_fees: 0, fixed_fees: 0, total_tdr: 0, tax: 0 };
    try {
        const type = order_data.payment_method_details?.type;
        if (type) {
            if (type === "UPI") {
                fees_details = checkUPITdr(acquirer_data.services?.upis || {}, order_data.amount, fees_details);
            } else if (type === "WL") {
                fees_details = checkWalletTdr(acquirer_data.services?.wallets || {}, order_data.amount, fees_details, order_data.payment_method_details);
            } else if (type === "NETBANKING") {
                fees_details = checkNBTdr(acquirer_data.services?.banks || {}, order_data.amount, fees_details, order_data.payment_method_details);
            } else if (type === "CARD") {
                fees_details = checkCardTdr(acquirer_data.services || {}, order_data.amount, fees_details);
            }
        } else {
            const arr_fee_details = [
                checkUPITdr(acquirer_data.services?.upis || {}, order_data.amount, fees_details),
                checkWalletTdr(acquirer_data.services?.wallets || {}, order_data.amount, fees_details),
                checkNBTdr(acquirer_data.services?.banks || {}, order_data.amount, fees_details),
                checkCardTdr(acquirer_data.services || {}, order_data.amount, fees_details)
            ];
            fees_details = getMax(arr_fee_details, "total_tdr");
        }
        return fees_details;
    } catch (e) { //NOSONAR
        return {};
    }
};

module.exports.settlementAmount = async (order_data, fees_details) => {
    if (!order_data) return {};
    const merchant_data = await merchant_model.findById(order_data.merchant.id, { settelement_currency: 1 });
    if (!merchant_data) return {};
    try {
        const tdr = !isNaN(fees_details?.total_tdr) ? Number(fees_details.total_tdr) : 0;
        const tax = !isNaN(fees_details?.tax) ? Number(fees_details.tax) : 0;
        const settlement_amount = Number(order_data.amount) / 100 - tdr - tax;
        let exchange_rate = 1;
        if (order_data.curr_code !== merchant_data.settelement_currency) {
            const exchange_rate_detail = await exchange_rates.findOne({ base_currency: order_data.curr_code, target_currency: merchant_data.settelement_currency || 'INR' }) || { sell_rate: 1 };
            exchange_rate = Number(exchange_rate_detail.sell_rate);
        }
        const net_amount = settlement_amount * exchange_rate;
        return {
            settlement_amount: settlement_amount.toFixed(2),
            settlement_currency: merchant_data.settelement_currency || 'INR',
            net_amount
        };
    } catch { //NOSONAR
        return {};
    }
};
