const createCsvWriter = require('csv-writer').createObjectCsvWriter
const path = require("path")
const fs = require("fs")
const mongoose = require('mongoose');
const moment = require("moment-timezone");
const payout_orders_model = require("../models/payout_order");
const reports = require("../models/payout_reports");
let config = require("../config.js");

const TIMEZONE = "Asia/Kolkata";
const DATE_FORMAT = "YYYYMMDD";
const DATETIME_FORMAT = "%d-%m-%Y %H:%M:%S";
const AMOUNT_DIVISOR = 100;
const DEFAULT_VALUE = "NA";

const CSV_HEADERS = [
    { id: "trans_id", title: "Transaction ID" },
    { id: "acqtxnid", title: "Acquirer Transaction ID" },
    { id: "status", title: "Status" },
    { id: "curr_code", title: "Currency" },
    { id: "amount", title: "Amount" },
    { id: "merchant_name", title: "Merchant Name" },
    { id: "request_ip", title: "Request Id" },
    { id: "message", title: "Message" },
    { id: "acquirer_id", title: "Acquirer ID" },
    { id: "createdAt", title: "Created At" },
];

const toObjectId = (id) => mongoose.Types.ObjectId.isValid(id) ? new mongoose.Types.ObjectId(id) : id;

const buildMatchQuery = (from_date, to_date, status, acquirer, merchant) => {
    const matchQuery = {};

    if (from_date) {
        matchQuery["createdAt"] = { ...matchQuery["createdAt"], $gte: new Date(moment(from_date).tz(TIMEZONE).startOf("day").toISOString()) };
    }

    if (to_date) {
        matchQuery["createdAt"] = { ...matchQuery["createdAt"], $lte: new Date(moment(to_date).tz(TIMEZONE).endOf("day").toISOString()) };
    }

    if (status) {
        matchQuery["status"] = status;
    }

    if (acquirer) {
        matchQuery["acquirer_name"] = acquirer;
    }

    if (merchant) {
        matchQuery["merchant.id"] = toObjectId(merchant);
    }

    return matchQuery;
};

const getAggregationPipeline = (matchQuery) => [
    { $match: matchQuery },
    {
        $addFields: {
            amount: { $divide: ["$amount", AMOUNT_DIVISOR] }
        }
    },
    { $sort: { _id: -1 } },
    {
        $project: {
            "status": 1,
            "curr_code": 1,
            "amount": 1,
            "merchant_name": "$merchant.name",
            "trans_id": { $concat: ["'", "$trans_id"] },
            "acqtxnid": { $concat: ["'", "$acqtxnid"] },
            "request_ip": 1,
            "message": { $ifNull: ["$message", DEFAULT_VALUE] },
            "acquirer_id": 1,
            "createdAt": {
                $dateToString: {
                    format: DATETIME_FORMAT,
                    date: "$createdAt",
                    timezone: TIMEZONE,
                },
            },
        }
    }
];

const ensureUploadDirectory = (uploadDir) => {
    if (!fs.existsSync(uploadDir)) {
        fs.mkdirSync(uploadDir, { recursive: true });
    }
};

module.exports.generateOrderReports = async function (args) {
    console.log("args", args)

    try {
        const todayDate = moment().tz(TIMEZONE).format(DATE_FORMAT);
        const uploadDir = path.join(config.dirpath, '../uploads');
        const fileName = `${todayDate}${Date.now()}`;

        console.log("uploadDir", uploadDir);
        ensureUploadDirectory(uploadDir);

        const csvPath = `${uploadDir}/${fileName}.csv`;
        console.log("Path to csv", csvPath);

        const csvWriter = createCsvWriter({
            path: csvPath,
            header: CSV_HEADERS,
        });

        const { from_date, to_date, status, acquirer, merchant, id } = args;
        const matchQuery = buildMatchQuery(from_date, to_date, status, acquirer, merchant);
        console.log("matchQuery", matchQuery);
        const pipeline = getAggregationPipeline(matchQuery);
        console.log("aggregation pipeline", pipeline);
        const orders_data = await payout_orders_model.aggregate(pipeline).allowDiskUse(true);
        console.log("orders_data", orders_data.length);
        await csvWriter.writeRecords(JSON.parse(JSON.stringify(orders_data)));

        let json = JSON.parse(JSON.stringify(orders_data));

        console.log("json", json);
        console.log("create pdf and csv");

        let update = await reports.updateOne(
            { _id: toObjectId(id) },
            {
                $set: {
                    fileName: `${fileName}.csv`,
                    pdfPath: `${fileName}.pdf`,
                    status: "COMPLETED"
                }
            }
        );
        console.log("update data", update);
        return false;
    } catch (error) {
        console.log(error);
    }
};

process.on("message", (args) => {
    generateOrderReports(args);
});