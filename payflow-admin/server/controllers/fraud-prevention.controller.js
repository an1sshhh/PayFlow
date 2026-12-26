const { loadModel } = require("../utils/modelLoader");
const mongoose = require('mongoose');
const config = require("../config.js");
const merchant = require('../models/merchant');
mongoose.connect(config.mongoDB);

module.exports.create = async function (req, res) {
    try {
        const { model: modelName, data } = req.body;
        if (!modelName || !data) return res.send({ status: false });
        const model = loadModel(modelName);
        const exists = await model.findOne(data, { _id: 1 });
        if (exists) {
            return res.send({ status: false, message: "Record already Exists!" });
        }
        const created = await new model(data).save();
        res.send({ status: true, data: created });
    } catch (e) {
        res.send({ status: false, error: e.message });
    }
};

module.exports.delete = async function (req, res) {
    try {
        const { model: modelName, id } = req.body;
        if (!modelName || !id) return res.send({ status: false });
        const model = loadModel(modelName);
        const result = await model.deleteOne({ _id: id });
        res.send({ status: true, data: result });
    } catch (e) {
        res.send({ status: false, error: e.message });
    }
};

module.exports.getCount = async function (req, res) {
    try {
        const collections = [
            'restrictipaddress', 'restrictissuercountry', 'restrictbinrange', 'restrictcard',
            'restrictusercountry', 'restrictemail', 'restrictmobilenumber', 'restrictdomain', 'restrictupi'
        ];
        const data = {};
        for (const name of collections) {
            const model = loadModel(name);
            data[name] = await model.countDocuments();
        }
        res.send({ status: true, data });
    } catch (e) {
        res.send({ status: false, error: e.message });
    }
};

module.exports.getMerchnatCount = async function (req, res) {
    try {
        const { id } = req.body;
        if (!id) return res.send({ status: false });
        const monitoring_data = await merchant.findOne({ _id: id }, { monitoring: 1 });
        const data = {};
        if (monitoring_data && monitoring_data.monitoring) {
            for (const key in monitoring_data.monitoring) {
                data[key] = Array.isArray(monitoring_data.monitoring[key]) ? monitoring_data.monitoring[key].length : 0;
            }
        }
        res.send({ status: true, data });
    } catch (e) {
        res.send({ status: false, error: e.message });
    }
};

module.exports.getPayoutMerchnatCount = async function (req, res) {
    try {
        const { id } = req.body;
        if (!id) return res.send({ status: false });
        const monitoring_data = await merchant.findOne({ _id: id }, { payout_monitoring: 1 });
        const data = {};
        if (monitoring_data?.payout_monitoring) {
            for (const key in monitoring_data.payout_monitoring) {
                data[key] = Array.isArray(monitoring_data.payout_monitoring[key]) ? monitoring_data.payout_monitoring[key].length : 0;
            }
        }
        res.send({ status: true, data });
    } catch (e) {
        res.send({ status: false, error: e.message });
    }
};

