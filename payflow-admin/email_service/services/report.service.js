const json2csv = require('json2csv').parse;
const path = require('path');
const fs = require('fs');
const moment = require('moment-timezone');
const mongoose = require('mongoose');
const pdfkit = require('pdfkit');

const orders_model = require('../models/order_model');
const Merchant = require('../models/merchant');
const Acquirer = require('../models/acquirer');
const logger = require('./logger.service');
const { timezone, getDateRangeByFrequency, formatDateRange } = require('../utils/dateHelper');
const { getReportsDirectory } = require('../utils/fileHelper');
const { type } = require('os');

const moduleName = 'report.service';

/**
 * Format date for empty report based on report type and frequency
 */
function formatEmptyReportDate(reportType, frequency, startDate, endDate) {
  if (reportType === 'scheduled') {
    if (frequency === 'daily') {
      return moment(startDate).format('YYYY-MM-DD');
    } else if (frequency === 'weekly') {
      return formatDateRange(startDate, endDate);
    } else {
      return moment(startDate).format('MMMM, YYYY');
    }
  } else {
    return `${moment(startDate).format('YYYY-MM-DD HH:mm:ss')} to ${moment(endDate).format('YYYY-MM-DD HH:mm:ss')}`;
  }
}

/**
 * Generate report data based on frequency (daily/weekly/monthly)
 */
async function generateReportDataByFrequency(frequency, merchantId) {
  const { startDate, endDate, dateFormat } = getDateRangeByFrequency(frequency);

  const ordersData = await orders_model.aggregate([
    {
      $match: {
        'merchant.id': new mongoose.Types.ObjectId(merchantId),
        createdAt: { $gte: startDate, $lte: endDate }
      }
    },
    {
      $lookup: {
        from: 'merchants',
        localField: 'merchant.id',
        foreignField: '_id',
        as: 'merchantDetails'
      }
    },
    { $unwind: '$merchantDetails' },
    {
      $group: {
        _id: {
          date: { $dateToString: { format: dateFormat, date: '$createdAt', timezone } },
          merchantName: '$merchantDetails.name',
          currency: '$curr_code'
        },
        totalTransactions: { $sum: 1 },
        capturedTransactions: {
          $sum: { $cond: [{ $eq: ['$status', 'CAPTURED'] }, 1, 0] }
        },
        totalVolume: { $sum: '$amount' },
        capturedVolume: {
          $sum: { $cond: [{ $eq: ['$status', 'CAPTURED'] }, '$amount', 0] }
        }
      }
    },
    { $sort: { '_id.date': 1 } }
  ]);

  const reportData = ordersData.map(data => ({
    merchantName: data._id.merchantName,
    date: moment(data._id.date).format('DD-MM-YYYY'),
    currency: data._id.currency,
    totalTransactions: data.totalTransactions,
    capturedTransactions: data.capturedTransactions,
    totalVolume: Number((data.totalVolume / 100).toFixed(2)),
    capturedVolume: Number((data.capturedVolume / 100).toFixed(2))
  }));

  return { reportData, startDate, endDate };
}

async function generateSummaryReportDataByFrequency(frequency, merchantIds, report_type,monthly=null) {

  let reportData = [];
  let { startDate, endDate } = getDateRangeByFrequency(frequency);
  if (report_type === "Day_Month_Report") {
     const baseDate = new Date();
    startDate = `${baseDate.getFullYear()}-${String(baseDate.getMonth() + 1).padStart(2, '0')}-01T00:00:00.000`;
    endDate = `${baseDate.getFullYear()}-${String(baseDate.getMonth() + 1).padStart(2, '0')}-${String(monthly || baseDate.getDate()).padStart(2, '0')}T23:59:59.999`;
    // const { startDate, endDate } = getDateRangeByFrequency("monthly");
    reportData = await orders_model.aggregate(getMerchantDailySummary(startDate, endDate,merchantIds));
  } else if (report_type === "Daily_Merchant_Report") {
    reportData = await orders_model.aggregate(getDailyMerchantReport(startDate, endDate, merchantIds));
  } else if (report_type === "Monthly_Merchant_Report") {
    const { startDate, endDate } = getDateRangeByFrequency("monthly");
    reportData = await orders_model.aggregate(getMerchantMonthlyReport(merchantIds, startDate, endDate));
  } else if (report_type === "Summary_Report") {
    reportData = await generateReportDataForDateRangeForSummary(startDate, endDate, merchantIds);
  }
  return { reportData, startDate, endDate, report_type };
}


function getMerchantDailySummary(startDate, endDate, merchantIds) {
  const matchStage = {
    createdAt: {
      $gte: new Date(startDate),
      $lte: new Date(endDate)
    }
  };

  // Apply merchant filter ONLY if merchantIds is provided
  if (Array.isArray(merchantIds) && merchantIds.length > 0) {
    matchStage["merchant.id"] = {
      $in: merchantIds.map(id => new mongoose.Types.ObjectId(id))
    };
  }

  return [
    {
      $match: matchStage
    },

    /* 2️⃣ Normalize fields */
    {
      $addFields: {
        statusUpper: { $toUpper: "$status" },
        amountNum: { $toDouble: { $ifNull: ["$amount", 0] } },
        refundedAmountNum: {
          $toDouble: { $ifNull: ["$refunded_amount", 0] }
        },
        formattedDate: {
          $dateToString: {
            format: "%Y-%m-%d",
            date: "$createdAt"
          }
        }
      }
    },

    /* 3️⃣ Group */
    {
      $group: {
        _id: {
          merchant_mid: "$merchant.mid",
          merchant_name: "$merchant.name",
          currency: "$curr_code",
          date: "$formattedDate"
        },

        successCount: {
          $sum: {
            $cond: [
              {
                $in: [
                  "$statusUpper",
                  [
                    "CAPTURED",
                    "REFUNDED",
                    "PARTIALLY REFUNDED",
                    "PARTIAL_REFUNDED",
                    "REFUND_PENDING",
                    "REFUND FAILED",
                    "REFUND_FAILED"
                  ]
                ]
              },
              1,
              0
            ]
          }
        },

        successAmount: {
          $sum: {
            $switch: {
              branches: [
                { case: { $eq: ["$statusUpper", "CAPTURED"] }, then: "$amountNum" },
                {
                  case: {
                    $in: [
                      "$statusUpper",
                      ["PARTIALLY REFUNDED", "PARTIAL_REFUNDED"]
                    ]
                  },
                  then: { $subtract: ["$amountNum", "$refundedAmountNum"] }
                },
                {
                  case: {
                    $in: [
                      "$statusUpper",
                      ["REFUND_PENDING", "REFUND FAILED", "REFUND_FAILED"]
                    ]
                  },
                  then: "$amountNum"
                }
              ],
              default: 0
            }
          }
        },

        refundCount: {
          $sum: {
            $cond: [
              {
                $in: [
                  "$statusUpper",
                  ["REFUNDED", "PARTIALLY REFUNDED", "PARTIAL_REFUNDED"]
                ]
              },
              1,
              0
            ]
          }
        },

        refundAmount: {
          $sum: {
            $switch: {
              branches: [
                { case: { $eq: ["$statusUpper", "REFUNDED"] }, then: "$amountNum" },
                {
                  case: {
                    $in: [
                      "$statusUpper",
                      ["PARTIALLY REFUNDED", "PARTIAL_REFUNDED"]
                    ]
                  },
                  then: "$refundedAmountNum"
                }
              ],
              default: 0
            }
          }
        },

        inProgressCount: {
          $sum: {
            $cond: [
              { $in: ["$statusUpper", ["PENDING", "INPROGRESS"]] },
              1,
              0
            ]
          }
        },

        inProgressAmount: {
          $sum: {
            $cond: [
              { $in: ["$statusUpper", ["PENDING", "INPROGRESS"]] },
              "$amountNum",
              0
            ]
          }
        },

        inCreatedCount: {
          $sum: {
            $cond: [
              { $in: ["$statusUpper", ["CREATED", "INITIATED", "INIT"]] },
              1,
              0
            ]
          }
        },

        inCreatedAmount: {
          $sum: {
            $cond: [
              { $in: ["$statusUpper", ["CREATED", "INITIATED", "INIT"]] },
              "$amountNum",
              0
            ]
          }
        },

        failCount: {
          $sum: {
            $cond: [
              {
                $in: [
                  "$statusUpper",
                  ["FAILED", "FAIL", "DECLINED", "REJECTED"]
                ]
              },
              1,
              0
            ]
          }
        },

        failAmount: {
          $sum: {
            $cond: [
              {
                $in: [
                  "$statusUpper",
                  ["FAILED", "FAIL", "DECLINED", "REJECTED"]
                ]
              },
              "$amountNum",
              0
            ]
          }
        }
      }
    },

    { $sort: { "_id.merchant_mid": 1, "_id.date": 1 } },

    {
      $project: {
        _id: 0,
        Mid: "$_id.merchant_mid",
        Name: "$_id.merchant_name",
        Currency: "$_id.currency",
        Date: "$_id.date",

        Success_Count: "$successCount",
        Success_Amount: "$successAmount",
        Refund_Count: "$refundCount",
        Refund_Amount: "$refundAmount",
        Fail_Count: "$failCount",
        Fail_Amount: "$failAmount",
        In_Progress_Count: "$inProgressCount",
        In_Progress_Amount: "$inProgressAmount",
        In_Created_Count: "$inCreatedCount",
        In_Created_Amount: "$inCreatedAmount"
      }
    }
  ];
}


function getDailyMerchantReport(startDate, endDate, merchantIds = null) {
  const matchStage = {
    createdAt: {
      $gte: new Date(startDate),
      $lt: new Date(endDate)
    }
  };

  if (Array.isArray(merchantIds) && merchantIds.length > 0) {
    matchStage["merchant.id"] = {
      $in: merchantIds.map(id => new mongoose.Types.ObjectId(id))
    };
  }
  return [
    {
      $match: matchStage
    },
    {
      $sort: {
        "merchant.name": 1,
        createdAt: 1
      }
    },
    {
      $project: {
        _id: 0,

        MID: "$merchant.mid",
        Merchant_Name: "$merchant.name",
        Merchant_Token: "$merchant_order_token",
        Transaction_id: "$trans_id",

        Datetime: {
          $dateToString: {
            format: "%Y-%m-%d %H:%M:%S",
            date: "$createdAt",
            timezone: "Asia/Kolkata"
          }
        },

        Amount: "$amount",
        Currency: "$curr_code",
        Status: "$status",

        Acquirer_Id: "$acquirer_transaction_id",
        Acquirer_Name: {
          $ifNull: ["$acquirer_name", "-"]
        },

        Payment_Method: "$payment_method",
        Customer_Email: "$customer_email",
        Customer_Mobile: "$customer_mobile",
        Customer_First_Name: "$customer_first_name",
        Customer_Last_Name: "$customer_last_name"
      }
    },

  ];
}



 const getFunnelReport = async (startDate, endDate, acquirerIds = null) => {
  try {
    // Build match condition
    const matchCondition = {
      createdAt: {
        $gte: new Date(startDate),
        $lte: new Date(endDate)
      }
    };
    
    // Add acquirer filter if provided
    if (acquirerIds && acquirerIds.length > 0) {
      if (Array.isArray(acquirerIds)) {
        matchCondition.acquirer_id = { $in: acquirerIds };
      } else {
        matchCondition.acquirer_id = acquirerIds;
      }
    }

    // Fetch all raw order data
    const orderData = await orders_model.find(matchCondition).lean();

    // PASS 1: Build acquirer name map (handle duplicates)
    // Key: acquirerId, Value: best name found (prefer non-empty names)
    const acquirerNameMap = new Map();
    
    for (const transaction of orderData) {
      const acquirerId = transaction.acquirer_id;
      const transactionName = transaction.acquirer_name;
      
      // If no name exists yet for this ID, or current one is better, update it
      if (!acquirerNameMap.has(acquirerId)) {
        // Initialize with the transaction name or Unknown
        acquirerNameMap.set(acquirerId, transactionName || 'Unknown');
      } else if (!acquirerNameMap.get(acquirerId) || acquirerNameMap.get(acquirerId) === 'Unknown') {
        // If current stored name is empty/Unknown but this transaction has a name, update it
        if (transactionName && transactionName !== '') {
          acquirerNameMap.set(acquirerId, transactionName);
        }
      }
      // Otherwise keep the existing name (preference to first valid name found)
    }

    // PASS 2: Aggregate transactions by acquirerId only
    const acquirerStatusMap = new Map();

    for (const transaction of orderData) {
      const acquirerId = transaction.acquirer_id;
      const status = (transaction.status || '').toUpperCase();
      const amount = transaction.amount || 0;

      // Initialize entry if not exists
      if (!acquirerStatusMap.has(acquirerId)) {
        const acquirerName = acquirerNameMap.get(acquirerId) || 'Unknown';
        
        acquirerStatusMap.set(acquirerId, {
          acquirerId,
          acquirerName,
          CREATED_COUNT: 0,
          CAPTURED_COUNT: 0,
          INPROGRESS_COUNT: 0,
          REFUNDED_COUNT: 0,
          PARTIAL_REFUNDED_COUNT: 0,
          FAIL_COUNT: 0,
          DROPED_COUNT: 0,
          INIT_COUNT: 0,
          CREATED_AMOUNT: 0,
          CAPTURED_AMOUNT: 0,
          INPROGRESS_AMOUNT: 0,
          REFUNDED_AMOUNT: 0,
          PARTIAL_REFUNDED_AMOUNT: 0,
          FAIL_AMOUNT: 0,
          DROPED_AMOUNT: 0,
          INIT_AMOUNT: 0,
          totalAmount: 0,
          totalCount: 0
        });
      }

      const acquirerData = acquirerStatusMap.get(acquirerId);

      // Update counts and amounts by status
      if (status === 'CREATED') {
        acquirerData.CREATED_COUNT++;
        acquirerData.CREATED_AMOUNT += amount;
      } else if (status === 'CAPTURED') {
        acquirerData.CAPTURED_COUNT++;
        acquirerData.CAPTURED_AMOUNT += amount;
      } else if (status === 'INPROGRESS') {
        acquirerData.INPROGRESS_COUNT++;
        acquirerData.INPROGRESS_AMOUNT += amount;
      } else if (status === 'REFUNDED') {
        acquirerData.REFUNDED_COUNT++;
        acquirerData.REFUNDED_AMOUNT += amount;
      } else if (status === 'PARTIAL_REFUNDED') {
        acquirerData.PARTIAL_REFUNDED_COUNT++;
        acquirerData.PARTIAL_REFUNDED_AMOUNT += amount;
      } else if (status === 'FAIL') {
        acquirerData.FAIL_COUNT++;
        acquirerData.FAIL_AMOUNT += amount;
      } else if (status === 'DROPED') {
        acquirerData.DROPED_COUNT++;
        acquirerData.DROPED_AMOUNT += amount;
      } else if (status === 'INIT') {
        acquirerData.INIT_COUNT++;
        acquirerData.INIT_AMOUNT += amount;
      }

      acquirerData.totalAmount += amount;
      acquirerData.totalCount++;
    }

    // FALLBACK: Query Acquirer collection for any entries still marked as 'Unknown'
    const unknownAcquirers = Array.from(acquirerStatusMap.entries())
      .filter(([_, data]) => data.acquirerName === 'Unknown')
      .map(([id, _]) => id);

    if (unknownAcquirers.length > 0) {
      const acquirerLookup = await Acquirer.find({ _id: { $in: unknownAcquirers } }, { _id: 1, name: 1 }).lean();
      
      // Create lookup map from database results
      const acquirerDbMap = new Map();
      acquirerLookup.forEach(aq => {
        acquirerDbMap.set(String(aq._id), aq.name || 'Unknown');
      });

      // Update entries with names from database
      for (const [acquirerId, acquirerData] of acquirerStatusMap.entries()) {
        if (acquirerData.acquirerName === 'Unknown') {
          const dbName = acquirerDbMap.get(String(acquirerId));
          if (dbName && dbName !== 'Unknown') {
            acquirerData.acquirerName = dbName;
          }
        }
      }
    }

    // Convert Map to array and calculate metrics
    const transformedData = Array.from(acquirerStatusMap.values()).map(data => {
      const totalCount = data.totalCount || 1;
      const capturedCount = data.CAPTURED_COUNT || 1;
      const createdCount = data.CREATED_COUNT || 1;
      const capturedAmount = data.CAPTURED_AMOUNT || 1;
      
      return {
        acquirerId: data.acquirerId,
        acquirerName: data.acquirerName,
        
        // Status counts
        CREATED_COUNT: data.CREATED_COUNT,
        INPROGRESS_COUNT: data.INPROGRESS_COUNT,
        CAPTURED_COUNT: data.CAPTURED_COUNT,
        FAIL_COUNT: data.FAIL_COUNT,
        REFUNDED_COUNT: data.REFUNDED_COUNT,
        PARTIAL_REFUNDED_COUNT: data.PARTIAL_REFUNDED_COUNT,
        DROPED_COUNT: data.DROPED_COUNT,
        INIT_COUNT: data.INIT_COUNT,
        totalCount: data.totalCount,
        
        // Status amounts (rounded)
        CREATED_AMOUNT: Math.round(data.CREATED_AMOUNT * 100) / 100,
        INPROGRESS_AMOUNT: Math.round(data.INPROGRESS_AMOUNT * 100) / 100,
        CAPTURED_AMOUNT: Math.round(data.CAPTURED_AMOUNT * 100) / 100,
        FAIL_AMOUNT: Math.round(data.FAIL_AMOUNT * 100) / 100,
        REFUNDED_AMOUNT: Math.round(data.REFUNDED_AMOUNT * 100) / 100,
        PARTIAL_REFUNDED_AMOUNT: Math.round(data.PARTIAL_REFUNDED_AMOUNT * 100) / 100,
        DROPED_AMOUNT: Math.round(data.DROPED_AMOUNT * 100) / 100,
        INIT_AMOUNT: Math.round(data.INIT_AMOUNT * 100) / 100,
        totalAmount: Math.round(data.totalAmount * 100) / 100,
        
        // Calculated metrics
        successRate: Math.round((data.CAPTURED_COUNT / totalCount) * 100 * 100) / 100,
        conversionRate: data.CREATED_COUNT > 0 ? Math.round((data.CAPTURED_COUNT / createdCount) * 100 * 100) / 100 : 0,
        refundRate: data.CAPTURED_COUNT > 0 ? Math.round(((data.REFUNDED_COUNT + data.PARTIAL_REFUNDED_COUNT) / capturedCount) * 100 * 100) / 100 : 0,
        dropRate: Math.round((data.DROPED_COUNT / totalCount) * 100 * 100) / 100,
        failureRate: Math.round((data.FAIL_COUNT / totalCount) * 100 * 100) / 100,
        avgTransactionValue: data.CAPTURED_COUNT > 0 ? Math.round((data.CAPTURED_AMOUNT / capturedCount) * 100) / 100 : 0,
        refundAmountRate: data.CAPTURED_AMOUNT > 0 ? Math.round(((data.REFUNDED_AMOUNT + data.PARTIAL_REFUNDED_AMOUNT) / capturedAmount) * 100 * 100) / 100 : 0
      };
    });

    // Sort by success rate descending
    transformedData.sort((a, b) => b.successRate - a.successRate);

    return transformedData;
  } catch (error) {
    logger.error(moduleName, 'Error in getFunnelReport', { error: error.message, startDate, endDate, acquirerIds });
    throw error;
  }
};







  function getMerchantMonthlyReport(merchantId, startDate, endDate) {
  return [
    /* 1️⃣ Filter by date range & merchant */
    {
      $match: {
        createdAt: {
          $gte: new Date(startDate),
          $lte: new Date(endDate)
        },
        "merchant.id": { $in: merchantId.map(id => new mongoose.Types.ObjectId(id)) }
      }
    },

    /* 2️⃣ Normalize fields */
    {
      $addFields: {
        statusUpper: { $toUpper: "$status" },
        amountNum: { $toDouble: { $ifNull: ["$amount", 0] } },
        refundedAmountNum: { $toDouble: { $ifNull: ["$refunded_amount", 0] } },
        day: { $dayOfMonth: { date: "$createdAt", timezone: "Asia/Kolkata" } },
        month: { $month: { date: "$createdAt", timezone: "Asia/Kolkata" } },
        year: { $year: { date: "$createdAt", timezone: "Asia/Kolkata" } }
      }
    },
    {
      $addFields: {
        // Create formatted date with month abbreviation
        formattedDate: {
          $concat: [
            // Zero-padded day
            { $cond: [{ $lt: ["$day", 10] }, "0", ""] },
            { $toString: "$day" },
            "-",
            // Month abbreviation
            {
              $switch: {
                branches: [
                  { case: { $eq: ["$month", 1] }, then: "Jan" },
                  { case: { $eq: ["$month", 2] }, then: "Feb" },
                  { case: { $eq: ["$month", 3] }, then: "Mar" },
                  { case: { $eq: ["$month", 4] }, then: "Apr" },
                  { case: { $eq: ["$month", 5] }, then: "May" },
                  { case: { $eq: ["$month", 6] }, then: "Jun" },
                  { case: { $eq: ["$month", 7] }, then: "Jul" },
                  { case: { $eq: ["$month", 8] }, then: "Aug" },
                  { case: { $eq: ["$month", 9] }, then: "Sep" },
                  { case: { $eq: ["$month", 10] }, then: "Oct" },
                  { case: { $eq: ["$month", 11] }, then: "Nov" },
                  { case: { $eq: ["$month", 12] }, then: "Dec" }
                ],
                default: "Unknown"
              }
            },
            "-",
            // Year
            { $toString: "$year" }
          ]
        }
      }
    },

    /* 3️⃣ Group by merchant + day */
    {
      $group: {
        _id: {
          mid: "$merchant.mid",
          name: "$merchant.name",
          currency: "$curr_code",
          date: "$formattedDate"
        },

        /* ✅ SUCCESS */
        successCount: {
          $sum: {
            $cond: [
              {
                $in: [
                  "$statusUpper",
                  [
                    "CAPTURED",
                  ]
                ]
              },
              1,
              0
            ]
          }
        },
        successAmount: {
          $sum: {
            $switch: {
              branches: [
                { case: { $eq: ["$statusUpper", "CAPTURED"] }, then: "$amountNum" },
                {
                  case: {
                    $in: [
                      "$statusUpper",
                      ["PARTIALLY REFUNDED", "PARTIAL_REFUNDED"]
                    ]
                  },
                  then: { $subtract: ["$amountNum", "$refundedAmountNum"] }
                },
                {
                  case: {
                    $in: [
                      "$statusUpper",
                      ["REFUND_PENDING", "REFUND FAILED", "REFUND_FAILED"]
                    ]
                  },
                  then: "$amountNum"
                }
              ],
              default: 0
            }
          }
        },

        /* 🔁 REFUND */
        refundCount: {
          $sum: {
            $cond: [
              {
                $in: [
                  "$statusUpper",
                  ["REFUNDED", "PARTIALLY REFUNDED", "PARTIAL_REFUNDED"]
                ]
              },
              1,
              0
            ]
          }
        },
        refundAmount: {
          $sum: {
            $switch: {
              branches: [
                { case: { $eq: ["$statusUpper", "REFUNDED"] }, then: "$amountNum" },
                {
                  case: {
                    $in: [
                      "$statusUpper",
                      ["PARTIALLY REFUNDED", "PARTIAL_REFUNDED"]
                    ]
                  },
                  then: "$refundedAmountNum"
                }
              ],
              default: 0
            }
          }
        },

        /* ⏳ IN PROGRESS */
        inProgressCount: {
          $sum: {
            $cond: [{ $in: ["$statusUpper", ["PENDING", "INPROGRESS"]] }, 1, 0]
          }
        },
        inProgressAmount: {
          $sum: {
            $cond: [{ $in: ["$statusUpper", ["PENDING", "INPROGRESS"]] }, "$amountNum", 0]
          }
        },

        /* 🆕 CREATED */
        inCreatedCount: {
          $sum: {
            $cond: [{ $in: ["$statusUpper", ["CREATED", "INITIATED", "INIT"]] }, 1, 0]
          }
        },
        inCreatedAmount: {
          $sum: {
            $cond: [{ $in: ["$statusUpper", ["CREATED", "INITIATED", "INIT"]] }, "$amountNum", 0]
          }
        },

        /* ❌ FAILED */
        failCount: {
          $sum: {
            $cond: [{ $in: ["$statusUpper", ["FAILED", "FAIL", "DECLINED", "REJECTED"]] }, 1, 0]
          }
        },
        failAmount: {
          $sum: {
            $cond: [{ $in: ["$statusUpper", ["FAILED", "FAIL", "DECLINED", "REJECTED"]] }, "$amountNum", 0]
          }
        },

        /* 🔢 TOTAL */
        totalTransactions: { $sum: 1 }
      }
    },

    /* 4️⃣ Sort by date */
    {
      $sort: { "_id.date": 1 }
    },

    /* 5️⃣ Final Excel-style output */
    {
      $project: {
      _id: 0,
      Date: "$_id.date",      // stays DATE
      Mid: "$_id.mid",
      Name: "$_id.name",
      Currency: "$_id.currency",

      Success_Count: "$successCount",
      Success_Amount: "$successAmount",

      Fail_Count: "$failCount",
      Fail_Amount: "$failAmount",

      Refund_Count: "$refundCount",
      Refund_Amount: "$refundAmount",

      In_Progress_Count: "$inProgressCount",
      In_Progress_Amount: "$inProgressAmount",

      In_Created_Count: "$inCreatedCount",
      In_Created_Amount: "$inCreatedAmount"
    }

    }
  ]
}



/**
 * Generate report data for a custom date range
 */
async function generateReportDataForDateRange(startDate, endDate, merchantId) {
  logger.info(moduleName, `Generating report for merchantId ${merchantId}`, { startDate, endDate });

  const ordersData = await orders_model.aggregate([
    {
      $match: {
        'merchant.id': new mongoose.Types.ObjectId(merchantId),
        createdAt: { $gte: startDate, $lte: endDate }
      }
    },
    {
      $lookup: {
        from: 'merchants',
        localField: 'merchant.id',
        foreignField: '_id',
        as: 'merchantDetails'
      }
    },
    { $unwind: '$merchantDetails' },
    {
      $group: {
        _id: {
          date: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone } },
          merchantName: '$merchantDetails.name',
          currency: '$curr_code'
        },
        totalTransactions: { $sum: 1 },
        capturedTransactions: {
          $sum: { $cond: [{ $eq: ['$status', 'CAPTURED'] }, 1, 0] }
        },
        totalVolume: { $sum: '$amount' },
        capturedVolume: {
          $sum: { $cond: [{ $eq: ['$status', 'CAPTURED'] }, '$amount', 0] }
        }
      }
    },
    { $sort: { '_id.date': 1 } }
  ]);

  return ordersData.map(data => ({
    merchantName: data._id.merchantName,
    date: moment(data._id.date).format('DD-MM-YYYY'),
    currency: data._id.currency,
    totalTransactions: data.totalTransactions,
    capturedTransactions: data.capturedTransactions,
    totalVolume: (data.totalVolume / 100).toFixed(2),
    capturedVolume: (data.capturedVolume / 100).toFixed(2)
  }));
}


//old code for instant report summary
async function generateReportDataForDateRangeForSummary(startDate, endDate, merchantIds) {


  logger.info(moduleName, `Generating report for merchantIds ${merchantIds}`, { startDate, endDate });

  // Format date range string
  const formatDate = (date) => {
    return new Date(date).toLocaleDateString();
  };
  const dateRangeStr = `${formatDate(startDate)} - ${formatDate(endDate)}`;

  const ObjectIds = merchantIds.map(id => new mongoose.Types.ObjectId(id));

  // Try multiple approaches to match merchant - handle different merchant field structures
  const ordersData = await orders_model.aggregate([
    {
      $match: {
        createdAt: {
          $gte: new Date(startDate),
          $lte: new Date(endDate)
        },
        "merchant.id": { $in: ObjectIds }
      }
    },
    {
      $group: {
        _id: {
          mid: '$merchant.mid',
          merchantName: '$merchant.name',
          merchantCurrency: '$merchant.base_currency',
        },
        totalTxns: { $sum: 1 },
        transactions: {
          $push: {
            status: '$status',
            amount: '$amount',
            refunded_amount: { $ifNull: ['$refunded_amount', 0] },
            createdAt: '$createdAt',
            curr_code: '$curr_code'
          }
        }
      }
    },
    { $sort: { '_id.merchantName': 1 } }
  ]);


  // If no data found, try a simpler query to debug
  if (ordersData.length === 0) {
    console.log("No data found with merchant.mid, trying merchant.id");
  }

  // If still no data, return empty array
  if (ordersData.length === 0) {
    logger.warn(moduleName, `No orders found for merchantId ${merchantIds} in date range`);
    return [];
  }

  // Process results to calculate all metrics in the requested format
  return ordersData.map(group => {
    const { mid, merchantName, merchantCurrency } = group._id;
    const transactions = group.transactions;

    // Get currency - use merchant currency or fallback to transaction currency
    let finalCurrency = merchantCurrency;

    // If still not found, check the first transaction's currency
    if (!finalCurrency && transactions.length > 0 && transactions[0].curr_code) {
      finalCurrency = transactions[0].curr_code;
    }

    // Initialize counters for the requested format
    let successCount = 0;
    let successAmount = 0;
    let failCount = 0;
    let failAmount = 0;
    let refundCount = 0;
    let refundAmount = 0;
    let inProgressCount = 0;
    let inProgressAmount = 0;
    let inCreatedCount = 0;
    let inCreatedAmount = 0;

    // Process each transaction
    transactions.forEach(txn => {
      const status = txn.status ? txn.status.toUpperCase() : '';
      const amount = txn.amount || 0;
      const refundedAmt = txn.refunded_amount || 0;

      // Categorize transactions based on status
      switch (status) {
        // Success statuses
        case 'CAPTURED':
          successCount++;
          successAmount += amount;
          break;

        case 'REFUNDED':
          successCount++;
          refundCount++;
          refundAmount += amount;
          break;

        case 'PARTIALLY REFUNDED':
        case 'PARTIAL_REFUNDED':
          successCount++;
          refundCount++;
          refundAmount += refundedAmt;
          successAmount += (amount - refundedAmt);
          break;

        case 'REFUND_PENDING':
        case 'REFUND FAILED':
        case 'REFUND_FAILED':
          successCount++;
          successAmount += amount;
          break;

        // Pending/In Progress statuses
        case 'PENDING':
        case 'INPROGRESS':
          inProgressCount++;
          inProgressAmount += amount;
          break;

        // Created statuses
        case 'CREATED':
        case 'INITIATED':
        case 'INIT':
          inCreatedCount++;
          inCreatedAmount += amount;
          break;

        // Failed statuses
        case 'FAILED':
        case 'FAIL':
        case 'DECLINED':
        case 'REJECTED':
          failCount++;
          failAmount += amount;
          break;

        default:
          // Handle any other statuses as created
          inCreatedCount++;
          inCreatedAmount += amount;
      }
    });

    return {
      Mid: mid || 'N/A',
      Name: merchantName || 'N/A',
      Currency: finalCurrency || 'N/A',
      Date: dateRangeStr,
      Success_Count: successCount,
      Success_Amount: (successAmount / 100).toFixed(2),
      Fail_Count: failCount,
      Fail_Amount: (failAmount / 100).toFixed(2),
      Refund_Count: refundCount,
      Refund_Amount: (refundAmount / 100).toFixed(2),
      In_Progress_Count: inProgressCount,
      In_Progress_Amount: (inProgressAmount / 100).toFixed(2),
      In_Created_Count: inCreatedCount,
      In_Created_Amount: (inCreatedAmount / 100).toFixed(2)
    };
  });
}




//  */
// async function generateCombinedReportDataByFrequency(frequency, merchantIds) {
//   let combinedData = [];
//   let startDate, endDate;

//   for (const mId of merchantIds) {
//     const { reportData, startDate: s, endDate: e } = await generateReportDataByFrequency(frequency, mId);
//     startDate = startDate || s;
//     endDate = endDate || e;

//     if (reportData?.length > 0) {
//       combinedData.push(...reportData);
//     }
//   }

//   // If no data, provide dummy zeroed row
//   if (combinedData.length === 0) {
//     combinedData = [{
//       merchantName: 'N/A',
//       date: moment(startDate).format('DD-MM-YYYY'),
//       currency: 'N/A',
//       totalTransactions: 0,
//       capturedTransactions: 0,
//       totalVolume: 0,
//       capturedVolume: 0
//     }];
//   }

//   return { combinedData, startDate, endDate };
// }

/**
 * Generate CSV report
 */
function generateCSVReport(data, filePath, merchantName, reportType, frequency, startDate, endDate, type) {
  fields = []
  if (type) {
    if (frequency === 'weekly') {
      this.fields = [
        { label: 'Mid', value: 'Mid' },
        { label: 'Name', value: 'Name' },
        { label: 'Currency', value: 'Currency' },
        { label: 'From', value: 'From' },
        { label: 'To', value: 'To' },
        { label: 'Success Count', value: 'Success_Count' },
        { label: 'Success Amount', value: 'Success_Amount' },
        { label: 'Fail Count', value: 'Fail_Count' },
        { label: 'Fail_Amount', value: 'Fail_Amount' },
        { label: 'Refund Count', value: 'Refund_Count' },
        { label: 'Refund Amount', value: 'Refund_Amount' },
        { label: 'In Progress Count', value: 'In_Progress_Count' },
        { label: 'In Progress Amount', value: 'In_Progress_Amount' },
        { label: 'In Created Count', value: 'In_Created_Count' },
        { label: 'In Created Amount', value: 'In_Created_Amount' }
      ];
    } else if ((frequency === 'daily' || !frequency) &&
  type === 'Daily_Merchant_Report') {
      // CORRECTED: Assign to this.fields instead of creating local const
      this.fields = [
        { label: 'MID', value: 'MID' },
        { label: 'Merchant Name', value: 'Merchant_Name' },
        { label: 'Merchant Token', value: 'Merchant_Token' },
        { label: 'Transaction ID', value: 'Transaction_id' },
        { label: 'Datetime', value: 'Datetime' },
        { label: 'Amount', value: 'Amount' },
        { label: 'Currency', value: 'Currency' },
        { label: 'Status', value: 'Status' },
        { label: 'Acquirer ID', value: 'Acquirer_Id' },
        { label: 'Acquirer Name', value: 'Acquirer_Name' },
        { label: 'Payment Method', value: 'Payment_Method' },
        { label: 'Customer Email', value: 'Customer_Email' },
        { label: 'Customer Mobile', value: 'Customer_Mobile' },
        { label: 'Customer First Name', value: 'Customer_First_Name' },
        { label: 'Customer Last Name', value: 'Customer_Last_Name' }
      ];
    } else if ((frequency === 'monthly' || frequency === 'daily') && type === "Monthly_Merchant_Report") {
      this.fields = [
        { label: 'Mid', value: 'MID' },
        { label: 'Name', value: 'Name' },
        { label: 'Date', value: 'Date' },
        { label: 'Currency', value: 'Currency' },
        { label: 'Success Count', value: 'Success Count' },
        { label: 'Success Amount', value: 'Success Amt' },
        { label: 'Fail Count', value: 'Fail Count' },
        { label: 'Fail Amount', value: 'Fail Amt' },
        { label: 'Refund Count', value: 'Refund Count' },
        { label: 'Refund Amount', value: 'Refund Amt' },
        { label: 'In Progress Count', value: 'In Progress Count' },
        { label: 'In Progress Amount', value: 'In Progress Amt' },
        { label: 'In Created Count', value: 'In Created Count' },
        { label: 'In Created Amount', value: 'In Created Amt' }
      ];
    } else if (!frequency && type === "Funnel_Report") {
      this.fields = [
        { label: 'Acquirer ID', value: 'acquirerId' },
        { label: 'Acquirer Name', value: 'acquirerName' },
        { label: 'CREATED ', value: 'CREATED_AMOUNT' },
        { label: 'INPROGRESS ', value: 'INPROGRESS_AMOUNT' },
        { label: 'CAPTURED ', value: 'CAPTURED_AMOUNT' },
        { label: 'FAIL ', value: 'FAIL_AMOUNT' },
        { label: 'REFUNDED', value: 'REFUNDED_AMOUNT' }, 
        { label: 'PARTIAL_REFUNDED', value: 'PARTIAL_REFUNDED_AMOUNT' },
        { label: 'DROPED', value: 'DROPED_AMOUNT' },
        { label: 'Total', value: 'totalAmount' },
        { label: 'Success Rate(%)', value: 'successRate' },
      ];

    } else {
      this.fields = [
        { label: 'Mid', value: 'Mid' },
        { label: 'Name', value: 'Name' },
        { label: 'Currency', value: 'Currency' },
        { label: 'Date', value: 'Date' },
        { label: 'Success Count', value: 'Success_Count' },
        { label: 'Success Amount', value: 'Success_Amount' },
        { label: 'Fail Count', value: 'Fail_Count' },
        { label: 'Fail Amount', value: 'Fail_Amount' },
        { label: 'Refund Count', value: 'Refund_Count' },
        { label: 'Refund Amount', value: 'Refund_Amount' },
        { label: 'In Progress Count', value: 'In_Progress_Count' },
        { label: 'In Progress Amount', value: 'In_Progress_Amount' },
        { label: 'In Created Count', value: 'In_Created_Count' },
        { label: 'In Created Amount', value: 'In_Created_Amount' }
      ];
    }
  } else {
    this.fields = [
        { label: 'Mid', value: 'Mid' },
        { label: 'Name', value: 'Name' },
        { label: 'Currency', value: 'Currency' },
        { label: 'Date', value: 'Date' },
        { label: 'Success Count', value: 'Success_Count' },
        { label: 'Success Amount', value: 'Success_Amount' },
        { label: 'Fail Count', value: 'Fail_Count' },
        { label: 'Fail Amount', value: 'Fail_Amount' },
        { label: 'Refund Count', value: 'Refund_Count' },
        { label: 'Refund Amount', value: 'Refund_Amount' },
        { label: 'In Progress Count', value: 'In_Progress_Count' },
        { label: 'In Progress Amount', value: 'In_Progress_Amount' },
        { label: 'In Created Count', value: 'In_Created_Count' },
        { label: 'In Created Amount', value: 'In_Created_Amount' }
      ];
  }
  let csvData;
  if (frequency === 'daily' &&
    type !== "Monthly_Merchant_Report" &&
    type !== "Day_Month_Report" && type !== "Daily_Merchant_Report") {
    data = data.map(row => ({
      ...row,
      Date: moment(startDate).format('YYYY-MM-DD')
    }));

  } else if (frequency === 'weekly') {
    data = data.map(row => ({
      ...row,
      From: moment(startDate).format('YYYY-MM-DD'),
      To: moment(endDate).format('YYYY-MM-DD')
    }));
    data = data.map(({ Date, ...rest }) => rest); // Remove 'date' field

  } else if (frequency === 'monthly' && type == "Day_Month_Report" ) {
    data = data.map(row => ({
      ...row,
      Date: moment(row.Date).format('D-MMM-YYYY').toLowerCase() // 1-Jan-2026
    }));
  }




  if (!data || data.length === 0) {
    data = [{
      merchantName,
      date: formatEmptyReportDate(reportType, frequency, startDate, endDate),
      currency: 'N/A',
      totalTransactions: 0,
      capturedTransactions: 0,
      totalVolume: 0,
      capturedVolume: 0
    }];
  }

  csvData = json2csv(data, { fields: this.fields });
  fs.writeFileSync(filePath, csvData);
}



/**
 * Generate downloadable report (CSV or PDF)
 */
async function generateDownloadableReport(options) {
  let { data, format, merchantName, reportType, frequency, startDate, endDate, type } = options;
  let fileName = '';
  const currentDate = moment().format('DD-MM-YYYY');

  if (reportType === 'scheduled') {
    if (frequency === 'daily') {
      if (type) {
        if (type === "Summary_Report") {
             fileName = `${merchantName}_Day_${type}_${moment(startDate).format('DD-MM-YYYY')}.${format}`;
        } else {
             fileName = `${merchantName}_${type}_${currentDate}.${format}`;
        }
      } else {
             fileName = `${merchantName}_daily_${currentDate}.${format}`;
      }
    } else if (frequency === 'weekly') {
      fileName = `${merchantName}_Weekly_${type}${moment(startDate).format('YYYY-MM-DD')}_to_${moment(endDate).format('YYYY-MM-DD')}.${format}`;
    } else if (frequency === 'monthly') {
      if (type === "Monthly_Merchant_Report" || type === "Day_Month_Report") {
        fileName = `${merchantName}_${type}_${moment(startDate).format('MMMM')}_${moment(startDate).format('YYYY')}.${format}`;
      } else {
        fileName = `${merchantName}_Monthly_${type}_${moment(startDate).format('MMMM')}_${moment(startDate).format('YYYY')}.${format}`;
      }
    }
  } else if (reportType === 'instant') {
    fileName = `${merchantName}_${type}_${moment(startDate).format('YYYY-MM-DD')}_to_${moment(endDate).format('YYYY-MM-DD')}.${format}`;
  } else {
    logger.error(moduleName, 'Unsupported report type', { reportType });
    throw new Error('Unsupported report type');
  }

  const filePath = path.join(getReportsDirectory(), fileName);

  if (format === 'csv') {
    generateCSVReport(data, filePath, merchantName, reportType, frequency, startDate, endDate,type);
  } else {
    logger.error(moduleName, 'Unsupported format', { format });
    throw new Error('Unsupported format');
  }

  return filePath;
}

module.exports = {
  generateReportDataByFrequency,
  generateReportDataForDateRange,
  generateDownloadableReport,
  generateSummaryReportDataByFrequency,
  generateReportDataForDateRangeForSummary,
  getMerchantDailySummary,
  getDailyMerchantReport,
  getMerchantMonthlyReport,
  getFunnelReport
};
