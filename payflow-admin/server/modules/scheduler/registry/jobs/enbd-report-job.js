/**
 * ENBD Report Job Handler
 * 
 * Fully self-contained — NO dependency on scheduler/ folder.
 * Reads all config from merchant table (merchant.sftp_config).
 * Replicates the exact flow of scheduler/controller/enbd_report.js execute()
 * 
 * Flow:
 *   1a. generate-masked-report   — Generate masked XLSX/CSV report
 *   1b. password-encrypt         — Create password-protected ZIP for email
 *   1c. refund-report            — Generate refund report
 *   1d. refund-email             — Send refund report email with attachment
 *   2.  pgp-encrypt              — PGP encrypt report for SFTP
 *   3.  sftp-upload              — Upload PGP-encrypted file to primary SFTP
 *   4.  secondary-sftp-upload    — Upload masked report (no PGP) to secondary SFTP
 */

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const os = require('os');
const XLSX = require('xlsx');
const nodemailer = require('nodemailer');

// Models — from server/models (4 levels up)
const merchantModel = require('../../../../models/merchant');
const orderModel = require('../../../../models/order_model');
const xlsCardDetailsModel = require('../../../../models/xlsCardDetails');
const xlsPointsModel = require('../../../../models/xlsPoints');
const mrtCardTokenModel = require('../../../../models/mrt_card_token_details');
const mstCardTokenModel = require('../../../../models/mst_card_token_details');
const refundModel = require('../../../../models/refund_model');
const SmtpConfig = require('../../../../models/smtp_config');
const terminalModel = require('../../../../models/terminals');

// ScheduledJob model (within scheduler module)
const ScheduledJob = require('../../models/ScheduledJob');

// ─── Helpers ─────────────────────────────────────────────────────────────────

function getYesterdayDateRange() {
  // Same logic as original scheduler - uses local server time (Asia/Calcutta set in app.js)
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const startDate = new Date(yesterday); startDate.setHours(0, 0, 0, 0);
  const endDate = new Date(yesterday); endDate.setHours(23, 59, 59, 999);
  const formattedDate = yesterday.toISOString().split('T')[0]; // YYYY-MM-DD of yesterday
  
  // Filename uses TODAY's date (tomorrow relative to yesterday = today)
  const tomorrow = new Date(formattedDate);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const fileYear = tomorrow.getFullYear();
  const fileMonth = String(tomorrow.getMonth() + 1).padStart(2, '0');
  const fileDay = String(tomorrow.getDate()).padStart(2, '0');
  const fileDateFormatted = `${fileDay}${fileMonth}${fileYear}`; // ddmmyyyy for filename
  const fileDateISO = `${fileYear}-${fileMonth}-${fileDay}`; // YYYY-MM-DD for display

  return { startDate, endDate, formattedDate, fileDateFormatted, fileDateISO };
}

function formatDate(date) {
  if (!date) return '';
  const d = new Date(date);
  return `${String(d.getDate()).padStart(2,'0')}-${String(d.getMonth()+1).padStart(2,'0')}-${d.getFullYear()} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}:${String(d.getSeconds()).padStart(2,'0')}`;
}

function decryptCardDetails(encData, aesSalt, aesKey) {
  try {
    if (!encData || !aesSalt || !aesKey) return '';
    const key = Buffer.from(aesKey, 'hex');
    const salt = Buffer.from(aesSalt, 'hex');
    const decipher = crypto.createCipheriv('aes-256-gcm', key, salt);
    let dec = decipher.update(encData, 'hex', 'utf8');
    dec += decipher.final('utf8');
    return dec;
  } catch (_) { return ''; }
}

async function getCardDetails(transId, orderId, merchant, enableMasking) {
  try {
    const xlsCard = await xlsCardDetailsModel.findOne({ trans_id: transId, orderId }).lean();
    if (!xlsCard?.payflow_id) return '';
    const mrt = await mrtCardTokenModel.findOne({ payflow_id: xlsCard.payflow_id }).lean();
    if (!mrt?.card_id) return '';
    const mst = await mstCardTokenModel.findById(mrt.card_id).lean();
    if (!mst) return '';
    if (!enableMasking && mst.enc_card_details && merchant.aes_salt) {
      const dec = decryptCardDetails(mst.enc_card_details, merchant.aes_salt, merchant.sftp_config?.aes_key || '');
      if (dec) return dec;
    }
    return mst.mask_card_details || '';
  } catch (_) { return ''; }
}

async function getModuleName(apiKey) {
  if (!apiKey) return '';
  try { const t = await terminalModel.findOne({ api_key: apiKey }).lean(); return t?.name || ''; }
  catch (_) { return ''; }
}

function getTmpDir(subDir) {
  const dir = path.join(os.tmpdir(), 'enbd_reports', subDir);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// ─── Email HTML Template (matches original) ──────────────────────────────────
function buildEmailHtml(data) {
  return `<!DOCTYPE html><html><head><style>
body{font-family:Arial,sans-serif;line-height:1.6;color:#333}
.container{max-width:600px;margin:0 auto;padding:20px}
.header{background-color:#4CAF50;color:white;padding:20px;text-align:center}
.content{background-color:#f9f9f9;padding:20px;border:1px solid #ddd}
.info-row{margin:10px 0;padding:10px;background-color:white;border-left:4px solid #4CAF50}
.label{font-weight:bold;color:#555}.value{color:#333}
.footer{text-align:center;padding:20px;color:#777;font-size:12px}
.status-success{color:#4CAF50;font-weight:bold}
</style></head><body><div class="container">
<div class="header"><h2>Refund Report Notification</h2></div>
<div class="content">
<p>Dear Team,</p>
<p>The refund report has been successfully generated and processed. Please find the details below:</p>
<div class="info-row"><span class="label">Job Name:</span> <span class="value">${data.JOB_NAME || 'N/A'}</span></div>
<div class="info-row"><span class="label">Report Date:</span> <span class="value">${data.REPORT_DATE || 'N/A'}</span></div>
<div class="info-row"><span class="label">Transaction Count:</span> <span class="value">${data.TRANSACTION_COUNT || 'N/A'}</span></div>
<div class="info-row"><span class="label">File Name:</span> <span class="value">${data.FILE_NAME || 'N/A'}</span></div>
${data.ENCRYPTED_FILE && data.ENCRYPTED_FILE !== 'N/A' ? `<div class="info-row"><span class="label">Encrypted File:</span> <span class="value">${data.ENCRYPTED_FILE}</span></div>` : ''}
${data.UPLOADED_FILE && data.UPLOADED_FILE !== 'N/A' ? `<div class="info-row"><span class="label">Uploaded File:</span> <span class="value">${data.UPLOADED_FILE}</span></div>` : ''}
<div class="info-row"><span class="label">Status:</span> <span class="value status-success">${data.STATUS || 'N/A'}</span></div>
<div class="info-row"><span class="label">Timestamp:</span> <span class="value">${data.TIMESTAMP || new Date().toLocaleString()}</span></div>
<p style="margin-top:15px;padding:10px;background-color:#FFF3E0;border-left:4px solid #FF9800;color:#E65100;">
<strong>Important:</strong> The attached report file is password-protected. Please use the password to open it.</p>
<p style="margin-top:20px;">This is an automated notification. Please do not reply to this email.</p>
</div><div class="footer"><p>&copy; ${new Date().getFullYear()} Report System. All rights reserved.</p></div>
</div></body></html>`;
}

async function sendEmail(recipients, data, attachmentPath) {
  const smtp = await SmtpConfig.findOne().lean();
  if (!smtp) throw new Error('SMTP not configured');
  const cleaned = recipients.map(e => e.trim().replace(/['"`\[\]]/g, '')).filter(e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
  if (!cleaned.length) throw new Error('No valid email recipients');
  const transport = nodemailer.createTransport({ host: smtp.Server, port: parseInt(smtp.PORT), auth: { user: smtp.User, pass: smtp.Password } });
  const attachments = attachmentPath && fs.existsSync(attachmentPath) ? [{ filename: path.basename(attachmentPath), path: attachmentPath }] : [];
  
  const msg = {
    from: smtp.from_email,
    to: cleaned.join(', '),
    bcc: smtp.Bcc,
    subject: 'ENBD Refund Report - ' + (data.STATUS || 'Notification'),
    html: buildEmailHtml(data),
    attachments
  };
  await transport.sendMail(msg);
  return { success: true, count: cleaned.length, recipients: cleaned };
}


// ═══════════════════════════════════════════════════════════════════════════════
// MAIN HANDLER
// ═══════════════════════════════════════════════════════════════════════════════

async function enbdReportJob(payload, step) {

  // ── Load config ─────────────────────────────────────────────────────────────
  let merchant, sftpConfig, mid, liabilityId, reportPassword;
  try {
    const merchantId = payload.merchantId || '';
    if (merchantId) merchant = await merchantModel.findById(merchantId).lean();
    if (!merchant) {
      const jobDoc = await ScheduledJob.findOne({ handler: { $in: ['enbd-report', 'ENBD_REPORT'] }, isEnabled: true }).lean();
      if (jobDoc?.merchantId) merchant = await merchantModel.findById(jobDoc.merchantId).lean();
    }
    if (!merchant) merchant = await merchantModel.findOne({ 'sftp_config.sftp_primary.enabled': true }).lean();
    if (!merchant) { step.fail('load-config', new Error('No merchant with SFTP config found')); return; }

    mid = merchant.mid;
    sftpConfig = merchant.sftp_config || {};
    liabilityId = sftpConfig.liability_id || '';
    reportPassword = sftpConfig.report_password || '';
    step.success('load-config', { mid, name: merchant.name, liabilityId });
  } catch (err) { step.fail('load-config', err); return; }

  // Determine date range: use custom dates if provided, otherwise use yesterday
  let startDate, endDate, fileDateFormatted, fileDateISO;
  const customDateRange = payload.customDateRange;
  
  if (customDateRange && customDateRange.startDate && customDateRange.endDate) {
    // Use custom date range - set time to start/end of day
    startDate = new Date(customDateRange.startDate);
    startDate.setHours(0, 0, 0, 0);
    endDate = new Date(customDateRange.endDate);
    endDate.setHours(23, 59, 59, 999);
    
    // Filename uses end date + 1 (same convention as default flow where yesterday's data gets today's date in filename)
    const fileDate = new Date(endDate);
    fileDate.setDate(fileDate.getDate() + 1);
    const fileYear = fileDate.getFullYear();
    const fileMonth = String(fileDate.getMonth() + 1).padStart(2, '0');
    const fileDay = String(fileDate.getDate()).padStart(2, '0');
    fileDateFormatted = `${fileDay}${fileMonth}${fileYear}`;
    fileDateISO = `${fileYear}-${fileMonth}-${fileDay}`;
    
  } else {
    // Default: use yesterday's date range
    const dateRange = getYesterdayDateRange();
    startDate = dateRange.startDate;
    endDate = dateRange.endDate;
    fileDateFormatted = dateRange.fileDateFormatted;
    fileDateISO = dateRange.fileDateISO;
  }
  
  const ddmmyyyy = fileDateFormatted; // Date for filename
  const enableMasking = sftpConfig.enable_masking !== false;

  // Record date range and filter details in step output for UI visibility
  step.success('date-range-filters', {
    dateMode: customDateRange ? 'custom' : 'default (yesterday)',
    startDate: startDate.toISOString(),
    endDate: endDate.toISOString(),
    fileDate: fileDateISO,
    mid,
    enableMasking,
    liabilityId
  });

  // ── Fetch transactions ──────────────────────────────────────────────────────
  let transactions;
  try {
    const refundTransIds = await refundModel.distinct('trans_id', { mid, requestID: { $exists: true, $ne: null, $ne: '' }, createdAt: { $gte: startDate, $lte: endDate } });
    const q = { $or: [{ 'merchant.mid': mid, createdAt: { $gte: startDate, $lte: endDate } }] };
    if (refundTransIds.length) q.$or.push({ trans_id: { $in: refundTransIds } });
    transactions = await orderModel.find(q).sort({ createdAt: -1 }).lean();
    step.success('fetch-transactions', { count: transactions.length, from: startDate.toISOString(), to: endDate.toISOString(), refundTransIds: refundTransIds.length });
  } catch (err) { step.fail('fetch-transactions', err); return; }

  // ── Step 1a: Generate masked report ─────────────────────────────────────────
  let reportFilePath, reportFileName, reportRows = [], orderIds = [];
  try {
    const parsedHeaders = { terminalId: merchant.balance_api_body?.TID || merchant.balance_api_body?.tid || merchant.balance_api_body?.terminal_id || merchant.balance_api_body?.['Terminal-ID'] || '' };
    for (const order of transactions) {
      const xlsPoints = await xlsPointsModel.findOne({ orderId: order._id, IsRedeem: true, refId: { $exists: true, $ne: null, $ne: '' }, requestID: { $exists: true, $ne: null, $ne: '' } }).lean();
      if (!xlsPoints) continue;
      const cardDetails = await getCardDetails(order.trans_id, order._id, merchant, enableMasking);
      const cardNumber = cardDetails.split('|')[1] || cardDetails || '';
      const moduleName = await getModuleName(order.api_key);
      const redeemAmt = xlsPoints.conversionType === 'POINT_TO_POINT' ? (Math.round((xlsPoints.used || 0) * (xlsPoints.destination?.point_aed_ratio || 0) * 100) / 100) : (xlsPoints.pointValue || 0);

      // Calculate Partner Points Transferred (only for POINT_TO_POINT)
      let partnerPointsTransferred = '-';
      let partnerPointsAEDValue = '-';
      if (xlsPoints.conversionType === 'POINT_TO_POINT') {
        const points = xlsPoints.used || 0;
        const conversionRatio = xlsPoints.destination?.conversion_ratio || 0;
        const partnerPoints = Math.round(points * conversionRatio * 100) / 100;
        const partnerLandingCostRatio = xlsPoints.destination?.partner_landing_cost_ratio || 0;
        const partnerLandingAmount = Math.round(partnerPoints * partnerLandingCostRatio * 100) / 100;
        partnerPointsTransferred = partnerPoints;
        partnerPointsAEDValue = partnerLandingAmount;
      }

      const buildRow = (txnType, reqId, txnDate) => ({ 'LinkID_XLSTxnID': xlsPoints.refId || '', 'Card_Number': cardNumber, 'Txn_Date': txnDate || formatDate(order.createdAt), 'Points_Redeemed': xlsPoints.numberofpointsredeemed || 0, 'Redeem_Amount': redeemAmt, 'Txn_Type': txnType, 'Module': moduleName || order.additional_info?.module?.name || '-', 'Terminal ID': parsedHeaders.terminalId, 'X-Request-ID': reqId || xlsPoints.requestID || '', 'Partner_Points_Transferred': partnerPointsTransferred, 'Partner_Points_Transferred_AED_Value': partnerPointsAEDValue });
      if (xlsPoints.IsRedeem && xlsPoints.IsCancel) {
        const refunds = await refundModel.find({ trans_id: order.trans_id, requestID: { $exists: true, $ne: null, $ne: '' }, createdAt: { $gte: startDate, $lte: endDate } }).lean();
        if (refunds.length) {
          const oDate = new Date(order.createdAt);
          if (oDate >= startDate && oDate <= endDate) reportRows.push(buildRow('Redeem', xlsPoints.requestID, null));
          for (const r of refunds) reportRows.push(buildRow('Void', r.requestID, formatDate(r.createdAt)));
        } else {
          const oDate = new Date(order.createdAt);
          if (oDate >= startDate && oDate <= endDate) reportRows.push(buildRow('Redeem', xlsPoints.requestID, null));
        }
      } else {
        reportRows.push(buildRow(xlsPoints.IsRedeem ? 'Redeem' : '', xlsPoints.requestID, null));
      }
      orderIds.push(order._id);
    }
    // Write XLSX
    const headers = ['LinkID_XLSTxnID','Card_Number','Txn_Date','Points_Redeemed','Redeem_Amount','Txn_Type','Module','Terminal ID','X-Request-ID','Partner_Points_Transferred','Partner_Points_Transferred_AED_Value'];
    const ws = XLSX.utils.json_to_sheet(reportRows, { header: headers });
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'ENBD Report');
    // Write report in format from DB (csv or xlsx)
    const reportFormat = (sftpConfig.report_format || 'csv').toLowerCase();
    if (reportFormat === 'csv') {
      const csvHeaders = headers.join(',');
      const csvRows = reportRows.map(row => headers.map(h => (row[h] || '').toString().includes(',') ? `"${row[h]}"` : (row[h] || '')).join(','));
      const csvContent = [csvHeaders, ...csvRows].join('\n');
      reportFileName = `RewardsHub_Daily_redemption_Report_${ddmmyyyy}_${liabilityId}_PayFlow.csv`;
      reportFilePath = path.join(getTmpDir('masked'), reportFileName);
      fs.writeFileSync(reportFilePath, csvContent, 'utf8');
    } else {
      reportFileName = `RewardsHub_Daily_redemption_Report_${ddmmyyyy}_${liabilityId}_PayFlow.xlsx`;
      reportFilePath = path.join(getTmpDir('masked'), reportFileName);
      XLSX.writeFile(wb, reportFilePath);
    }
    step.success('generate-masked-report', { fileName: reportFileName, filePath: reportFilePath, rows: reportRows.length, format: reportFormat });
  } catch (err) { step.fail('generate-masked-report', err); return; }

  // ── Step 1b: Password-encrypted ZIP for email ───────────────────────────────
  let passwordZipPath = reportFilePath, passwordZipName = reportFileName;
  if (reportPassword) {
    try {
      const archiver = require('archiver');
      try { archiver.registerFormat('zip-encrypted', require('archiver-zip-encrypted')); } catch (_) {}
      const zipName = `RewardsHub_Daily_redemption_Report_${ddmmyyyy}_${liabilityId}_PayFlow.zip`;
      const zipPath = path.join(getTmpDir('encrypted'), zipName);
      const output = fs.createWriteStream(zipPath);
      const archive = archiver('zip-encrypted', { zlib: { level: 9 }, encryptionMethod: 'aes256', password: reportPassword });
      await new Promise((res, rej) => { output.on('close', res); output.on('error', rej); archive.on('error', rej); archive.pipe(output); archive.file(reportFilePath, { name: reportFileName }); archive.finalize(); });
      passwordZipPath = zipPath; passwordZipName = zipName;
      step.success('password-encrypt', { fileName: zipName, filePath: zipPath });
    } catch (err) { step.fail('password-encrypt', err); /* non-blocking */ }
  } else { step.skip('password-encrypt', 'No report_password configured'); }

  // ── Step 1c: Refund Report ──────────────────────────────────────────────────
  let refundFilePath = null, refundFileName = null, refundCount = 0;
  try {
    const refundTxns = await refundModel.find({ mid, cancel_points: { $gt: 0 }, status: 'PARTIAL_REFUNDED', createdAt: { $gte: startDate, $lte: endDate } }).lean();
    const refundedTxns = await refundModel.find({ mid, cancel_points: { $gt: 0 }, status: 'REFUNDED', createdAt: { $gte: startDate, $lte: endDate } }).lean();
    // Include REFUNDED txns that also have PARTIAL_REFUNDED records
    const allRefunds = [...refundTxns];
    for (const r of refundedTxns) {
      const hasPR = await refundModel.exists({ trans_id: r.trans_id, cancel_points: { $gt: 0 }, status: 'PARTIAL_REFUNDED' });
      if (hasPR) allRefunds.push(r);
    }
    const refundRows = [];
    for (const txn of allRefunds) {
      const order = await orderModel.findOne({ trans_id: txn.trans_id }).lean();
      if (!order) continue;
      const xlsPts = await xlsPointsModel.findOne({ orderId: order._id, IsRedeem: true, IsCancel: true, cancel_points: { $gt: 0 } }).lean();
      if (!xlsPts) continue;
      const cardId = await (async () => { const x = await xlsCardDetailsModel.findOne({ trans_id: txn.trans_id, orderId: order._id }).lean(); if (!x?.payflow_id) return null; const m = await mrtCardTokenModel.findOne({ payflow_id: x.payflow_id }).lean(); return m?.card_id || null; })();
      let cardNum = ''; if (cardId) { const mst = await mstCardTokenModel.findById(cardId).lean(); cardNum = mst?.mask_card_details || ''; }
      const mod = await getModuleName(order.api_key);
      refundRows.push({ module: mod || '-', payflow_txn_id: txn.trans_id, merchant_id: order.merchant_order_token || '', NI_refund_id: txn.acq_refund_id?.toString() || '', payflow_refund_id: txn._id.toString(), card_number: cardNum.split(' | ')[1] || cardNum, txn_date: formatDate(txn.createdAt), txn_amount: txn.total_amount || 0, txn_points: xlsPts.numberofpointsredeemed || 0, txn_refund_amount: txn.amount || 0, txn_refund_points: txn.cancel_points || 0, txn_remaining_amount: txn.remaining_amnt || 0, txn_remaining_points: txn.remaining_cancel_points || 0, txn_type: txn.amount > 0 && txn.cancel_points > 0 ? 'Cash + Points' : txn.cancel_points > 0 ? 'Points' : 'Cash' });
    }
    refundCount = refundRows.length;
    const refHeaders = ['module','payflow_txn_id','merchant_id','NI_refund_id','payflow_refund_id','card_number','txn_date','txn_amount','txn_points','txn_refund_amount','txn_refund_points','txn_remaining_amount','txn_remaining_points','txn_type'];
    const rws = XLSX.utils.json_to_sheet(refundRows, { header: refHeaders });
    const rwb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(rwb, rws, 'Refund Transactions');
    // Write refund report in format from DB (csv or xlsx)
    const refundFormat = (sftpConfig.report_format || 'csv').toLowerCase();
    if (refundFormat === 'csv') {
      const csvH = refHeaders.join(',');
      const csvR = refundRows.map(row => refHeaders.map(h => (row[h] || '').toString().includes(',') ? `"${row[h]}"` : (row[h] || '')).join(','));
      const csvContent = [csvH, ...csvR].join('\n');
      refundFileName = `Refund_RewardsHub_Daily_redemption_Report_${ddmmyyyy}_${liabilityId}_PayFlow.csv`;
      refundFilePath = path.join(getTmpDir('refund'), refundFileName);
      fs.writeFileSync(refundFilePath, csvContent, 'utf8');
    } else {
      refundFileName = `Refund_RewardsHub_Daily_redemption_Report_${ddmmyyyy}_${liabilityId}_PayFlow.xlsx`;
      refundFilePath = path.join(getTmpDir('refund'), refundFileName);
      XLSX.writeFile(rwb, refundFilePath);
    }

    // Password-encrypt the refund report into a ZIP (same as original scheduler)
    if (reportPassword) {
      try {
        const archiver = require('archiver');
        try { archiver.registerFormat('zip-encrypted', require('archiver-zip-encrypted')); } catch (_) {}
        const refundZipName = refundFileName.replace(/\.(csv|xlsx)$/, '.zip');
        const refundZipPath = path.join(getTmpDir('refund'), refundZipName);
        const output = fs.createWriteStream(refundZipPath);
        const archive = archiver('zip-encrypted', { zlib: { level: 9 }, encryptionMethod: 'aes256', password: reportPassword });
        await new Promise((res, rej) => { output.on('close', res); output.on('error', rej); archive.on('error', rej); archive.pipe(output); archive.file(refundFilePath, { name: refundFileName }); archive.finalize(); });
        // Replace with ZIP file
        fs.unlinkSync(refundFilePath);
        refundFilePath = refundZipPath;
        refundFileName = refundZipName;
      } catch (zipErr) {
        console.warn('[enbd-report] Refund ZIP encryption failed (sending unencrypted):', zipErr.message);
      }
    }

    step.success('refund-report', { fileName: refundFileName, filePath: refundFilePath, rows: refundCount });
  } catch (err) { step.fail('refund-report', err); /* non-blocking */ }

  // ── Step 1d: Send Refund Report Email ───────────────────────────────────────
  let enbdRefundReportRecipients = merchant.sftp_config.refund_report_recipients || [];
  // Support both new format [{ id, email }] and legacy [string]
  const refundRecipientEmails = enbdRefundReportRecipients.map(r => typeof r === 'string' ? r : r.email).filter(Boolean);
  if (refundRecipientEmails.length > 0 && refundFilePath) {
    try {
      await sendEmail(refundRecipientEmails, { JOB_NAME: `ENBD Report (Refund)`, REPORT_DATE: fileDateISO, TRANSACTION_COUNT: refundCount, FILE_NAME: refundFileName, STATUS: refundCount === 0 ? 'Success (No Transactions)' : 'Success', TIMESTAMP: new Date().toLocaleString() }, refundFilePath);
      step.success('refund-email', { recipients: refundRecipientEmails.length, txnCount: refundCount });
    } catch (err) { step.fail('refund-email', err); /* non-blocking */ }
  } else { step.skip('refund-email', refundRecipientEmails.length === 0 ? 'No recipients configured' : 'No refund report file'); }

  // ── Step 2: PGP Encryption ──────────────────────────────────────────────────
  let pgpFilePath = reportFilePath;
  if (sftpConfig.pgp_encryption?.enabled && sftpConfig.pgp_encryption?.public_key) {
    try {
      const openpgp = require('openpgp');
      const fileBuffer = fs.readFileSync(reportFilePath);
      const publicKey = await openpgp.readKey({ armoredKey: sftpConfig.pgp_encryption.public_key });
      const message = await openpgp.createMessage({ binary: fileBuffer });
      const encrypted = await openpgp.encrypt({ message, encryptionKeys: publicKey, format: 'binary' });
      const pgpName = reportFileName + '.pgp';
      pgpFilePath = path.join(getTmpDir('pgp'), pgpName);
      fs.writeFileSync(pgpFilePath, Buffer.from(encrypted));
      step.success('pgp-encrypt', { fileName: pgpName, filePath: pgpFilePath });
    } catch (err) { step.fail('pgp-encrypt', err); pgpFilePath = reportFilePath; }
  } else { step.skip('pgp-encrypt', 'PGP not enabled'); }

  // ── Step 3: Primary SFTP Upload ─────────────────────────────────────────────
  if (sftpConfig.sftp_primary?.enabled) {
    try {
      const Client = require('ssh2-sftp-client');
      const sftp = new Client();
      const cfg = sftpConfig.sftp_primary;
      await sftp.connect({ host: cfg.host, port: cfg.port || 22, username: cfg.username, password: cfg.password, readyTimeout: 60000 });
      const remotePath = path.posix.join(cfg.remote_path || '/', path.basename(pgpFilePath));
      try { const exists = await sftp.exists(cfg.remote_path); if (!exists) await sftp.mkdir(cfg.remote_path, true); } catch (_) {}
      await sftp.put(pgpFilePath, remotePath);
      await sftp.end();
      if (orderIds.length) await orderModel.updateMany({ _id: { $in: orderIds } }, { $set: { sftp_uploaded: true, sftp_uploaded_at: new Date() } });
      step.success('sftp-upload', { host: cfg.host, remotePath, localFile: pgpFilePath });
    } catch (err) { step.fail('sftp-upload', err); }
  } else { step.skip('sftp-upload', 'Primary SFTP not enabled'); }

  // ── Step 4: Secondary SFTP Upload (masked, no PGP) ──────────────────────────
  if (sftpConfig.sftp_secondary?.enabled) {
    try {
      const Client = require('ssh2-sftp-client');
      const sftp = new Client();
      const cfg = sftpConfig.sftp_secondary;
      await sftp.connect({ host: cfg.host, port: cfg.port || 22, username: cfg.username, password: cfg.password, readyTimeout: 60000 });
      const remotePath = path.posix.join(cfg.remote_path || '/', reportFileName);
      try { const exists = await sftp.exists(cfg.remote_path); if (!exists) await sftp.mkdir(cfg.remote_path, true); } catch (_) {}
      await sftp.put(reportFilePath, remotePath);
      await sftp.end();
      step.success('secondary-sftp-upload', { host: cfg.host, remotePath, localFile: reportFilePath });
    } catch (err) { step.fail('secondary-sftp-upload', err); }
  } else { step.skip('secondary-sftp-upload', 'Secondary SFTP not enabled'); }

  // ── Cleanup ─────────────────────────────────────────────────────────────────
  try {
    [reportFilePath, pgpFilePath, passwordZipPath, refundFilePath].forEach(f => { if (f && fs.existsSync(f)) fs.unlinkSync(f); });
  } catch (_) {}

}

module.exports = enbdReportJob;
