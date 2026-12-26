const XLSX = require('xlsx');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const config = require('../config');

const merchantModel = require('../models/merchant');
const orderModel = require('../models/order_model');
const mrtCardTokenModel = require('../models/mrt_card_token_details');
const mstCardTokenModel = require('../models/mst_card_token_details');
const xlsPointsModel = require('../models/xlsPoints');
const xlsCardDetailsModel = require('../models/xlsCardDetails');
const terminalModel = require('../models/terminal');
const refundModel = require('../models/refund');
const SchedulerJourneyLog = require('../models/scheduler_journey_log');

/**
 * Service for generating ENBD transaction reports
 */
class ENBDReportService {
    /**
     * Get yesterday's date range (00:00:00 to next day 23:59:59)
     * @returns {Object} Object with start and end dates
     */
    getYesterdayDateRange() {
        const yesterday = new Date();
        yesterday.setDate(yesterday.getDate() - 1);
        
        const startDate = new Date(yesterday);
        startDate.setHours(0, 0, 0, 0);
        
        const endDate = new Date(yesterday);
        // const endDate = new Date();
        endDate.setHours(23, 59, 59, 999);
        
        return {
            startDate,
            endDate,
            formattedDate: yesterday.toISOString().split('T')[0]
        };
    }

    /**
     * Fetch merchant details by MID
     * @param {string} mid - Merchant ID
     * @returns {Promise<Object>} Merchant details
     */
    async getMerchantDetails(mid) {
        try {
            const merchant = await merchantModel.findOne({ mid }).lean();
            
            if (!merchant) {
                throw new Error(`Merchant not found for MID: ${mid}`);
            }
            
            return merchant;
        } catch (error) {
            console.error('Error fetching merchant details:', error);
            throw error;
        }
    }

    /**
     * Parse merchant data to extract Terminal ID and X-Correlation-ID
     * @param {string} headersString - Headers string from merchant
     * @param {Object} balanceApiBody - Balance API body from merchant
     * @returns {Object} Parsed headers with TID and correlation ID
     */
    parseBalanceApiHeaders(headersString, balanceApiBody) {
        try {
            let terminalId = '';
            let correlationId = '';

            // Get TID from balance_api_body
            if (balanceApiBody && typeof balanceApiBody === 'object') {
                terminalId = balanceApiBody.TID || balanceApiBody.tid || balanceApiBody.terminal_id || balanceApiBody['Terminal-ID'] || '';
            }

            // Get X-Correlation-ID from headers string
            if (headersString) {
                let headers = {};
                try {
                    headers = JSON.parse(headersString);
                } catch (e) {
                    // If not JSON, try to parse as key-value pairs
                    const lines = headersString.split('\n');
                    lines.forEach(line => {
                        const [key, value] = line.split(':').map(s => s.trim());
                        if (key && value) {
                            headers[key] = value;
                        }
                    });
                }
                correlationId = headers['X-Correlation-ID'] || headers['x-correlation-id'] || headers['CorrelationId'] || '';
            }

            return {
                terminalId,
                correlationId
            };
        } catch (error) {
            console.error('Error parsing merchant headers/body:', error);
            return { terminalId: '', correlationId: '' };
        }
    }

    /**
     * Fetch all transactions for a merchant
     * @param {string} mid - Merchant ID
     * @param {Date} startDate - Start date
     * @param {Date} endDate - End date
     * @returns {Promise<Array>} Array of orders
     */
    async getTransactions(mid, startDate, endDate) {
        try {
            // First, get unique trans_id from refund table based on mid and date range
            const refundTransIds = await refundModel.distinct('trans_id', { 
                mid,
                requestID: { $exists: true, $ne: null, $ne: "" }, //NOSONAR
                createdAt: {
                    $gte: startDate,
                    $lte: endDate
                }
            });
            
            // Build query conditions with OR logic
            const queryConditions = {
                $or: [
                    {
                        'merchant.mid': mid,
                        createdAt: {
                            $gte: startDate,
                            $lte: endDate
                        }
                    }
                ]
            };
            
            // Add trans_id condition if we have refund records
            if (refundTransIds && refundTransIds.length > 0) {
                queryConditions.$or.push({
                    trans_id: { $in: refundTransIds }
                });
            }
            
            const transactions = await orderModel.find(queryConditions)
                .sort({ createdAt: -1 })
                .lean();

            return transactions;
        } catch (error) {
            console.error('Error fetching transactions:', error);
            throw error;
        }
    }

    /**
     * Get card_id from mrt_card_token_details via xlsCardDetails
     * @param {string} transId - Transaction ID
     * @param {string} orderId - Order ID
     * @returns {Promise<string|null>} card_id
     */
    async getCardIdFromMRT(transId, orderId) {
        try {
            // First get payflow_id from xlsCardDetails
            const xlsCardDetail = await xlsCardDetailsModel.findOne({ 
                trans_id: transId,
                orderId: orderId
            }).lean();

            if (!xlsCardDetail?.payflow_id) {
                return null;
            }

            // Then get card_id from mrt_card_token_details using payflow_id
            const mrtRecord = await mrtCardTokenModel.findOne({ 
                payflow_id: xlsCardDetail.payflow_id
            }).lean();

            if (mrtRecord) {
                return mrtRecord.card_id;
            }
            
            return null;
        } catch (error) {
            console.error(`Error fetching card_id for trans_id ${transId}:`, error);
            return null;
        }
    }

    /**
     * Decrypt card details using AES-256-CBC
     * @param {string} encryptedCardDetails - Encrypted card details in hex format (IV + encrypted data)
     * @param {string} salt - Salt from merchant in hex format
     * @returns {string} Decrypted card details
     */
    decryptCardDetails(encryptedCardDetails, aes_salt) {
        try {
            if (!encryptedCardDetails || !aes_salt) {
                return '';
            }

            const key = Buffer.from(config.merchant_aes_key, 'hex');
		    const salt = Buffer.from(aes_salt, 'hex'); // Use merchant's salt as IV

		    const decipher = crypto.createCipheriv('aes-256-gcm', key, salt);
		    let decryptedCardDetails = decipher.update(encryptedCardDetails, 'hex', 'utf8');
		    decryptedCardDetails += decipher.final('utf8');
            
            return decryptedCardDetails;
        } catch (error) {
            console.error('❌ Error decrypting card details:', error.message);
            return '';
        }
    }

    /**
     * Get card details from mst_card_token_details based on card_id
     * @param {string} cardId - Card ID
     * @param {string} salt - Salt from merchant
     * @returns {Promise<string>} Decrypted card details or mask card details
     */
    async getCardDetails(cardId, salt, enableCardMasking) {
        try {
            if (!cardId) {
                return '';
            }

            const mstRecord = await mstCardTokenModel.findById(cardId).lean();

            if (mstRecord) {
                // Try to decrypt enc_card_details if available

                if (mstRecord.enc_card_details && salt && !enableCardMasking) {
                    const decryptedCard = this.decryptCardDetails(mstRecord.enc_card_details, salt);
                    if (decryptedCard) {
                        return decryptedCard;
                    }
                }
                
                // Fallback to mask_card_details
                return mstRecord.mask_card_details || '';
            }
            return '';
        } catch (error) {
            console.error(`Error fetching card details for card_id ${cardId}:`, error);
            return '';
        }
    }

    /**
     * Get xlsPoints data based on orderId
     * @param {string} orderId - Order ID (ObjectId)
     * @returns {Promise<Object|null>} XLS Points data
     */
    async getXLSPoints(orderId, startDate, endDate) {
        try {
            const mongoose = require('mongoose');
            
            // Convert to ObjectId if it's a string
            let objectId;
            if (typeof orderId === 'string') {
                objectId = mongoose.Types.ObjectId(orderId);
            } else {
                objectId = orderId;
            }
            
            const xlsPoints = await xlsPointsModel.findOne({ 
                orderId: objectId,
                IsRedeem: true,
                refId: { $exists: true, $ne: null, $ne: "" },
                requestID: { $exists: true, $ne: null, $ne: "" },
            }).lean();

            return xlsPoints;
        } catch (error) {
            console.error(`Error fetching xlsPoints for orderId ${orderId}:`, error);
            return null;
        }
    }

    /**
     * Format date to dd-mm-yyyy hh:mm:ss
     * @param {Date} date - Date object
     * @returns {string} Formatted date string
     */
    formatDate(date) {
        if (!date) return '';
        
        const d = new Date(date);
        const day = String(d.getDate()).padStart(2, '0');
        const month = String(d.getMonth() + 1).padStart(2, '0');
        const year = d.getFullYear();
        const hours = String(d.getHours()).padStart(2, '0');
        const minutes = String(d.getMinutes()).padStart(2, '0');
        const seconds = String(d.getSeconds()).padStart(2, '0');
        
        return `${day}-${month}-${year} ${hours}:${minutes}:${seconds}`;
    }

    /**
     * Determine transaction type based on xlsPoints
     * @param {Object} xlsPoints - XLS Points data
     * @returns {string} Transaction type
     */
    getTransactionType(xlsPoints) {
        if (!xlsPoints) {
            return '';
        }

        if (xlsPoints.IsRedeem && xlsPoints.IsCancel) {
            return 'Void';
        } else if (xlsPoints.IsRedeem) {
            return 'Redeem';
        }
        
        return '';
    }

    /**
     * Get refund details based on transaction ID
     * @param {string} transId - Transaction ID
     * @returns {Promise<Array>} Array of refund records
     */
    async getRefundDetails(transId, startDate, endDate) {
        try {
            const refundRecords = await refundModel.find({
                trans_id: transId,
                requestID: { $exists: true, $ne: null, $ne: "" }, //NOSONAR
                createdAt: { $gte: startDate, $lte: endDate }
            }).lean();
            
            return refundRecords || [];
        } catch (error) {
            console.error(`Error fetching refund details for trans_id ${transId}:`, error);
            return [];
        }
    }

    /**
     * Calculate redeem amount
     * @param {Object} xlsPoints - XLS Points data
     * @returns {number} Redeem amount
     */
    calculateRedeemAmount(xlsPoints) {
        if (!xlsPoints) {
            return 0;
        }

        const points = xlsPoints.numberofpointsredeemed || 0;
        const multiplier = xlsPoints.ratio || 0;
        
        return xlsPoints.pointValue || points * multiplier;
    }

    /**
     * Process transactions and build report data
     * @param {Array} transactions - Array of orders
     * @param {Object} merchantDetails - Merchant details
     * @param {Object} parsedHeaders - Parsed headers (TID, CorrelationId)
     * @param {boolean} enableMasking - Whether to mask card details
     * @returns {Promise<Array>} Report data
     */
    async processTransactions(transactions, merchantDetails, parsedHeaders, enableMasking = false, startDate, endDate) { //NOSONAR
        const reportData = [];
        let processedCount = 0;
        let orderIds = [];

        for (const order of transactions) {
            try {
                // Get card_id from mrt_card_token_details via xlsCardDetails
                const cardId = await this.getCardIdFromMRT(order.trans_id, order._id);
                
                // Get card details (masked or unmasked based on parameter)
                
                let cardDetails = cardId ? await this.getCardDetails(cardId, merchantDetails.aes_salt, enableMasking) : '';

                let moduleName = await this.getModuleNameFromOrder(order.api_key);
                
                // Get xlsPoints data
                const xlsPoints = await this.getXLSPoints(order._id, startDate, endDate);

                if (!xlsPoints) {
                    continue;
                }

                let partnerLandingAmountResult;
                if (xlsPoints.conversionType === "POINT_TO_POINT") {
                    partnerLandingAmountResult = await this.calculatePartnerLandingAmount(xlsPoints);
                }

                // Check if transaction has both IsRedeem and IsCancel
                const hasVoidAndRedeem = xlsPoints.IsRedeem && xlsPoints.IsCancel;

                // Build base report row
                const buildReportRow = (txnType) => ({
                    'LinkID_XLSTxnID': xlsPoints.refId || '',
                    'Card_Number': cardDetails.split('|')[1] || '',
                    'Txn_Date': this.formatDate(order.createdAt),
                    'Points_Redeemed': xlsPoints.numberofpointsredeemed || 0,
                    'Redeem_Amount': xlsPoints.conversionType === "POINT_TO_POINT" ? (Math.round(xlsPoints.used * xlsPoints.destination?.point_aed_ratio * 100) / 100 || 0) : xlsPoints.pointValue || 0,
                    'Txn_Type': txnType,
                    'Module': moduleName || order.additional_info?.module?.name || '-',
                    'Terminal ID': parsedHeaders.terminalId,
                    // 'X-Correlation-ID': parsedHeaders.correlationId
                    'X-Request-ID': xlsPoints.requestID || '',
                    // 'Points_AED_Ratio': xlsPoints.destination?.point_aed_ratio || '-',
                    'Partner_Points_Transferred': xlsPoints.conversionType === "POINT_TO_POINT" ? (partnerLandingAmountResult?.partnerPoints || '-') : '-',
                    'Partner_Points_Transferred_AED_Value': xlsPoints.conversionType === "POINT_TO_POINT" ? (partnerLandingAmountResult?.partnerLandingAmount || '-') : '-'
                });

                // If transaction has both IsRedeem and IsCancel, add two records
                if (hasVoidAndRedeem) {
                    // Fetch refund details based on trans_id
                    const refundRecords = await this.getRefundDetails(order.trans_id, startDate, endDate);
                    
                    if (refundRecords && refundRecords.length > 0) {
                        // Only push 'Redeem' if order.createdAt is within startDate and endDate
                        const orderCreatedDate = new Date(order.createdAt);
                        if (orderCreatedDate.getTime() >= startDate.getTime() && orderCreatedDate.getTime() <= endDate.getTime()) {
                            reportData.push(buildReportRow('Redeem'));
                        }
                        // If refund records exist, add a row for each with their requestID
                        for (const refund of refundRecords) {
                            const refundRow = buildReportRow('Void');
                            refundRow['X-Request-ID'] = refund.requestID;
                            refundRow['Txn_Date'] = this.formatDate(refund.createdAt);
                            reportData.push(refundRow);
                        }
                    } else {
                        // No refund records, add two default records
                        const orderCreatedDate = new Date(order.createdAt);
                        if (orderCreatedDate.getTime() >= startDate.getTime() && orderCreatedDate.getTime() <= endDate.getTime()) {
                            reportData.push(buildReportRow('Redeem'));
                        }
                    }
                } else {
                    // Normal transaction with single record
                    reportData.push(buildReportRow(this.getTransactionType(xlsPoints)));
                }

                orderIds.push(order._id);
                processedCount++;

            } catch (error) {
                console.error(`Error processing transaction ${order.trans_id}:`, error);
                continue;
            }
        }
        return { reportData, orderIds };
    }

    /**
     * Generate CSV file from report data
     * @param {Array} reportData - Report data array
     * @param {string} reportDate - Report date in YYYY-MM-DD format
     * @param {string} mid - Merchant ID
     * @param {string} liabilityId - ENBD Liability ID
     * @param {string} password - Optional password for protection
     * @returns {Promise<Object>} Object with filePath and fileName
     */
    async generateCSVReport(reportData, reportDate, mid, liabilityId, password = null) {
        try {
            // Generate file path with format: RewardsHub_Daily_redemption_Report_ddmmyyyy_XXX_PayFlow
            const [year, month, day] = reportDate.split('-');
            const formattedDate = `${day}${month}${year}`;
            const fileName = `RewardsHub_Daily_redemption_Report_${formattedDate}_${liabilityId || 'XXX'}_PayFlow.csv`;
            
            // Use separate folders for masked and unmasked reports
            const folderName = password ? 'reports_unmasked' : 'reports_masked';
            const reportsDir = path.join(__dirname, '..', folderName);
            
            // Ensure reports directory exists
            if (!fs.existsSync(reportsDir)) {
                fs.mkdirSync(reportsDir, { recursive: true });
            }

            const filePath = path.join(reportsDir, fileName);

            // Create CSV content
            const headers = [
                'LinkID_XLSTxnID',
                'Card_Number',
                'Txn_Date',
                'Points_Redeemed',
                'Redeem_Amount',
                'Txn_Type',
                'Module',
                'Terminal ID',
                // 'X-Correlation-ID',
                'X-Request-ID',
                // 'Points_AED_Ratio',
                'Partner_Points_Transferred',
                'Partner_Points_Transferred_AED_Value'
            ];

            // Build CSV rows
            const csvRows = [headers.join(',')];
            
            // Add report data if present
            if (reportData && reportData.length > 0) {
                reportData.forEach(row => {
                    const values = [
                        (row['LinkID_XLSTxnID'] || '').toString(),
                        (row['Card_Number'] || '').toString(),
                        (row['Txn_Date'] || '').toString(),
                        row['Points_Redeemed'] || 0,
                        row['Redeem_Amount'] || 0,
                        (row['Txn_Type'] || '').toString(),
                        (row['Module'] || '').toString(),
                        (row['Terminal ID'] || '').toString(),
                        (row['X-Request-ID'] || '').toString(),
                        // (row['Points_AED_Ratio'] || '-').toString(),
                        (row['Partner_Points_Transferred'] || '-').toString(),
                        (row['Partner_Points_Transferred_AED_Value'] || '-').toString()
                    ];
                    csvRows.push(values.join(','));
                });
            }

            // Write CSV to file
            fs.writeFileSync(filePath, csvRows.join('\n'), 'utf8');
            
            // If password is provided, create password-protected zip
            if (password) {
                const ArchiverZipEncrypted = require('archiver-zip-encrypted');
                const archiver = require('archiver');
                
                archiver.registerFormat('zip-encrypted', ArchiverZipEncrypted);
                
                const archive = archiver('zip-encrypted', {
                    zlib: { level: 9 },
                    encryptionMethod: 'aes256',
                    password: password
                });
                
                const zipFileName = fileName.replace('.csv', '.zip');
                const zipFilePath = path.join(reportsDir, zipFileName);
                const output = fs.createWriteStream(zipFilePath);
                
                return new Promise((resolve, reject) => {
                    output.on('close', () => {
                        // Delete original CSV file
                        fs.unlinkSync(filePath);
                        resolve({
                            success: true,
                            filePath: zipFilePath,
                            fileName: zipFileName,
                            message: 'Password-protected CSV report generated successfully'
                        });
                    });
                    
                    archive.on('error', (err) => {
                        reject(err);
                    });
                    
                    archive.pipe(output);
                    archive.file(filePath, { name: fileName });
                    archive.finalize();
                });
            }

            return { filePath, fileName };
        } catch (error) {
            console.error('Error generating CSV report:', error);
            throw error;
        }
    }

    /**
     * Generate Excel file from report data
     * @param {Array} reportData - Report data array
     * @param {string} reportDate - Report date in YYYY-MM-DD format
     * @param {string} mid - Merchant ID
     * @param {string} liabilityId - ENBD Liability ID
     * @param {string} password - Optional password for protection
     * @returns {Promise<Object>} Object with filePath and fileName
     */
    async generateExcelReport(reportData, reportDate, mid, liabilityId, password = null) {
        try {
            const workbook = XLSX.utils.book_new();

            // Define headers for the report
            const headers = [
                'LinkID_XLSTxnID',
                'Card_Number',
                'Txn_Date',
                'Points_Redeemed',
                'Redeem_Amount',
                'Txn_Type',
                'Module',
                'Terminal ID',
                'X-Request-ID',
                // 'Points_AED_Ratio',
                'Partner_Points_Transferred',
                'Partner_Points_Transferred_AED_Value'
            ];

            // Create data with headers - if no data, create empty object with header keys
            let dataForWorksheet = reportData && reportData.length > 0 
                ? reportData
                : []; // Empty array will just create headers

            // Create worksheet from data
            const worksheet = XLSX.utils.json_to_sheet(dataForWorksheet, { header: headers });

            // Set column widths
            worksheet['!cols'] = [
                { wch: 25 }, // LinkID_XLSTxnID (RefId)
                { wch: 20 }, // Card_Number
                { wch: 20 }, // Txn_Date (X-Timestamp)
                { wch: 18 }, // Points_Redeemed
                { wch: 15 }, // Redeem_Amount
                { wch: 15 }, // Txn_Type
                { wch: 20 }, // Module (MID)
                { wch: 20 }, // Terminal ID (TID)
                { wch: 25 }, // X-Request-ID
                // { wch: 18 }, // Points_AED_Ratio
                { wch: 22 }, // Partner_Points_Transferred
                { wch: 22 }  // Partner_Points_Transferred_AED_Value
            ];

            XLSX.utils.book_append_sheet(workbook, worksheet, 'ENBD Report');

            // Generate file path with format: RewardsHub_Daily_redemption_Report_ddmmyyyy_XXX_PayFlow
            // Convert reportDate from YYYY-MM-DD to ddmmyyyy
            const [year, month, day] = reportDate.split('-');
            const formattedDate = `${day}${month}${year}`;
            const fileName = `RewardsHub_Daily_redemption_Report_${formattedDate}_${liabilityId || 'XXX'}_PayFlow.xlsx`;
            
            // Use separate folders for masked and unmasked reports
            const folderName = password ? 'reports_unmasked' : 'reports_masked';
            const reportsDir = path.join(__dirname, '..', folderName);
            
            // Ensure reports directory exists
            if (!fs.existsSync(reportsDir)) {
                fs.mkdirSync(reportsDir, { recursive: true });
            }

            const filePath = path.join(reportsDir, fileName);

            // If password is provided, create password-protected zip
            if (password) {
                const ArchiverZipEncrypted = require('archiver-zip-encrypted');
                const archiver = require('archiver');
                
                archiver.registerFormat('zip-encrypted', ArchiverZipEncrypted);
                
                const archive = archiver('zip-encrypted', {
                    zlib: { level: 9 },
                    encryptionMethod: 'aes256',
                    password: password
                });
                
                // Write temporary xlsx file first
                XLSX.writeFile(workbook, filePath);
                
                const zipFileName = fileName.replace('.xlsx', '.zip');
                const zipFilePath = path.join(reportsDir, zipFileName);
                const output = fs.createWriteStream(zipFilePath);
                
                return new Promise((resolve, reject) => {
                    output.on('close', () => {
                        // Delete original xlsx file
                        fs.unlinkSync(filePath);
                        resolve({
                            success: true,
                            filePath: zipFilePath,
                            fileName: zipFileName,
                            message: 'Password-protected Excel report generated successfully'
                        });
                    });
                    
                    archive.on('error', (err) => {
                        reject(err);
                    });
                    
                    archive.pipe(output);
                    archive.file(filePath, { name: fileName });
                    archive.finalize();
                });
            }

            // Write file without password
            XLSX.writeFile(workbook, filePath);

            return { filePath, fileName };
        } catch (error) {
            console.error('Error generating Excel report:', error);
            throw error;
        }
    }

    /**
     * Generate report file based on configured format (CSV or XLSX)
     * @param {Array} reportData - Report data array
     * @param {string} reportDate - Report date in YYYY-MM-DD format
     * @param {string} mid - Merchant ID
     * @param {string} liabilityId - ENBD Liability ID
     * @param {string} password - Optional password for protection
     * @returns {Promise<Object>} Object with filePath and fileName
     */
    async generateReportFile(reportData, reportDate, mid, liabilityId, password = null) {
        const format = config.enbdReportFormat || 'csv';
                
        if (format === 'csv') {
            return await this.generateCSVReport(reportData, reportDate, mid, liabilityId, password);
        } else {
            return await this.generateExcelReport(reportData, reportDate, mid, liabilityId, password);
        }
    }

    /**
     * Main method to generate ENBD report
     * @param {string} mid - Merchant ID
     * @param {string} liabilityId - ENBD Liability ID
     * @param {boolean} enableMasking - Whether to mask card details (true for SFTP, false for email)
     * @param {string} password - Optional password for file protection
     * @param {ObjectId} jobId - Optional job ID for journey logging
     * @returns {Promise<Object>} Execution result
     */
    async generateReport(mid, liabilityId, enableMasking = false, password = null, jobId = null) {
        try {
            
            // Get yesterday's date range
            const { startDate, endDate, formattedDate } = this.getYesterdayDateRange();

               // Calculate tomorrow's date for the filename
        const tomorrow = new Date(formattedDate);
        tomorrow.setDate(tomorrow.getDate() + 1);
        const yyyy = tomorrow.getFullYear();
        const mm = String(tomorrow.getMonth() + 1).padStart(2, '0');
        const dd = String(tomorrow.getDate()).padStart(2, '0');
        const tomorrowFormattedDate = `${yyyy}-${mm}-${dd}`;


            // Fetch merchant details
            const merchantDetails = await this.getMerchantDetails(mid);

            // Parse balance_api_headers and balance_api_body
            const parsedHeaders = this.parseBalanceApiHeaders(merchantDetails.balance_api_headers, merchantDetails.balance_api_body);
            
            // Step 1: Get unique refund transaction IDs from refund table
            const refundTransIds = await refundModel.distinct('trans_id', { 
                mid,
                requestID: { $exists: true, $ne: null, $ne: "" }, //NOSONAR
                createdAt: {
                    $gte: startDate,
                    $lte: endDate
                }
            });
            const refundCount = refundTransIds.length;
            
            // Log refund table count
            if (jobId) {
                await SchedulerJourneyLog.create({
                    job_id: jobId,
                    step: 'enbd_refund_table_query',
                    step_status: 'success',
                    log_message: `Found ${refundCount} unique trans_id records in refund table`,
                    metadata: {
                        refund_trans_id_count: refundCount,
                        date_range: {
                            start: startDate,
                            end: endDate
                        }
                    },
                    started_at: new Date(),
                    completed_at: new Date()
                });
            }
            
            // Step 2: Fetch transactions
            const transactions = await this.getTransactions(mid, startDate, endDate);
            const orderCount = transactions.length;
            
            // Log order table count
            if (jobId) {
                await SchedulerJourneyLog.create({
                    job_id: jobId,
                    step: 'enbd_order_table_query',
                    step_status: 'success',
                    log_message: `Found ${orderCount} orders from date range and refund trans_ids`,
                    metadata: {
                        order_count: orderCount,
                        refund_trans_ids_used: refundCount,
                        date_range: {
                            start: startDate,
                            end: endDate
                        }
                    },
                    started_at: new Date(),
                    completed_at: new Date()
                });
            }

            let reportData = [];
            let orderIds = [];

            
                // Step 3: Process transactions and build report data
                const result = await this.processTransactions(transactions, merchantDetails, parsedHeaders, enableMasking, startDate, endDate);
                reportData = result.reportData;
                orderIds = result.orderIds;
                
                // Count XLS points records processed
                const xlsPointsCount = reportData.length;
                
                // Log XLS points table count
                if (jobId) {
                    await SchedulerJourneyLog.create({
                        job_id: jobId,
                        step: 'enbd_xls_points_processing',
                        step_status: 'success',
                        log_message: `Processed ${xlsPointsCount} records with valid XLS points (IsRedeem=true)`,
                        metadata: {
                            xls_points_count: xlsPointsCount,
                            refund_count: refundCount,
                            order_count: orderCount,
                            processed_order_ids: orderIds.length,
                            date_range: {
                                start: startDate,
                                end: endDate
                            }
                        },
                        started_at: new Date(),
                        completed_at: new Date()
                    });
                }
            

            // Generate report (CSV or XLSX based on config)
            const { filePath, fileName } = await this.generateReportFile(reportData, tomorrowFormattedDate, mid, liabilityId, password);

            await orderModel.updateMany(
                { _id: { $in: orderIds } },
                { $set: { "file_paths.reconFile": filePath, "file_name.reconFile": fileName } }
            ).exec();

            // Log final report generation summary
            if (jobId) {
                await SchedulerJourneyLog.create({
                    job_id: jobId,
                    step: 'enbd_report_summary',
                    step_status: 'success',
                    log_message: `ENBD report generated successfully with ${reportData.length} transactions`,
                    file_path: filePath,
                    file_name: fileName,
                    metadata: {
                        refund_trans_id_count: refundCount,
                        order_count: orderCount,
                        xls_points_count: xlsPointsCount,
                        final_report_count: reportData.length,
                        report_date: tomorrowFormattedDate,
                        file_path: filePath
                    },
                    started_at: new Date(),
                    completed_at: new Date()
                });
            }


            return {
                success: true,
                message: 'Report generated successfully',
                reportDate: tomorrowFormattedDate,
                transactionCount: reportData.length,
                filePath: filePath,
                orderIds: orderIds,
                refundCount: refundCount,
                orderCount: orderCount,
                xlsPointsCount: xlsPointsCount
            };
        } catch (error) {

            return {
                success: false,
                error: error.message,
                stack: error.stack
            };
        }
    }

    async updateSFTPStatusForOrders(orderIds) {
        try {
            await orderModel.updateMany(
                { _id: { $in: orderIds } },
                { $set: { "fileStatus.sftp": true } }
            ).exec();
        } catch (error) {
            console.error('Error updating SFTP status for orders:', error);
        }
    }

    async getModuleNameFromOrder(apiKey) {
        try {
            const terminal = await terminalModel.findOne({ api_key: apiKey }).lean();
            return terminal?.name || '';
        } catch (error) {
            console.error('Error fetching module name from order:', error);
            return '';
        }
    }

    async calculatePartnerLandingAmount(xlsPoints) {
        if (!xlsPoints) {
            return 0;
        }
        const points = xlsPoints.used || 0;
        const partnerConversionRatio = xlsPoints.destination?.conversion_ratio || 0;
        const partnerPoints = Math.round(points * partnerConversionRatio * 100) / 100;
        const ratio = xlsPoints.destination?.partner_landing_cost_ratio || 0;
        const partnerLandingAmount = Math.round(partnerPoints * ratio * 100) / 100;
        return {
            partnerPoints: partnerPoints,
            partnerLandingAmount: partnerLandingAmount
        }
    }
}

module.exports = ENBDReportService;
