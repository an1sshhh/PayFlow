/**
 * Transactions Report Service (reports-server)
 * Self-contained — no dependency on base.controller or base_routes.
 * Uses the same `reports` collection and CSV structure as the original flow.
 */

const createCsvWriter = require('csv-writer').createObjectCsvWriter;
const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
const moment = require('moment-timezone');

const orders_model = require('../../models/order_model');
const reports      = require('../../models/reports');

const TIMEZONE   = 'Asia/Kolkata';
const UPLOAD_DIR = path.resolve(__dirname, '../../../uploads');

/**
 * Generate a CSV transactions report asynchronously.
 * @param {Object} args - { from_date, to_date, status, acquirer, merchant, fileName, id }
 */
async function generateTransactionsReport(args) {
  const { from_date, to_date, status, acquirer, merchant, fileName: fileFormat = 'csv', id } = args;

  try {
    if (!fs.existsSync(UPLOAD_DIR)) {
      fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    }

    const todayDate = moment().tz(TIMEZONE).format('YYYYMMDD');
    const baseName  = `${todayDate}${Date.now()}`;
    const filePath  = path.join(UPLOAD_DIR, `${baseName}.csv`);

    const csvWriter = createCsvWriter({
      path: filePath,
      header: [
        { id: 'status',                              title: 'Status' },
        { id: 'curr_code',                           title: 'Currency' },
        { id: 'amount',                              title: 'Amount' },
        { id: 'merchant_order_token',                title: 'Order_ID' },
        { id: 'mask_email',                          title: 'Customer_Email' },
        { id: 'mask_mobile',                         title: 'Customer_Mobile' },
        { id: 'customer_first_name',                 title: 'Customer_First_Name' },
        { id: 'customer_last_name',                  title: 'Customer_Last_Name' },
        { id: 'merchant_name',                       title: 'Merchant_Name' },
        { id: 'createdAt',                           title: 'Created_At' },
        { id: 'trans_id',                            title: 'Transaction_ID' },
        { id: 'acquirer_name',                       title: 'Acquirer_Name' },
        { id: 'coupon_code',                         title: 'Coupon_Code' },
        { id: 'payment_method_details_type',         title: 'Payment_Method_Details_Type' },
        { id: 'payment_method_details_provider',     title: 'Payment_Method_Details_Provider' },
        { id: 'payment_method_details_pay_id',       title: 'Acquirer_ID' },
        { id: 'payment_method_details_mask_vpa_id',  title: 'UPI_ID' },
        { id: 'fees_details_percent_fees',           title: 'Fees_Details_Percent_Fees' },
        { id: 'fees_details_fixed_fees',             title: 'Fees_Details_Fixed_Fees' },
        { id: 'fees_details_total_tdr',              title: 'Fees_Details_Total_TDR' },
        { id: 'fees_details_tax',                    title: 'Fees_Details_Tax' },
        { id: 'acq_fees_details_percent_fees',       title: 'Acq_Fees_Details_Percent_Fees' },
        { id: 'acq_fees_details_fixed_fees',         title: 'Acq_Fees_Details_Fixed_Fees' },
        { id: 'acq_fees_details_total_tdr',          title: 'Acq_Fees_Details_Total_TDR' },
        { id: 'acq_fees_details_tax',                title: 'Acq_Fees_Details_Tax' },
        { id: 'message',                             title: 'Message' },
        { id: 'supplier_message',                    title: 'Supplier_Message' },
        { id: 'failure_reason_message',              title: 'Failure_Reason' },
        { id: 'failure_step',                        title: 'Failure_Step' },
        { id: 'failure_source',                      title: 'Failure_Source' },
      ]
    });

    // Build match query
    const matchQuery = {};
    if (from_date) matchQuery.createdAt = { ...matchQuery.createdAt, $gte: new Date(moment(from_date).tz(TIMEZONE).startOf('day').toISOString()) };
    if (to_date)   matchQuery.createdAt = { ...matchQuery.createdAt, $lte: new Date(moment(to_date).tz(TIMEZONE).endOf('day').toISOString()) };
    if (status)    matchQuery.status    = status;
    if (acquirer)  matchQuery.acquirer  = acquirer;
    if (merchant && mongoose.Types.ObjectId.isValid(merchant)) {
      matchQuery['merchant.id'] = new mongoose.Types.ObjectId(merchant);
    }

    const orders_data = await orders_model.aggregate([
      { $match: matchQuery },
      { $addFields: { amount: { $divide: ['$amount', 100] } } },
      { $sort: { _id: -1 } },
      {
        $project: {
          status: 1, curr_code: 1, amount: 1, merchant_order_token: 1,
          customer_first_name: 1, customer_last_name: 1,
          merchant_name: '$merchant.name', createdAt: 1, trans_id: 1, acquirer_name: 1,
          coupon_code: 1,
          payment_method_details_type:         '$payment_method_details.type',
          payment_method_details_provider:     '$payment_method_details.provider',
          payment_method_details_pay_id:       '$payment_method_details.pay_id',
          payment_method_details_mask_vpa_id:  '$payment_method_details.upi.mask_vpa',
          fees_details_percent_fees:           '$fees_details.percent_fees',
          fees_details_fixed_fees:             '$fees_details.fixed_fees',
          fees_details_total_tdr:              '$fees_details.total_tdr',
          fees_details_tax:                    '$fees_details.tax',
          acq_fees_details_percent_fees:       '$acq_fees_details.percent_fees',
          acq_fees_details_fixed_fees:         '$acq_fees_details.fixed_fees',
          acq_fees_details_total_tdr:          '$acq_fees_details.total_tdr',
          acq_fees_details_tax:                '$acq_fees_details.tax',
          message: 1, supplier_message: 1,
          failure_reason_message:  { $ifNull: ['$failure_reason.message', '$message'] },
          failure_step:            { $ifNull: ['$failure_reason.step',    ''] },
          failure_source:          { $ifNull: ['$failure_reason.source',  ''] },
          mask_email: 1, mask_mobile: 1
        }
      }
    ]).allowDiskUse(true);

    // Format dates for CSV
    orders_data.forEach(order => {
      order.createdAt = new Date(order.createdAt).toLocaleString('en-IN', {
        timeZone: TIMEZONE, day: '2-digit', month: '2-digit', year: 'numeric',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
      }).replace(/\//g, '-').replace(',', '');
    });

    await csvWriter.writeRecords(JSON.parse(JSON.stringify(orders_data)));

    await reports.updateOne({ _id: id }, { $set: { fileName: `${baseName}.csv`, status: 'COMPLETED' } });

  } catch (error) {
    console.error('[TransactionsReport] Error generating report:', error);
    await reports.updateOne({ _id: id }, { $set: { status: 'INITIATED' } }).catch(() => {});
  }
}

/**
 * Get file path for download.
 * @param {String} fileName
 * @returns {String|null}
 */
function getFilePath(fileName) {
  if (!fileName || !/^[\w\-\.]+$/.test(fileName)) return null;
  const filePath = path.resolve(UPLOAD_DIR, fileName);
  if (!filePath.startsWith(UPLOAD_DIR)) return null;
  if (!fs.existsSync(filePath)) return null;
  return filePath;
}

module.exports = { generateTransactionsReport, getFilePath, UPLOAD_DIR };
