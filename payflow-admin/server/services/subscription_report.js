const createCsvWriter = require('csv-writer').createObjectCsvWriter
const path = require("path")
const fs = require("fs")
const moment = require("moment-timezone");
const subscriptionLogsModel = require("../models/subscription_logs");
const subscriptionReports = require('../models/subscription_reports');
let config = require("../config.js");

/**
 * Helper function to safely extract nested property values with fallback
 * @param {Object} obj - The object to extract from
 * @param {string} path - Dot notation path to property
 * @param {*} defaultValue - Default value if property doesn't exist
 * @returns {*} The extracted value or default
 */
const getNestedValue = (obj, path, defaultValue = "") => {
    return path.split('.').reduce((acc, part) => acc?.[part], obj) ?? defaultValue;
};

/**
 * Wrap string values in quotes for CSV formatting
 * @param {string} value - Value to wrap
 * @returns {string} Quoted value or empty string
 */
const wrapInQuotes = (value) => value ? `"${value}"` : "";

/**
 * CSV header configurations for different report types
 */
const CSV_HEADERS = {
    Plans: [
        { id: "ref_no", title: "Merchant_order_token" },
        { id: "plan_id", title: "Plan_ID" },
        { id: "active_status", title: "Active_Status" },
        { id: "plan_interval", title: "Plan_Interval" },
        { id: "plan_period", title: "Plan_Period" },
        { id: "plan_item_name", title: "Plan_Item_Name" },
        { id: "plan_description", title: "Plan_Description" },
        { id: "plan_item_id", title: "Plan_Item_Id" },
        { id: "plan_amount", title: "Plan_Amount" },
        { id: "response_status", title: "Response_Status" },
        { id: "status_message", title: "Status_Message" },
    ],
    Subscriptions: [
        { id: "ref_no", title: "Merchant_order_token" },
        { id: "subscription_id", title: "Subscription_ID" },
        { id: "plan_id", title: "Plan_ID" },
        { id: "status", title: "Status" },
        { id: "start_date", title: "Start_Date" },
        { id: "end_date", title: "End_Date" },
        { id: "charge_date", title: "Charge_Date" },
        { id: "expire_date", title: "Expire_Date" },
        { id: "total_bill_count", title: "Total_Bill_Count" },
        { id: "paid_bill_count", title: "Paid_Bill_Count" },
        { id: "remaining_bill_count", title: "Remaining_Bill_Count" },
        { id: "customer_notify", title: "Customer_Notify" },
        { id: "short_url", title: "Short_URL" },
        { id: "response_status", title: "Response_Status" },
        { id: "status_message", title: "Status_Message" },
    ],
    AddOns: [
        { id: "ref_no", title: "Merchant_order_token" },
        { id: "subscription_id", title: "Subscription_ID" },
        { id: "addOn_id", title: "AddOn_ID" },
        { id: "active_status", title: "Active_Status" },
        { id: "addOn_item_name", title: "AddOn_Item_Name" },
        { id: "addOn_description", title: "AddOn_Description" },
        { id: "addOn_item_id", title: "AddOn_Item_Id" },
        { id: "addOn_amount", title: "AddOn_Amount" },
        { id: "addOn_quantity", title: "AddOn_Quantity" },
        { id: "addOn_invoice_id", title: "AddOn_Invoice_Id" },
        { id: "addOn_created_at", title: "AddOn_Ceated_At" },
        { id: "response_status", title: "Response_Status" },
        { id: "status_message", title: "Status_Message" },
    ],
    All: [
        { id: "ref_no", title: "Merchant_order_token" },
        { id: "plan_id", title: "Plan_ID" },
        { id: "plan_active_status", title: "Active_Status" },
        { id: "plan_interval", title: "Plan_Interval" },
        { id: "plan_period", title: "Plan_Period" },
        { id: "plan_item_name", title: "Plan_Item_Name" },
        { id: "plan_description", title: "Plan_Description" },
        { id: "plan_item_id", title: "Plan_Item_Id" },
        { id: "plan_amount", title: "Plan_Amount" },
        { id: "subscription_id", title: "Subscription_ID" },
        { id: "subscription_status", title: "Subscription_Status" },
        { id: "subscription_start_date", title: "Subscription_Start_Date" },
        { id: "subscription_end_date", title: "Subscription_End_Date" },
        { id: "subscription_charge_date", title: "Subscription_Charge_Date" },
        { id: "subscription_expire_date", title: "Subscription_Expire_Date" },
        { id: "total_bill_count", title: "Total_Bill_Count" },
        { id: "paid_bill_count", title: "Paid_Bill_Count" },
        { id: "remaining_bill_count", title: "Remaining_Bill_Count" },
        { id: "customer_notify", title: "Customer_Notify" },
        { id: "short_url", title: "Short_URL" },
        { id: "addOn_id", title: "AddOn_ID" },
        { id: "addOn_active_status", title: "AddOn_Active_Status" },
        { id: "addOn_item_name", title: "AddOn_Item_Name" },
        { id: "addOn_description", title: "AddOn_Description" },
        { id: "addOn_item_id", title: "AddOn_Item_Id" },
        { id: "addOn_amount", title: "AddOn_Amount" },
        { id: "addOn_quantity", title: "AddOn_Quantity" },
        { id: "response_status", title: "Response_Status" },
        { id: "status_message", title: "Status_Message" },
    ]
};

/**
 * Event name mappings for different subscription types
 */
const EVENT_NAME_MAPPINGS = {
    Plans: ["Create Plan payflow", "Fetch Plan PayFlow"],
    AddOns: ["Create AddOn", "Fetch AddOn", "Delete AddOn"],
    Subscriptions: [
        "Create Subscription PayFlow", "Fetch Subscription PayFlow", "Cancel Subscription PayFlow",
        "Update Subscription PayFlow", "Fetch Pending Update", "Cancel subscription update",
        "Pause Subscription PayFlow", "Resume Subscription PayFlow", "Subscription Invoice PayFlow", "Delete offer"
    ]
};

module.exports.generateSubscriptionReports = async function (args) { // NOSONAR
    console.log("args>>", args);
    let { id } = args;
    console.log("id>>", id);

    if (!id) {
        id = 1;
    }

    const todayDate = moment().tz("Asia/Kolkata").format("YYYYMMDD");
    const uploadDir = path.join(config.dirpath, '../subReports');
    const fileName = `${todayDate}${Date.now()}`;

    if (!fs.existsSync(uploadDir)) {
        fs.mkdirSync(uploadDir, { recursive: true });
    }

    if (!fs.existsSync(uploadDir)) {
        fs.mkdirSync(uploadDir, { recursive: true });
    }

    // Build match query for database filtering
    const matchQuery = buildMatchQuery(args);
    console.log("matchQuery>>>", matchQuery);

    // Fetch data from database
    const data = await subscriptionLogsModel.aggregate([
        { $match: matchQuery },
        {
            $project: {
                ref_no: 1,
                subscription_id: 1,
                plan_id: 1,
                addOn_id: 1,
                acq_res_body: 1,
                status: 1,
                status_message: 1,
            }
        }
    ]);

    console.log("data>>>>", data);

    // Determine report type and format data accordingly
    const reportType = args.type || 'All';
    const csvWriter = createCsvWriter({
        path: `${uploadDir}/${fileName}.csv`,
        header: CSV_HEADERS[reportType]
    });

    const formattedData = formatDataByType(data, reportType);

    console.log("formattedData>>>>", formattedData);

    await csvWriter.writeRecords(formattedData);
    console.log('...Done');

    await subscriptionReports.updateOne({ _id: id }, {
        $set: {
            fileName: `${fileName}.csv`,
            status: "COMPLETED"
        }
    });

    return `${uploadDir}/${fileName}.csv`;
};

/**
 * Build MongoDB match query from arguments
 * @param {Object} args - Query arguments
 * @returns {Object} MongoDB match query
 */
function buildMatchQuery(args) {
    const matchQuery = {};

    // Date range filters
    if (args.from_date) {
        matchQuery["createdAt"] = { ...matchQuery["createdAt"], $gte: new Date(args.from_date) };
    }

    if (args.to_date) {
        const toDate = new Date(args.to_date);
        toDate.setUTCHours(23, 59, 59, 999);
        matchQuery["createdAt"] = { ...matchQuery["createdAt"], $lte: toDate };
    }

    // Event name filters based on type
    if (!args.sub_type && args.type && EVENT_NAME_MAPPINGS[args.type]) {
        matchQuery["event_name"] = { $in: EVENT_NAME_MAPPINGS[args.type] };
    }

    if (args.sub_type) {
        matchQuery["event_name"] = args.sub_type;
    }

    if (args.order_token) {
        matchQuery["ref_no"] = args.order_token;
    }

    return matchQuery;
}

/**
 * Format data based on report type
 * @param {Array} data - Raw data from database
 * @param {string} reportType - Type of report (Plans, Subscriptions, AddOns, All)
 * @returns {Array} Formatted data array
 */
function formatDataByType(data, reportType) {
    const formatters = {
        Plans: formatPlansData,
        Subscriptions: formatSubscriptionsData,
        AddOns: formatAddOnsData,
        All: formatAllData
    };

    const formatter = formatters[reportType] || formatAllData;
    return data.map(formatter);
}

/**
 * Format individual item for Plans report
 */
function formatPlansData(item) {
    const resBody = item.acq_res_body || {};
    const resItem = resBody.item || {};

    return {
        ref_no: item.ref_no || "",
        subscription_id: item.subscription_id || "",
        plan_id: item.plan_id || "",
        active_status: resItem.active || "",
        plan_interval: resBody.interval || "",
        plan_period: resBody.period || "",
        plan_item_name: wrapInQuotes(resItem.name),
        plan_description: wrapInQuotes(resItem.description),
        plan_item_id: resItem.id || "",
        plan_amount: resItem.amount || "",
        response_status: item.status || "",
        status_message: wrapInQuotes(item.status_message),
    };
}

/**
 * Format individual item for Subscriptions report
 */
function formatSubscriptionsData(item) {
    const resBody = item.acq_res_body || {};

    return {
        ref_no: item.ref_no || "",
        subscription_id: item.subscription_id || "",
        plan_id: item.plan_id || "",
        status: resBody.status || "",
        start_date: resBody.start_at || "",
        end_date: resBody.end_at || "",
        charge_date: resBody.charge_at || "",
        expire_date: resBody.expire_by || "",
        total_bill_count: resBody.total_count || "",
        paid_bill_count: resBody.paid_count || "",
        remaining_bill_count: resBody.remaining_count || "",
        customer_notify: resBody.customer_notify || "",
        short_url: resBody.short_url || "",
        response_status: item.status || "",
        status_message: wrapInQuotes(item.status_message),
    };
}

/**
 * Format individual item for AddOns report
 */
function formatAddOnsData(item) {
    const resBody = item.acq_res_body || {};
    const resItem = resBody.item || {};

    return {
        ref_no: item.ref_no || "",
        subscription_id: item.subscription_id || "",
        addOn_id: item.addOn_id || "",
        active_status: resItem.active || "",
        addOn_item_name: wrapInQuotes(resItem.name),
        addOn_description: wrapInQuotes(resItem.description),
        addOn_item_id: resItem.id || "",
        addOn_amount: resItem.amount || "",
        addOn_quantity: resItem.quantity || "",
        addOn_created_at: resItem.created_at || "",
        addOn_invoice_id: resItem.invoice_id || "",
        response_status: item.status || "",
        status_message: wrapInQuotes(item.status_message),
    };
}

/**
 * Format individual item for comprehensive All report
 */
function formatAllData(item) {
    const resBody = item.acq_res_body || {};
    const resItem = resBody.item || {};
    const isPlan = resItem.type === "plan";
    const isAddOn = resItem.type === "addon";

    return {
        ref_no: item.ref_no || "",
        plan_id: item.plan_id || "",
        plan_active_status: isPlan ? (resItem.active || "") : "",
        plan_interval: resBody.interval || "",
        plan_period: resBody.period || "",
        plan_item_name: isPlan ? wrapInQuotes(resItem.name) : "",
        plan_description: isPlan ? wrapInQuotes(resItem.description) : "",
        plan_item_id: isPlan ? (resItem.id || "") : "",
        plan_amount: isPlan ? (resItem.amount || "") : "",
        subscription_id: item.subscription_id || "",
        subscription_status: resBody.status || "",
        subscription_start_date: resBody.start_at || "",
        subscription_end_date: resBody.end_at || "",
        subscription_charge_date: resBody.charge_at || "",
        subscription_expire_date: resBody.expire_by || "",
        total_bill_count: resBody.total_count || "",
        paid_bill_count: resBody.paid_count || "",
        remaining_bill_count: resBody.remaining_count || "",
        customer_notify: resBody.customer_notify || "",
        short_url: resBody.short_url || "",
        addOn_id: item.addOn_id || "",
        addOn_active_status: isAddOn ? (resItem.active || "") : "",
        addOn_item_name: isAddOn ? wrapInQuotes(resItem.name) : "",
        addOn_description: isAddOn ? wrapInQuotes(resItem.description) : "",
        addOn_item_id: isAddOn ? (resItem.id || "") : "",
        addOn_amount: isAddOn ? (resItem.amount || "") : "",
        addOn_quantity: isAddOn ? (resBody.quantity || "") : "",
        response_status: item.status || "",
        status_message: wrapInQuotes(item.status_message),
    };
}