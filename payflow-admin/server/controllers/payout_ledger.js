const { loadModel } = require("../utils/modelLoader");
const load_money = require("../models/load_money");
const customer = require("../models/merchant_customer");
const payment_ledger = require("../models/payment_ledger");
const ip_whitelist = require("../models/ip_whitelisting");
const self_ledger = require("../models/self_ledger");
const mongoose = require("mongoose");

// Helper to send empty config if id is not provided
function sendEmptyConfig(res) {
    res.send({ config: '' });
}

// Generic function to fetch by id and fields
async function fetchById(model, id, fields, res, logLabel) {
    try {
        if (!id) return sendEmptyConfig(res);
        const data = await model.findById(id, fields);
        if (data) {
            res.send(data);
        } else {
            res.send({});
        }
    } catch (err) { //NOSONAR
        res.send({ status: false });
    }
}

module.exports.load_money_config = async function (req, res) {
    // Return the full load_money document for the given id so the frontend can render all fields
    await fetchById(load_money, req.params.id, null, res, "payoutdata");
};

module.exports.create = async function (req, res) {
    try {
        const { model: modelName, data } = req.body;
        if (!modelName || !data) return res.send({ status: false });
        const model = loadModel(modelName);
        let result;
        if (data._id) {
            result = await model.findByIdAndUpdate(data._id, data);
        } else {
            result = await new model(data).save();
        }
        res.send(result);
    } catch (e) { //NOSONAR
        res.send({ status: false, err: e.message });
    }
};

module.exports.payout_contact_config = async function (req, res) {
    await fetchById(customer, req.params.id, {
        name: 1,
        type: 1,
        phone: 1,
        email: 1,
        merchant: 1
    }, res, "contactdata");
};

module.exports.load_money = async function (req, res) {
    try {
        if (!req.params.id) return sendEmptyConfig(res);
        const data = await payment_ledger.findOne({ merchant_id: req.params.id }, {
            name: 1,
            merchant: 1,
            ballance: 1
        });
        if (data) {
            res.send(data);
        } else {
            res.send({});
        }
    } catch (err) { //NOSONAR
        res.send({ status: false });
    }
};

module.exports.get_payment_ledger = async function (req, res) {
    await fetchById(payment_ledger, req.params.id, {
        merchant: 1,
        merchant_id: 1,
        payment_type: 1,
        amount: 1,
        ballance: 1,
        transaction_id: 1,
        status: 1,
        message: 1,
        createdAt: 1
    }, res, "payment_data");
};

module.exports.ip_whitelisting = async function (req, res) {
    await fetchById(ip_whitelist, req.params.id, {
        merchant: 1,
        merchant_id: 1,
        type: 1,
        value: 1,
        from: 1,
        to: 1,
        createdAt: 1
    }, res, "whitelist_data");
};

module.exports.load_self_ledger = async function (req, res) {
    await fetchById(self_ledger, req.params.id, {
        admin_id: 1,
        username: 1,
        email: 1,
        recharge_amount: 1,
        balanceAmount: 1,
        payment_type: 1,
        bank_txn_date: 1,
        merchant: 1
    }, res, "self_ledger_data");
};

module.exports.getAdminBalance = async function (req, res) {
    try {
        if (!req.params.id) return sendEmptyConfig(res);
        const data = await self_ledger.find({}, { balanceAmount: 1 }).sort({ _id: -1 }).limit(1);
        if (data && data[0]) {
            res.send(data[0]);
        } else {
            res.send({});
        }
    } catch (err) { //NOSONAR
        res.send({ status: false });
    }
};