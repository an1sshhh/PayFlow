// SONAR_IGNORE

const createCsvWriter = require('csv-writer').createObjectCsvWriter
const path = require("path")
const fs = require("fs")
const mongoose = require('mongoose');
const moment = require("moment-timezone");
const orders_model = require("../models/order_model");
const reports = require("../models/reports");
let config = require("../config.js");
module.exports.generateOrderReports = async function (args) {
    const timezone = "Asia/Kolkata"
    console.log("args", args)
    try {
        console.log(args)
        const todayDate = moment().tz(timezone).format("YYYYMMDD");
        const uploadDir = path.join(
            config.dirpath,
            '../uploads'
        );
        const fileName = `${todayDate}${Date.now()}`;
        if (!fs.existsSync(uploadDir)) {
            fs.mkdirSync(uploadDir, { recursive: true });
        }
        const csvWriter = createCsvWriter({
            path: `${uploadDir}/${fileName}.csv`,
            header: [
                { id: "status", title: "Status" },
                { id: "curr_code", title: "Currency" },
                { id: "amount", title: "Amount" },
                { id: "merchant_order_token", title: "Order_ID" },
                { id: "mask_email", title: "Customer_Email" },//mask
                { id: "mask_mobile", title: "Customer_Mobile" },//mask
                { id: "customer_first_name", title: "Customer_First_Name" },
                { id: "customer_last_name", title: "Customer_Last_Name" },
                { id: "merchant_name", title: "Merchant_Name" },
                { id: "createdAt", title: "Created_At" },
                { id: "trans_id", title: "Transaction_ID" },
                { id: "acquirer_name", title: "Acquirer_Name" },
                { id: "coupon_code", title: "Coupon_Code" },
                { id: "payment_method_details_type", title: "Payment_Method_Details_Type" },
                { id: "payment_method_details_provider", title: "Payment_Method_Details_Provider" },
                { id: "payment_method_details_pay_id", title: "Acquirer_ID" },
                { id: "payment_method_details_mask_vpa_id", title: "UPI_ID" },
                { id: "fees_details_percent_fees", title: "Fees_Details_Percent_Fees" },
                { id: "fees_details_fixed_fees", title: "Fees_Details_Fixed_Fees" },
                { id: "fees_details_total_tdr", title: "Fees_Details_Total_TDR" },
                { id: "fees_details_tax", title: "Fees_Details_Tax" },
                { id: "acq_fees_details_percent_fees", title: "Acq_Fees_Details_Percent_Fees" },
                { id: "acq_fees_details_fixed_fees", title: "Acq_Fees_Details_Fixed_Fees" },
                { id: "acq_fees_details_total_tdr", title: "Acq_Fees_Details_Total_TDR" },
                { id: "acq_fees_details_tax", title: "Acq_Fees_Details_Tax" },
                { id: "message", title: "Message" },
                { id: "supplier_message", title: "Supplier_Message" },
                { id: "failure_reason_message", title: "Failure_Reason" },
                { id: "failure_step", title: "Failure_Step" },
                { id: "failure_source", title: "Failure_Source" },
            ],
        });

        const { from_date, to_date, status, acquirer, merchant, id } = args
        let matchQuery = {}

        if (from_date) {
            matchQuery["createdAt"] = { ...matchQuery["createdAt"], $gte: new Date(moment(from_date).tz(timezone).startOf("day").toISOString()) }
        }

        if (to_date) {
            matchQuery["createdAt"] = { ...matchQuery["createdAt"], $lte: new Date(moment(to_date).tz(timezone).endOf("day").toISOString()) }
        }

        if (status) {
            matchQuery["status"] = status
        }
        if (acquirer) {
            matchQuery["acquirer"] = acquirer
        }
        if (merchant) {
            matchQuery["merchant.id"] = new mongoose.Types.ObjectId(merchant)
        }

        const orders_data = await orders_model.aggregate([
            { $match: matchQuery },
            {
                $addFields: {
                    amount: {
                        $divide: [
                            "$amount",
                            100,
                        ],
                    }
                }
            },
            { $sort: { _id: -1 } },
            {
                $project: {
                    "status": 1,
                    "curr_code": 1,
                    "amount": 1,
                    "merchant_order_token": 1,
                    "customer_email": 1,
                    "customer_mobile": 1,
                    "customer_first_name": 1,
                    "customer_last_name": 1,
                    "merchant_name": "$merchant.name",
                    "createdAt": 1,
                    "trans_id": 1,
                    "acquirer_name": 1,
                    "billing_details_address_city": "$billing_details.address.city",
                    "billing_details_address_country": "$billing_details.address.country",
                    "billing_details_address_line1": "$billing_details.address.line1",
                    "billing_details_address_line2": "$billing_details.address.line2",
                    "billing_details_address_postal_code": "$billing_details.address.postal_code",
                    "billing_details_address_state": "$billing_details.address.state",
                    "billing_details_email": "$billing_details.email",
                    "billing_details_name": "$billing_details.name",
                    "billing_details_phone": "$billing_details.phone",
                    "coupon_code": 1,
                    "payment_method_details_type": "$payment_method_details.type",
                    "payment_method_details_provider": "$payment_method_details.provider",
                    "payment_method_details_pay_id": "$payment_method_details.pay_id",
                    "payment_method_details_vpa_id": "$payment_method_details.upi.vpa",
                    "payment_method_details_mask_vpa_id": "$payment_method_details.upi.mask_vpa",
                    "fees_details_percent_fees": "$fees_details.percent_fees",
                    "fees_details_fixed_fees": "$fees_details.fixed_fees",
                    "fees_details_total_tdr": "$fees_details.total_tdr",
                    "fees_details_tax": "$fees_details.tax",
                    "acq_fees_details_percent_fees": "$acq_fees_details.percent_fees",
                    "acq_fees_details_fixed_fees": "$acq_fees_details.fixed_fees",
                    "acq_fees_details_total_tdr": "$acq_fees_details.total_tdr",
                    "acq_fees_details_tax": "$acq_fees_details.tax",
                    "message": 1,
                    "supplier_message": 1,
                    "failure_reason_message": {
                        $ifNull: ["$failure_reason.message", "$message"]
                    },
                    "failure_step": {
                        $ifNull: ["$failure_reason.step", ""]
                    },
                    "failure_source": {
                        $ifNull: ["$failure_reason.source", ""]
                    },
                    "created_at": {
                        $dateToString: {
                            format: "%d-%m-%Y %H:%M",
                            date: "$createdAt",
                            timezone: "Asia/Kolkata",
                        },
                    },
                    "mask_email": 1,
                    "mask_mobile": 1
                }
            }
        ]).allowDiskUse(true)
        orders_data.forEach((order) => {
            order.createdAt = new Date(order.createdAt).toLocaleString('en-IN', {
                timeZone: timezone,
                day: '2-digit',
                month: '2-digit',
                year: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
                hour12: false
            }).replace(/\//g, '-').replace(',', '');
        });



        if (args.fileName == 'csv') {

            await csvWriter.writeRecords(JSON.parse(JSON.stringify(orders_data)));
            await reports.updateOne({ _id: id }, {
                $set: {
                    fileName: `${fileName}.csv`,
                    status: "COMPLETED"
                }
            })

            return false;
        }
        else if (args.fileName == 'pdf') {

            let jsonpath = `${uploadDir}/${fileName}.json`;
            let jsonContent = JSON.stringify(orders_data);

            await fs.writeFile(jsonpath, jsonContent, 'utf8', async function (err) {
                if (err) {
                    console.log("An error occured while writing JSON Object to File.");
                    return console.log(err);
                }

                console.log("JSON file has been saved.");
                await reports.updateOne({ _id: id }, {
                    $set: {
                        fileName: `${fileName}.pdf`,
                        status: "COMPLETED"
                    }
                })
                return false;
            })


        }
        else {
            res.send(404, 'file type not found')
        }
    } catch (error) {
        console.log(error);
    }
};

process.on("message", (args) => {
    generateOrderReports(args);
});