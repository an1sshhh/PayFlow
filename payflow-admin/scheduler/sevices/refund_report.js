const XLSX = require('xlsx');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const config = require('../config');

const merchantModel = require('../models/merchant');
const orderModel = require('../models/order_model');
const xlsPointsModel = require('../models/xlsPoints');
const mstCardTokenModel = require('../models/mst_card_token_details');
const xlsCardDetailsModel = require('../models/xlsCardDetails');
const terminalModel = require('../models/terminal');
const SchedulerJourneyLog = require('../models/scheduler_journey_log');
const refundModel = require('../models/refund');

/**
 * Service for generating Refund transaction reports
 */
class RefundReportService {
    /**
     * Get yesterday's date range (00:00:00 to 23:59:59)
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
     * Fetch refunded and partial refunded transactions for a merchant
     * @param {string} mid - Merchant ID
     * @param {Date} startDate - Start date
     * @param {Date} endDate - End date
     * @returns {Promise<Array>} Array of refunded orders
     */
    async getRefundedTransactions(mid, startDate, endDate) {
        try {

            const refundTransactions = await refundModel.find({ 
                            mid,
                            cancel_points: { $exists: true, $ne: null, $ne: "", $gt: 0 }, //NOSONAR
                            status: 'PARTIAL_REFUNDED',
                            createdAt: {
                                $gte: startDate,
                                $lte: endDate
                            }
                        });
            return refundTransactions || [];
        } catch (error) {
            console.error('Error fetching refunded transactions:', error);
            throw error;
        }
    }

    /**
     * Decrypt card details using AES-256-GCM (matches ENBD report logic)
     * @param {string} encryptedCardDetails - Encrypted card details in hex format
     * @param {string} aes_salt - Salt from merchant in hex format
     * @returns {string} Decrypted card details
     */
    decryptCardDetails(encryptedCardDetails, aes_salt) {
        try {
            if (!encryptedCardDetails || !aes_salt) {
                return '';
            }

            const key = Buffer.from(config.merchant_aes_key, 'hex');
            const salt = Buffer.from(aes_salt, 'hex');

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
     * Get card details from mst_card_token_details based on card_id (with decryption support)
     * @param {string} cardId - Card ID
     * @param {string} salt - Salt from merchant
     * @param {boolean} enableCardMasking - Whether to use masked card number
     * @returns {Promise<string>} Decrypted card details or masked card details
     */
    async getCardDetails(cardId, salt, enableCardMasking = false) {
        try {
            if (!cardId) {
                return '';
            }

            const mstRecord = await mstCardTokenModel.findById(cardId).lean();

            if (mstRecord) {
                // Try to decrypt enc_card_details if available and masking is disabled
                if (mstRecord.enc_card_details && salt && !enableCardMasking) {
                    const decryptedCard = this.decryptCardDetails(mstRecord.enc_card_details, salt);
                    if (decryptedCard) {
                        return decryptedCard;
                    }
                }
                
                // Fallback to mask_card_details for masked version or if decryption fails
                if (enableCardMasking && mstRecord.mask_card_details) {
                    return mstRecord.mask_card_details;
                }

                // Return plain card_number as last resort
                return mstRecord.card_number.split|| '';
            }
            return '';
        } catch (error) {
            console.error(`Error fetching card details for card_id ${cardId}:`, error);
            return '';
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
            const mrtModel = require('../models/mrt_card_token_details');
            const mrtRecord = await mrtModel.findOne({ 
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
                IsCancel: true,
                cancel_points: { $exists: true, $ne: null, $ne: "", $gt: 0 },


            }).lean();
            return xlsPoints || null;
        } catch (error) {
            console.error(`Error fetching XLS Points for orderId ${orderId}:`, error);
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
     * Calculate cancel points from xlsPoints
     * @param {Object} xlsPoints - XLS Points data
     * @returns {number} Cancel points value
     */
    calculateCancelPoints(xlsPoints) {
        if (!xlsPoints) {
            return 0;
        }

        if (xlsPoints.IsCancel) {
            return xlsPoints.cancel_points || 0;
        }

        return 0;
    }

    /**
     * Get transaction type based on refund status
     * @param {Object} order - Order data
     * @returns {string} Transaction type
     */
    getTransactionType(transaction) {
        const amount = Number(transaction.amount) || 0;
        const cancelPoints = Number(transaction.cancel_points) || 0;
        if (amount > 0 && cancelPoints > 0) {
            return 'Cash + Points';
        } else if (amount === 0 && cancelPoints > 0) {
            return 'Points';
        } else if (amount > 0 && cancelPoints === 0) {
            return 'Cash';
        }
        return 'Refund';
    }

    /**
     * Get module name from terminal api_key
     * @param {string} apiKey - API Key from order
     * @returns {Promise<string>} Module name or empty string
     */
    async getModuleNameFromOrder(apiKey) {
        try {
            if (!apiKey) {
                return '';
            }
            const terminal = await terminalModel.findOne({ api_key: apiKey }).lean();
            return terminal?.name || '';
        } catch (error) {
            console.error('Error fetching module name from order:', error);
            return '';
        }
    }

    /**
     * Process refunded transactions and build report data
     * @param {Array} transactions - Array of orders
     * @param {Object} merchantDetails - Merchant details
     * @param {Object} parsedHeaders - Parsed headers (TID, CorrelationId)
     * @returns {Promise<Array>} Report data with orderIds
     */
    async processRefundedTransactions(transactions, merchantDetails, parsedHeaders, startDate, endDate) {
        const reportData = [];
        let processedCount = 0;
        let orderIds = [];

        for (const transaction of transactions) {
            try {
                let order = await orderModel.findOne({ trans_id: transaction.trans_id }).lean();
                const transId = order.transId || order.trans_id || 'N/A';
                const orderId = order._id.toString();
                orderIds.push(orderId);

                // Get XLS Points data
                const xlsPoints = await this.getXLSPoints(orderId, startDate, endDate);

                // Skip if no xlsPoints data (similar to ENBD logic)
                if (!xlsPoints) {
                    continue;
                }

                // Get card details (decrypted, not masked for refund reports)
                let cardNumber = 'N/A';
                try {
                    const cardId = await this.getCardIdFromMRT(transId, orderId);
                    if (cardId) {
                        cardNumber = await this.getCardDetails(cardId, merchantDetails.aes_salt, false);
                    }
                } catch (cardError) {
                    console.warn(`Warning: Could not fetch card details for order ${orderId}:`, cardError.message);
                }

                // Get module name from terminal
                let moduleName = '';
                try {
                    moduleName = await this.getModuleNameFromOrder(order.api_key);
                } catch (moduleError) {
                    console.warn(`Warning: Could not fetch module name for order ${orderId}:`, moduleError.message);
                }

                // Build report row with ENBD-style columns
                const reportRow = {
                    'card_number': cardNumber?.split(' | ')[1] || '',
                    'txn_date': this.formatDate(transaction.createdAt),
                    'txn_points': xlsPoints.numberofpointsredeemed || 0,
                    'txn_amount': transaction.total_amount || 0,
                    'txn_refund_points': transaction.cancel_points || 0,
                    'txn_type': this.getTransactionType(transaction),
                    'module': moduleName || order.additional_info?.module?.name || '-',
                    'txn_remaining_points': transaction.remaining_cancel_points || 0,
                    "payflow_txn_id": transId,
                    "merchant_id": order.merchant_order_token || '',
                    "NI_refund_id": transaction.acq_refund_id?.toString() || '',
                    "payflow_refund_id": transaction._id.toString() || '',
                    "txn_refund_amount": transaction.amount || 0,
                    "txn_remaining_amount": transaction.remaining_amnt || 0
                };

                reportData.push(reportRow);
                processedCount++;

            } catch (error) {
                console.warn(`Warning: Error processing transaction ${order._id}:`, error.message);
            }
        }

        return { reportData, orderIds };
    }

    /**
     * Generate CSV file from report data
     * @param {Array} reportData - Report data array
     * @param {string} reportDate - Report date in YYYY-MM-DD format
     * @param {string} mid - Merchant ID
     * @param {string} password - Optional password for protection
     * @returns {Promise<Object>} Object with filePath and fileName
     */
    async generateCSVReport(reportData, reportDate, mid, liabilityId, password = null) {
        try {
            // Create reports folder if it doesn't exist
            const reportsDir = path.join(__dirname, '../refund_reports');
            if (!fs.existsSync(reportsDir)) {
                fs.mkdirSync(reportsDir, { recursive: true });
            }

            // Generate filename
            const [year, month, day] = reportDate.split('-');
            const formattedDate = `${day}${month}${year}`;
            const fileName = `Refund_RewardsHub_Daily_redemption_Report_${formattedDate}_${liabilityId || 'XXX'}_PayFlow.csv`;
            const filePath = path.join(reportsDir, fileName);

            // Create CSV headers (matching ENBD report format)
            const headers = [
                'module',
                'payflow_txn_id',
                'merchant_id',
                'NI_refund_id',
                'payflow_refund_id',
                'card_number',
                'txn_date',
                'txn_amount',
                'txn_points',
                'txn_refund_amount',
                'txn_refund_points',
                'txn_remaining_amount',
                'txn_remaining_points',
                'txn_type'
            ];

            // Build CSV rows
            const csvRows = [headers.join(',')];
            
            // Add report data if present
            if (reportData && reportData.length > 0) {
                reportData.forEach(row => {
                    const values = [
                        (row['module'] || '').toString(),
                        (row['payflow_txn_id'] || '').toString(),
                        (row['merchant_id'] || '').toString(),
                        (row['NI_refund_id'] || '').toString(),
                        (row['payflow_refund_id'] || '').toString(),
                        (row['card_number'] || '').toString(),
                        (row['txn_date'] || '').toString(),
                        (row['txn_amount'] || 0).toString(),
                        (row['txn_points'] || 0).toString(),
                        (row['txn_refund_amount'] || 0).toString(),
                        (row['txn_refund_points'] || 0).toString(),
                        (row['txn_remaining_amount'] || 0).toString(),
                        (row['txn_remaining_points'] || 0).toString(),
                        (row['txn_type'] || '').toString()
                    ];
                    csvRows.push(values.join(','));
                });
            }

            // Write CSV to file
            fs.writeFileSync(filePath, csvRows.join('\n'), 'utf8');
            
            return {
                success: true,
                filePath: filePath,
                fileName: fileName,
                fileSize: fs.statSync(filePath).size
            };

        } catch (error) {
            console.error('❌ Error generating CSV report:', error.message);
            throw error;
        }
    }

    /**
     * Generate Excel file from report data
     * @param {Array} reportData - Report data array
     * @param {string} reportDate - Report date in YYYY-MM-DD format
     * @param {string} mid - Merchant ID
     * @param {string} password - Optional password for protection
     * @returns {Promise<Object>} Object with filePath and fileName
     */
    async generateExcelReport(reportData, reportDate, mid, liabilityId, password = null) {
        try {
            // Create reports folder if it doesn't exist
            const reportsDir = path.join(__dirname, '../refund_reports');
            if (!fs.existsSync(reportsDir)) {
                fs.mkdirSync(reportsDir, { recursive: true });
            }

            // Generate filename
            const [year, month, day] = reportDate.split('-');
            const formattedDate = `${day}${month}${year}`;
            const fileName = `Refund_RewardsHub_Daily_redemption_Report_${formattedDate}_${liabilityId || 'XXX'}_PayFlow.xlsx`;
            const filePath = path.join(reportsDir, fileName);

            // Define headers for the report
            const headers = [
                'module',
                'payflow_txn_id',
                'merchant_id',
                'NI_refund_id',
                'payflow_refund_id',
                'card_number',
                'txn_date',
                'txn_amount',
                'txn_points',
                'txn_refund_amount',
                'txn_refund_points',
                'txn_remaining_amount',
                'txn_remaining_points',
                'txn_type'
            ];

            // Create data with headers - if no data, create empty object with header keys
            let dataForWorksheet = reportData && reportData.length > 0 
                ? reportData
                : []; // Empty array will just create headers

            // Create workbook
            const ws = XLSX.utils.json_to_sheet(dataForWorksheet, { header: headers });
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, 'Refund Transactions');

            // Set column widths for better readability (matching ENBD format)
            const columnWidths = [
                { wch: 25 }, // module
                { wch: 20 }, // payflow_txn_id
                { wch: 20 }, // merchant_id
                { wch: 18 }, // NI_refund_id
                { wch: 15 }, // payflow_refund_id
                { wch: 15 }, // card_number
                { wch: 15 }, // txn_date
                { wch: 20 }, // txn_amount
                { wch: 20 }, // txn_points
                { wch: 20 }, // txn_refund_amount
                { wch: 20 }, // txn_refund_points
                { wch: 20 }, // txn_remaining_amount
                { wch: 20 }, // txn_remaining_points
                { wch: 25 }  // txn_type
            ];
            ws['!cols'] = columnWidths;

            // Write file
            XLSX.writeFile(wb, filePath);

            return {
                success: true,
                filePath: filePath,
                fileName: fileName,
                fileSize: fs.statSync(filePath).size
            };

        } catch (error) {
            console.error('❌ Error generating Excel report:', error.message);
            throw error;
        }
    }

    /**
     * Generate report file based on configured format (CSV or XLSX)
     * @param {Array} reportData - Report data array
     * @param {string} reportDate - Report date in YYYY-MM-DD format
     * @param {string} mid - Merchant ID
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
     * Encrypt file with password protection (creates AES256-encrypted ZIP)
     * @param {string} filePath - Path to the file
     * @param {string} password - Password for encryption
     * @returns {Promise<Object>} Object with encrypted filePath and fileName
     */
    async encryptFileWithPassword(filePath, password) {
        try {
            if (!password) {
                return {
                    success: true,
                    encryptedFilePath: filePath,
                    encryptedFileName: path.basename(filePath),
                    message: 'No password provided, file returned as-is'
                };
            }

            // Use archiver-zip-encrypted for password-protected ZIP (same as ENBD)
            const ArchiverZipEncrypted = require('archiver-zip-encrypted');
            const archiver = require('archiver');
            
            // Register format only if not already registered
            try {
                archiver.registerFormat('zip-encrypted', ArchiverZipEncrypted);
            } catch (regError) {
                if (!regError.message.includes('already registered')) {
                    throw regError;
                }
                // Format already registered, continue
            }
            
            const archive = archiver('zip-encrypted', {
                zlib: { level: 9 },
                encryptionMethod: 'aes256',
                password: password
            });
            
            const reportsDir = path.dirname(filePath);
            const fileName = path.basename(filePath);
            const zipFileName = fileName.replace(/\.(csv|xlsx)$/, '.zip');
            const zipFilePath = path.join(reportsDir, zipFileName);
            const output = fs.createWriteStream(zipFilePath);
            
            return new Promise((resolve, reject) => {
                output.on('close', () => {
                    // Delete original file after zipping
                    try {
                        fs.unlinkSync(filePath);
                    } catch (unlinkError) {
                        console.warn(`Warning: Could not delete original file ${filePath}:`, unlinkError.message);
                    }
                    
                    resolve({
                        success: true,
                        encryptedFilePath: zipFilePath,
                        encryptedFileName: zipFileName,
                        password: password,
                        message: 'Password-protected ZIP report generated successfully'
                    });
                });
                
                archive.on('error', (err) => {
                    reject(err);
                });
                
                archive.pipe(output);
                archive.file(filePath, { name: fileName });
                archive.finalize();
            });

        } catch (error) {
            console.error('❌ Error encrypting file:', error.message);
            throw error;
        }
    }

    /**
     * Main method to generate refund report
     * @param {string} mid - Merchant ID
     * @param {string} password - Optional password for file protection
     * @param {ObjectId} jobId - Optional job ID for journey logging
     * @returns {Promise<Object>} Execution result
     */
    async generateReport(mid, liabilityId, password = null, jobId = null) {
        try {

            // Get date range
            const dateRange = this.getYesterdayDateRange();

            // let today = new Date();
            const tomorrow = new Date(dateRange.formattedDate);
            tomorrow.setDate(tomorrow.getDate() + 1);
            const yyyy = tomorrow.getFullYear();
            const mm = String(tomorrow.getMonth() + 1).padStart(2, '0');
            const dd = String(tomorrow.getDate()).padStart(2, '0');
            const formattedDate = `${yyyy}-${mm}-${dd}`;
            // let formattedDate = today.toISOString().split('T')[0];


            // Get merchant details
            const merchantDetails = await this.getMerchantDetails(mid);

            // Step 1: Get unique refund transaction IDs from refund table
            let refundTransactions = await refundModel.find({
                mid,
                cancel_points: { $exists: true, $ne: null, $ne: "", $gt: 0 }, //NOSONAR
                status: 'PARTIAL_REFUNDED',
                createdAt: {
                    $gte: dateRange.startDate,
                    $lte: dateRange.endDate
                }
             });

            // step 2: Find all the refunded transactions  with cancel points > 0 and status 'REFUNDED
            let refundedTransIds = await refundModel.find({
                mid,
                cancel_points: { $exists: true, $ne: null, $ne: "", $gt: 0 }, //NOSONAR
                status: 'REFUNDED',
                createdAt: {
                    $gte: dateRange.startDate,
                    $lte: dateRange.endDate
                }
            });

            // For each refunded transaction, check if there is a corresponding PARTIAL_REFUNDED record with cancel points > 0 - if yes, include in report, if no, skip (similar to ENBD logic)
            for (const refund of refundedTransIds) {
                let transaction = await refundModel.find({ 
                    trans_id: refund.trans_id,
                    cancel_points: { $exists: true, $ne: null, $ne: "", $gt: 0 }, //NOSONAR
                    status: 'PARTIAL_REFUNDED',
                }).lean();

                if (transaction && transaction.length > 0) {
                    refundTransactions.push(refund);
                }
            };

            const refundCount = refundTransactions.length;
            
            // Log refund table count
            if (jobId) {
                await SchedulerJourneyLog.create({
                    job_id: jobId,
                    step: 'refund_table_query',
                    step_status: 'success',
                    log_message: `Found ${refundCount} trans_id records in refund table`,
                    metadata: {
                        refund_trans_id_count: refundCount,
                        date_range: {
                            start: dateRange.startDate,
                            end: dateRange.endDate
                        }
                    },
                    started_at: new Date(),
                    completed_at: new Date()
                });
            }

            // Log if no refund transactions found, but continue to generate empty report
            if (refundCount === 0 && jobId) {
                await SchedulerJourneyLog.create({
                    job_id: jobId,
                    step: 'refund_report_no_transactions',
                    step_status: 'success',
                    log_message: 'No refunded transactions found, generating empty report',
                    started_at: new Date(),
                    completed_at: new Date()
                });
            }

            let reportData = [];
            let orderIds = [];
            let xlsPointsCount = 0;

            // Only process transactions if there are refund records
            if (refundCount > 0) {
                // Parse headers
                const parsedHeaders = this.parseBalanceApiHeaders(
                    merchantDetails.balance_api_headers || '',
                    merchantDetails.balance_api_body || {}
                );

                // Step 3: Process transactions and get XLS points
                const result = await this.processRefundedTransactions(
                    refundTransactions,
                    merchantDetails,
                    parsedHeaders,
                    dateRange.startDate,
                    dateRange.endDate
                );
                reportData = result.reportData;
                orderIds = result.orderIds;
                
                // Count XLS points records processed
                xlsPointsCount = reportData.length;
                
                // Log XLS points table count
                if (jobId) {
                    await SchedulerJourneyLog.create({
                        job_id: jobId,
                        step: 'xls_points_processing',
                        step_status: 'success',
                        log_message: `Processed ${xlsPointsCount} records with valid XLS points (IsRedeem=true, IsCancel=true)`,
                        metadata: {
                            xls_points_count: xlsPointsCount,
                            refund_count: refundCount,
                            order_count: orderIds.length,
                            processed_order_ids: orderIds.length,
                            date_range: {
                                start: dateRange.startDate,
                                end: dateRange.endDate
                            }
                        },
                        started_at: new Date(),
                        completed_at: new Date()
                    });
                }
            }

            // Generate report (CSV or XLSX based on config)
            const reportResult = await this.generateReportFile(
                reportData,
                formattedDate,
                mid,
                liabilityId,
                password,
            );

            // Encrypt file if password provided
            let encryptResult = reportResult;
            if (password) {
                encryptResult = await this.encryptFileWithPassword(
                    reportResult.filePath,
                    password
                );
            }

            // Log final report generation summary
            if (jobId) {
                await SchedulerJourneyLog.create({
                    job_id: jobId,
                    step: 'refund_report_summary',
                    step_status: 'success',
                    log_message: reportData.length === 0 
                        ? 'Empty refund report generated successfully (no transactions found)'
                        : `Refund report generated successfully with ${reportData.length} transactions`,
                    file_path: encryptResult.encryptedFilePath || encryptResult.filePath,
                    file_name: encryptResult.encryptedFileName || encryptResult.fileName,
                    metadata: {
                        refund_trans_id_count: refundCount,
                        order_count: orderIds.length,
                        xls_points_count: xlsPointsCount,
                        final_report_count: reportData.length,
                        report_date: formattedDate,
                        file_size: encryptResult.fileSize || fs.statSync(encryptResult.encryptedFilePath || encryptResult.filePath).size,
                        is_empty_report: reportData.length === 0
                    },
                    started_at: new Date(),
                    completed_at: new Date()
                });
            }
            
            return {
                success: true,
                filePath: encryptResult.encryptedFilePath || encryptResult.filePath,
                fileName: encryptResult.encryptedFileName || encryptResult.fileName,
                fileSize: encryptResult.fileSize || fs.statSync(encryptResult.encryptedFilePath || encryptResult.filePath).size,
                reportDate: formattedDate,
                transactionCount: reportData.length,
                orderIds: orderIds,
                password: password || null,
                skipped: false,
                refundCount: refundCount,
                orderCount: orderIds.length,
                xlsPointsCount: xlsPointsCount,
                isEmpty: reportData.length === 0
            };

        } catch (error) {
            console.error('❌ Error in refund report generation:', error.message);
            throw error;
        }
    }
}

module.exports = RefundReportService;
