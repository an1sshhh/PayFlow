const createCsvWriter = require('csv-writer').createObjectCsvWriter
const path = require("path")
const fs = require("fs")
const mongoose = require('mongoose');
const moment = require("moment-timezone");
const cardTokenData = require("../models/card_token_details");
let config = require("../config.js");
const cardTokenAudit = require("../models/card_token_audit");
const mrtCardTokenDetails = require("../models/mrt_card_token_details");
const mstCardTokenDetails = require("../models/mst_card_token_details");

const TIMEZONE = "Asia/Kolkata";

// Helper function to setup CSV writer with upload directory
function setupCsvWriter(headers) {
    const todayDate = moment().tz(TIMEZONE).format("YYYYMMDD");
    const uploadDir = path.join(config.dirpath, '../uploads');
    const fileName = `${todayDate}${Date.now()}`;

    if (!fs.existsSync(uploadDir)) {
        fs.mkdirSync(uploadDir, { recursive: true });
    }

    const csvWriter = createCsvWriter({
        path: `${uploadDir}/${fileName}.csv`,
        header: headers
    });

    return { csvWriter, uploadDir, fileName };
}

// Helper function to build match query for card token filters
function buildMatchQuery(args) {
    const { payflow_id, customer_id, reference_id, MID, card_token, _id } = args;
    let matchQuery = {};

    if (payflow_id) matchQuery["payflow_id"] = payflow_id;
    if (customer_id) matchQuery["customer_id"] = customer_id;
    if (reference_id) matchQuery["reference_id"] = reference_id;
    if (MID) matchQuery["MID"] = MID;
    if (card_token) matchQuery["card_token"] = card_token;
    if (_id) matchQuery["_id"] = new mongoose.Types.ObjectId(_id);

    return matchQuery;
}

// Helper function to format date
function formatDate(date) {
    return moment(new Date(date)).format("DD MM YYYY HH:mm:ss");
}

// Card-token audit rows (`card_token_details_logs`) carry only the payflow_id /
// customer identity — the token itself lives in mrt_card_token_details, so
// card_token / card_id have to be resolved with a lookup. Shared by the logs CSV
// export and /base/filter (required lazily from there) so both resolve them the
// same way. payflow_id is unique in the token table, so the join is 1:1; rows with
// no matching token get null.
const tokenLookupStages = [
    {
        $lookup: {
            from: "mrt_card_token_details",
            localField: "payflow_id",
            foreignField: "payflow_id",
            as: "__token",
        },
    },
    {
        $addFields: {
            card_token: { $arrayElemAt: ["$__token.card_token", 0] },
            card_id: { $arrayElemAt: ["$__token.card_id", 0] },
        },
    },
    { $project: { __token: 0 } },
];

module.exports.tokenLookupStages = tokenLookupStages;

// Helper function to return file response
function createFileResponse(uploadDir, fileName) {
    const filePath = path.resolve(`${uploadDir}/${fileName}.csv`);
    return {
        status: true,
        filePath: filePath,
        fileName: `${fileName}.csv`
    };
}

module.exports.cardTokenDataReports = async function (args) {
    try {
        const { csvWriter, uploadDir, fileName } = setupCsvWriter([
            { id: "payflow_id", title: "PayFlow_ID" },
            { id: "customer_id", title: "Customer_ID" },
            { id: "reference_id", title: "Reference_No" },
            { id: "MID", title: "MID" },
            { id: "is_blocked", title: "Is_Blocked" },
            { id: "card_token", title: "Card_Token" },
            { id: "card_id", title: "Card_ID" },
            { id: "card_token_exp", title: "Card_Token_Expiry" },
            { id: "mask_card_details", title: "Card_Details" },
            { id: "created_at", title: "CreatedAt" }
        ]);

        let matchQuery = buildMatchQuery(args);
        matchQuery["is_deleted"] = false;


        const orders_data = await mrtCardTokenDetails.aggregate([
            { $match: matchQuery },
            { $sort: { "createdAt": -1 } },
            {
                $project: {
                    "payflow_id": 1,
                    "customer_id": 1,
                    "reference_id": 1,
                    "MID": 1,
                    "is_blocked": 1,
                    "mask_card_details": 1,
                    "card_token_exp": 1,
                    "card_token": 1,
                    "created_at": 1,
                    "card_id": 1

                }
            },

        ]).allowDiskUse(true)


        for (let element of orders_data) {
            element.createdAt = formatDate(element.createdAt);
            let mstCardDetails = await mstCardTokenDetails.findOne({ _id: element.card_id, is_deleted: false }, { mask_card_details: 1 });
            element.mask_card_details = mstCardDetails ? mstCardDetails.mask_card_details : "";
            // Same wording as the grid's Status badge (Active / Blocked) instead of
            // the raw true/false the raw boolean produced.
            element.is_blocked = element.is_blocked ? "Blocked" : "Active";
        }

        await csvWriter.writeRecords(JSON.parse(JSON.stringify(orders_data)));

        return createFileResponse(uploadDir, fileName);
    }
    catch (error) {
        console.log(error);
    }
};

module.exports.cardTokenLogs = async function (args) {
    try {
        const { csvWriter, uploadDir, fileName } = setupCsvWriter([
            { id: "payflow_id", title: "PayFlow_ID" },
            { id: "customer_id", title: "Customer_ID" },
            { id: "reference_id", title: "Reference_No" },
            { id: "MID", title: "MID" },
            { id: "card_token", title: "Card_Token" },
            { id: "card_id", title: "Card_ID" },
            { id: "enc_req", title: "Encrypted_Req" },
            { id: "enc_resp", title: "Encrypted_Res" },
            { id: "req", title: "Request" },
            { id: "resp", title: "Response" },
            { id: "created_at", title: "CreatedAt" }
        ]);

        let matchQuery = buildMatchQuery(args);

        // card_token / card_id aren't stored on the audit rows (buildMatchQuery
        // would match nothing), so pull them out of $match and apply them after
        // the lookup instead. Matched as a case-insensitive substring so the CSV
        // honours the same partial search the logs grid does.
        const tokenFilters = {};
        ["card_token", "card_id"].forEach((key) => {
            if (args[key]) {
                tokenFilters[key] = new RegExp(
                    String(args[key]).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
                    "i"
                );
                delete matchQuery[key];
            }
        });

        const orders_data = await cardTokenAudit.aggregate([
            { $match: matchQuery },
            { $sort: { "createdAt": 1 } },
            ...tokenLookupStages,
            ...(Object.keys(tokenFilters).length ? [{ $match: tokenFilters }] : []),
            {
                $project: {
                    "payflow_id": 1,
                    "customer_id": 1,
                    "reference_id": 1,
                    "MID": 1,
                    "card_token": 1,
                    "card_id": 1,
                    "enc_req": 1,
                    "enc_resp": 1,
                    "req": 1,
                    "resp": 1,
                    "created_at": 1
                }
            },
        ]).allowDiskUse(true)

        let formattedData = orders_data.map((item) => {
            return {
                payflow_id: item.payflow_id,
                customer_id: item.customer_id,
                reference_id: item.reference_id,
                MID: item.MID,
                card_token: item.card_token || "",
                card_id: item.card_id || "",
                enc_req: item.enc_req,
                enc_resp: item.enc_resp,
                req: JSON.stringify(item.req),
                resp: JSON.stringify(item.resp),
                created_at: `"${formatDate(item.created_at)}"`
            }
        });

        await csvWriter.writeRecords(JSON.parse(JSON.stringify(formattedData)));

        return createFileResponse(uploadDir, fileName);
    }
    catch (error) {
        console.log(error);
    }
}

module.exports.getMstCardTokenLogs = async function (args) {
    try {
        const { csvWriter, uploadDir, fileName } = setupCsvWriter([
            { id: "_id", title: "ID" },
            { id: "mask_card_details", title: "Card_Details" },
            { id: "is_blocked", title: "Is_Blocked" },
            { id: "created_at", title: "CreatedAt" },
            { id: "updated_at", title: "UpdatedAt" },
            { id: "updated_by", title: "Updated_By" }
        ]);

        let matchQuery = buildMatchQuery(args);
        matchQuery["is_deleted"] = false;

        const orders_data = await mstCardTokenDetails.aggregate([
            { $match: matchQuery },
            { $sort: { "createdAt": -1 } },
            {
                $project: {
                    "_id": 1,
                    "is_blocked": 1,
                    "mask_card_details": 1,
                    "created_at": 1,
                    "updated_at": 1,
                    "updated_by": 1,
                }
            },
        ]).allowDiskUse(true)

        for (let element of orders_data) {
            element.createdAt = formatDate(element.createdAt);
            // Same wording as the grid's Status badge (Active / Blocked) instead of
            // the raw boolean, and keep blank updated_by as an empty cell.
            element.is_blocked = element.is_blocked ? "Blocked" : "Active";
            element.updated_at = element.updated_at || "";
            element.updated_by = element.updated_by || "";
        }

        await csvWriter.writeRecords(JSON.parse(JSON.stringify(orders_data)));

        return createFileResponse(uploadDir, fileName);
    } catch (error) {
        console.log("Error in getMstCardTokenLogs:", error);
        return {
            status: false,
            message: "error occurred while getMstCardTokenLogs.",
            data: null
        }
    }
}