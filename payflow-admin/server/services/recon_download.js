const createCsvWriter = require('csv-writer').createObjectCsvWriter
const path = require("path")
const fs = require("fs")
const mongoose = require('mongoose');
const moment = require("moment-timezone");
const recon_model = require("../models/reconcilation");
let config = require("../config.js");
module.exports.generateReconCSV = async function (id) {


    let recon_id = id;
    console.log('id::', recon_id.id);

    const timezone = "Asia/Kolkata"

    try {
        const todayDate = moment().tz(timezone).format("YYYYMMDD");
        const uploadDir = path.join(
            config.dirpath,
            '../uploads'
        );
        const fileName = `${todayDate}${Date.now()}`;
        console.log("fileName:::", fileName)
        if (!fs.existsSync(uploadDir)) {
            fs.mkdirSync(uploadDir, { recursive: true });
        }
        const csvWriter = createCsvWriter({
            path: `${uploadDir}/${fileName}.csv`,
            header: [
                { id: "trans_id", title: "Transaction_Id" },
                { id: "merchant_order_token", title: "Merchant_Order_Id" },
                { id: "curr_code", title: "Currency" },
                { id: "amount", title: "Amount" },
                { id: "msg", title: "Status" },
                { id: "created_at", title: "createdAt" },

            ],
        });

        console.log("reregg:::")


        const data = await recon_model.aggregate([
            {
                $match: {
                    _id: mongoose.Types.ObjectId(recon_id.id)
                },

            },

            {
                $addFields: {
                    'recon_data': {
                        $concatArrays: [
                            "$matchdata", "$unmatchdata"
                        ]
                    },
                }
            },
            {
                $unwind: {
                    path: "$recon_data",
                    preserveNullAndEmptyArrays: true,
                },

            },
            {
                $project: {
                    "trans_id": "$recon_data.trans_id",
                    "merchant_order_token": "$recon_data.merchant_order_token",
                    "curr_code": "$recon_data.curr_code",
                    "amount": "$recon_data.amount",
                    "msg": "$recon_data.msg",
                    "created_at": {
                        $dateToString: {
                            format: "%d-%m-%Y %H:%M",
                            date: "$createdAt",
                            timezone: "Asia/Kolkata",
                        },
                    },
                }
            }


        ]).allowDiskUse(true)

        console.log("data in download:::", data)



        await csvWriter.writeRecords(JSON.parse(JSON.stringify(data)));


        const filePath = path.resolve(`${uploadDir}/${fileName}.csv`);

        return {
            status: true,
            filePath: filePath,
            fileName: `${fileName}.csv`

        };
    } catch (error) {
        console.log(error);
    }
};

