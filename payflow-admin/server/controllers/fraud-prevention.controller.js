const mongoose = require('mongoose');
const config = require("../config.js");
const merchant = require('../models/merchant');
if (process.env.VERCEL !== '1') mongoose.connect(config.mongoDB);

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

