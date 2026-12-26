const createCsvWriter = require('csv-writer').createObjectCsvWriter;
const path = require("path");
const fs = require("fs");
const moment = require("moment-timezone");
const webanalysis_model = require("../models/webanalytics");
const config = require("../config.js");

const TIMEZONE = "Asia/Kolkata";
const CSV_HEADERS = [
    { id: "order_id", title: "Order_Id" },
    { id: "event", title: "Event" },
    { id: "event_data", title: "Event_Data" },
    { id: "event_req", title: "Event_Request" },
    { id: "event_response", title: "Event_Response" },
    { id: "createdAt", title: "createdAt" }
];

function buildMatchQuery(fromDate, toDate, orderId, timezone) {
    const matchQuery = {};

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

    if (orderId) {
        matchQuery.order_id = orderId;
    }

    return matchQuery;
}

function formatOrderData(ordersData) {
    return ordersData.map(element => ({
        ...element,
        event_req: element.event_req ? JSON.stringify(element.event_req) : "",
        event_response: element.event_response ? JSON.stringify(element.event_response) : "",
        createdAt: moment(new Date(element.createdAt)).format("DD MM YYYY HH:mm:ss")
    }));
}

module.exports.webAnalysisReports = async function (args) {
    console.log("args::::::::::::", args);
    try {
        const todayDate = moment().tz(TIMEZONE).format("YYYYMMDD");
        const uploadDir = path.join(config.dirpath, '../uploads');
        const fileName = `${todayDate}${Date.now()}`;

        if (!fs.existsSync(uploadDir)) {
            fs.mkdirSync(uploadDir, { recursive: true });
        }

        const csvWriter = createCsvWriter({
            path: `${uploadDir}/${fileName}.csv`,
            header: CSV_HEADERS
        });

        const { from_date, to_date, order_id } = args;
        const matchQuery = buildMatchQuery(from_date, to_date, order_id, TIMEZONE);

        const ordersData = await webanalysis_model.aggregate([
            { $match: matchQuery },
            { $sort: { createdAt: 1 } },
            {
                $project: {
                    createdAt: 1,
                    order_id: 1,
                    event: 1,
                    event_data: 1,
                    event_req: 1,
                    event_response: 1
                }
            }
        ]).allowDiskUse(true);

        console.log("orders_data::::: in pald l report", ordersData);

        const formattedData = formatOrderData(ordersData);
        await csvWriter.writeRecords(formattedData);

        const filePath = path.resolve(`${uploadDir}/${fileName}.csv`);

        return {
            status: true,
            filePath,
            fileName: `${fileName}.csv`
        };
    } catch (error) {
        console.error("Error in webAnalysisReports:", error);
        throw error;
    }
};
