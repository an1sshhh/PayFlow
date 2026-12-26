const createCsvWriter = require('csv-writer').createObjectCsvWriter;
const path = require("path");
const fs = require("fs");
const mongoose = require('mongoose');
const moment = require("moment-timezone");
const orders_model = require("../models/order_model");
const config = require("../config.js");

const TIMEZONE = "Asia/Kolkata";
const CAPTURED_STATUS = "CAPTURED";
const CSV_HEADERS = [
    { id: "merchant_name", title: "Merchant_Name" },
    { id: "acquirer_name", title: "Acquirer_Name" },
    { id: "merchant_order_token", title: "Order_ID" },
    { id: "trans_id", title: "Transaction_ID" },
    { id: "acquirer_id", title: "Pay_ID" },
    { id: "amount", title: "Total" },
    { id: "fees_details_total_tdr", title: "Merchant_TDR" },
    { id: "acq_fees_details_total_tdr", title: "Acquirer_TDR" },
    { id: "profitandlosscalc", title: "Profit/Loss" }
];

function buildMatchQuery(fromDate, toDate, mrtId, timezone) {
    const matchQuery = { status: CAPTURED_STATUS };

    if (fromDate) {
        matchQuery.createdAt = {
            ...matchQuery.createdAt,
            $gte: new Date(moment(fromDate).tz(timezone).startOf("day").toISOString())
        };
    }

    if (toDate) {
        matchQuery.createdAt = {
            ...matchQuery.createdAt,
            $lte: new Date(moment(toDate).tz(timezone).endOf("day").toISOString())
        };
    }

    if (mrtId) {
        matchQuery["merchant.id"] = mongoose.Types.ObjectId(mrtId);
    }

    return matchQuery;
}

function createCsvWriterInstance(uploadDir, fileName) {
    return createCsvWriter({
        path: `${uploadDir}/${fileName}.csv`,
        header: CSV_HEADERS
    });
}

module.exports.generatepandlReports = async function (args) {
    console.log("args::::::::::::", args);
    try {
        const todayDate = moment().tz(TIMEZONE).format("YYYYMMDD");
        const uploadDir = path.join(config.dirpath, '../uploads');
        const fileName = `${todayDate}${Date.now()}`;

        if (!fs.existsSync(uploadDir)) {
            fs.mkdirSync(uploadDir, { recursive: true });
        }

        const csvWriter = createCsvWriterInstance(uploadDir, fileName);

        const { from_date, to_date, mrt_id } = args;
        const matchQuery = buildMatchQuery(from_date, to_date, mrt_id, TIMEZONE);

        const ordersData = await orders_model.aggregate([
            { $match: matchQuery },
            {
                $addFields: {
                    amount: { $divide: ["$amount", 100] }
                }
            },
            { $sort: { createdAt: -1 } },
            {
                $project: {
                    createdAt: 1,
                    merchant: 1,
                    merchant_name: "$merchant.name",
                    acquirer_name: 1,
                    acquirer_id: 1,
                    merchant_order_token: 1,
                    amount: 1,
                    trans_id: 1,
                    fees_details: 1,
                    acq_fees_details: 1,
                    fees_details_total_tdr: "$fees_details.total_tdr",
                    acq_fees_details_total_tdr: "$acq_fees_details.total_tdr"
                }
            },
            {
                $addFields: {
                    profitandlosscalc: {
                        $subtract: ["$fees_details.total_tdr", "$acq_fees_details.total_tdr"]
                    }
                }
            }
        ]).allowDiskUse(true);

        console.log("orders_data::::: in pald l report", ordersData);

        await csvWriter.writeRecords(ordersData);

        const filePath = path.resolve(`${uploadDir}/${fileName}.csv`);

        return {
            status: true,
            filePath,
            fileName: `${fileName}.csv`
        };
    } catch (error) {
        console.error("Error in generatepandlReports:", error);
        throw error;
    }
};
