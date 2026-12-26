let request = require('request');
const config = require('../config.js');
const pgModel = require("../models/pgorder");
const axios = require('axios');

module.exports.createOrder = async (data) => {
    let orderId = data.order_id;
    let order_token = null;
    const $axios = axios.default.create({
        baseURL: `${config.pg.base_url}`,
        headers: {
            'Content-Type': 'application/json', 'Authorization': 'Basic ' + config.pg.auth
        }
    });
    let dreq = {
        "curr_code": data.curr_code,// "INR",
        "amount": data.amount,
        "desc": data.desc,
        "api_key": config.pg.api_key,
        "customer_email": data.customer_email,
        "customer_mobile": data.customer_mobile,
        "customer_first_name": data.customer_first_name,
        "customer_last_name": data.customer_last_name,
        "hot_name": "",
        "success_url": data.success_url,
        "fail_url": data.fail_url,
        "usage": "on_session",
        "merchant_order_token": orderId,
        "card_id": ""
    }
    const response = await $axios.post(`/createorder`, dreq);

    if (response.data.status == true) { // NOSONAR
        order_token = response.data.order_token;
        let paymentRefId = order_token;
        let site_id = data.site_id;
        let mo = new pgModel({ orderId, paymentRefId, site_id })
        mo.save();
    }
    else {
        console.log("False-->");
    }
    return order_token;
}

module.exports.checkPaymentStatus = async (data) => {
    let res = { status: false, result: {}, msg: "", productInfo: {}, travellerInfo: {} };
    let order_id = data.order_id;
    let order_token = ''; // NOSONAR
    let result = null;
    result = await pgModel.findOne({ "orderId": order_id }).lean();

    if (result) {
        const $axios = axios.default.create({
            baseURL: `${config.pg.base_url}`,
            headers: {
                'Content-Type': 'application/json', 'Authorization': 'Basic ' + config.pg.auth
            }
        });
        let dreq = {
            "order_token": result.paymentRefId
        }
        const response = await $axios.post(`/paymentstatuscheck`, dreq);
        if (response.data.status == true) { // NOSONAR
            res.status = response.data.status;
            res.result = response.data.result;
        }
        else {
            console.log("False-->");
            res.status = false;
        }
    }
    else {
        res.status = false;
        res.msg = "order id not found";
        console.log("Else Part");
    }
    return res;
}
