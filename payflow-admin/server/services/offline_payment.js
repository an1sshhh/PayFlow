const email = require("./email");
const order = require("./order");
const crypto = require("crypto");

exports.creatOffLineOrder = async function (data, model) {
    let response = { booking_id: "", payment_status: "PENDING", order_token: null, is_mail_send: false };
    try {
        let template_code = "offline_payment";
        if (data.id) {
            data = await model.findOne({ _id: data.id }).lean();
            let mail = await email.sendMail(data.site_id, template_code, data); // NOSONAR
            response = { ...data };
        }
        else {
            let booking_id = 'TEST' + (10000000 + crypto.randomInt(0, 90000000)) + 'OFF';
            response.booking_id = booking_id;
            response.payment_status = "PENDING";
            let order_req = {
                "curr_code": "INR",
                "amount": data.amount,
                "desc": data.service,
                "customer_email": data.email,
                "customer_mobile": data.mobile_number,
                "customer_first_name": data.cust_name,
                "customer_last_name": data.cust_name,
                "success_url": `https://ccctravelstest.payflow.test/pg_process?booking_id=${data.booking_id}&flag=true`,
                "fail_url": `https://ccctravelstest.payflow.test/pg_process?booking_id=${data.booking_id}&flag=false`,
                "order_id": booking_id,
                "site_id": data.site_id
            }
            response.order_token = await order.createOrder(order_req);
            if (response.order_token) {
                data.order_token = response.order_token;
                let mail = await email.sendMail(data.site_id, template_code, data);
                response.is_mail_send = mail;
            }
        }
    } catch (error) {
        console.log(error);
    }
    return response;
}