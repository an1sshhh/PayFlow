/**
 * Transaction Notification Service
 *
 * Migrated from scheduler/sevices/txn_notification.js into the Admin server.
 * This service sends email notifications for transaction status changes to configured recipients.
 *
 * Behaviour (unchanged from original):
 * 1. Fetches all merchants with transaction email notifications enabled
 * 2. For each merchant:
 *    a. Queries today's orders matching configured statuses
 *    b. Sends email notifications to configured recipients
 *    c. Tracks sent emails with retry logic
 * 3. Runs every 1 minute
 *
 * Configuration loaded from merchant.txn_email_notifications:
 * - enabled: boolean
 * - recipients: [{ email, statuses: ['CAPTURED', 'FAIL', etc.] }]
 * - max_retries: number (default 3)
 * - last_update_time: number (hours for rolling window)
 */

const mongoose = require('mongoose');
const nodemailer = require('nodemailer');
const merchant = require('../models/merchant');
const order_model = require('../models/order_model');

// Models
let OrderEmailLog;
try {
    const orderEmailLogSchema = new mongoose.Schema({
        orderId:              { type: mongoose.Schema.Types.ObjectId, required: true },
        merchantId:           { type: mongoose.Schema.Types.ObjectId, required: true },
        trans_id:             String,
        merchant_order_token: String,
        status:               String,
        email_sent:           { type: Boolean, default: false },
        email_sent_at:        Date,
        recipient_email:      String,
        retry_count:          { type: Number, default: 0 },
        error:                String,
    }, { timestamps: true });
    
    orderEmailLogSchema.index({ orderId: 1, status: 1 }, { unique: true });
    
    OrderEmailLog = mongoose.model('OrderEmailLog', orderEmailLogSchema, 'order_email_logs');
} catch (e) {
    OrderEmailLog = mongoose.model('OrderEmailLog');
}

let SmtpConfig;
try {
    SmtpConfig = mongoose.model('smtp_config');
} catch (e) {
    const smtpSchema = new mongoose.Schema({}, { strict: false });
    SmtpConfig = mongoose.model('smtp_config', smtpSchema);
}

let EmailTemplate;
try {
    EmailTemplate = mongoose.model('email_template');
} catch (e) {
    const templateSchema = new mongoose.Schema({}, { strict: false });
    EmailTemplate = mongoose.model('email_template', templateSchema);
}

let SiteConfig;
try {
    SiteConfig = mongoose.model('site_config');
} catch (e) {
    const siteSchema = new mongoose.Schema({}, { strict: false });
    SiteConfig = mongoose.model('site_config', siteSchema);
}

let XlsPoints;
try {
    XlsPoints = mongoose.model('xlsPoints');
} catch (e) {
    const xlsSchema = new mongoose.Schema({}, { strict: false });
    XlsPoints = mongoose.model('xlsPoints', xlsSchema);
}

let RefundModel;
try {
    RefundModel = mongoose.model('refund');
} catch (e) {
    const refundSchema = new mongoose.Schema({}, { strict: false });
    RefundModel = mongoose.model('refund', refundSchema);
}

let TerminalModel;
try {
    TerminalModel = mongoose.model('terminals');
} catch (e) {
    const terminalSchema = new mongoose.Schema({}, { strict: false });
    TerminalModel = mongoose.model('terminals', terminalSchema);
}

const REFUND_STATUSES = ['REFUNDED', 'PARTIALLY_REFUNDED'];
const TEMPLATE_CODE = 'TXN_STATUS_NOTIFICATION';

class TxnNotificationService {

    /**
     * Returns the start (00:00:00) and end (23:59:59.999) of today expressed as
     * UTC Date objects, where "today" is defined in the given IANA timezone.
     */
    getTodayBoundaries(timezone) {
        const tz = timezone || 'Asia/Kolkata';
        const now = new Date();

        const formatter = new Intl.DateTimeFormat('en-CA', {
            timeZone: tz,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
        });
        const localDateStr = formatter.format(now);

        const startLocal = new Date(`${localDateStr}T00:00:00`);
        const endLocal   = new Date(`${localDateStr}T23:59:59.999`);

        const getOffsetMs = (date) => {
            const utcMs    = date.getTime();
            const localMs  = new Date(date.toLocaleString('en-US', { timeZone: tz })).getTime();
            return utcMs - localMs;
        };

        const startUTC = new Date(startLocal.getTime() + getOffsetMs(startLocal));
        const endUTC   = new Date(endLocal.getTime()   + getOffsetMs(endLocal));

        return { startOfDay: startUTC, endOfDay: endUTC };
    }

    /**
     * Formats a Date in the given IANA timezone as a human-readable string.
     */
    formatInTimezone(date, timezone) {
        try {
            return new Intl.DateTimeFormat('en-US', {
                timeZone: timezone || 'Asia/Kolkata',
                year:   'numeric',
                month:  '2-digit',
                day:    '2-digit',
                hour:   '2-digit',
                minute: '2-digit',
                second: '2-digit',
                hour12: true,
            }).format(new Date(date));
        } catch (_) {
            return new Date(date).toISOString();
        }
    }

    /**
     * Masks ~70% of the local part of an email address.
     */
    maskEmail(email) {
        if (!email) return '';
        const atIndex = email.indexOf('@');
        if (atIndex <= 0) return email;
        const local   = email.slice(0, atIndex);
        const domain  = email.slice(atIndex);
        const visible = Math.max(1, Math.ceil(local.length * 0.3));
        return local.slice(0, visible) + '*'.repeat(local.length - visible) + domain;
    }

    /**
     * Replace {{KEY}} placeholders in a template string.
     */
    replacePlaceholders(template, data) {
        let result = template;
        for (const key of Object.keys(data)) {
            const re = new RegExp(`{{${key}}}`, 'ig');
            result = result.replace(re, data[key] ?? '');
        }
        return result;
    }

    /**
     * Send a single notification email for one order+status pair.
     */
    async sendNotificationEmail(recipient, order, merchantData) {
        try {
            const smtp = await SmtpConfig.findOne().lean();
            if (!smtp) {
                return { success: false, error: 'SMTP configuration not found' };
            }

            const emailTemplate = await EmailTemplate.findOne(
                { tmp_code: TEMPLATE_CODE },
                { tmp_template: 1, subject: 1 }
            ).lean();

            if (!emailTemplate) {
                return { success: false, error: `Email template '${TEMPLATE_CODE}' not found` };
            }

            const site = await SiteConfig.findOne({}, { name: 1 }).lean();
            const appName = site ? site.name : 'PayFlow';

            const merchantDisplay = merchantData.name
                ? `${merchantData.name} (${merchantData.mid})`
                : (merchantData.mid || 'Merchant');

            // Fetch redeemed points
            const xlsRecord = await XlsPoints.findOne(
                { orderId: order._id, IsRedeem: true },
                { numberofpointsredeemed: 1, points: 1 }
            ).lean();
            const pointsRedeemed = xlsRecord
                ? (xlsRecord.numberofpointsredeemed ?? xlsRecord.points ?? 0)
                : 0;

            // Fetch refund info if applicable
            let refundAmount = null;
            let refundPoints = null;
            if (REFUND_STATUSES.includes(order.status)) {
                const refundRecord = await RefundModel.findOne(
                    { trans_id: order.trans_id },
                    { amount: 1, cancel_points: 1 }
                ).sort({ createdAt: -1 }).lean();
                if (refundRecord) {
                    refundAmount = (Number(refundRecord.amount || 0) / 100).toFixed(2);
                    refundPoints = refundRecord.cancel_points ?? null;
                }
            }

            // Fetch terminal info
            let terminalDisplay = '';
            if (order.api_key) {
                const terminal = await TerminalModel.findOne(
                    { api_key: String(order.api_key) },
                    { name: 1, api_key: 1 }
                ).lean();
                
                terminalDisplay = terminal?.name
                    ? `${terminal.name} (${order.api_key})`
                    : String(order.api_key);
            }

            // Build conditional rows
            const currency = order.curr_code || '';
            const pointsRedeemedRow = (pointsRedeemed > 0)
                ? `<tr><td class="lbl">Points Redeem</td><td>${pointsRedeemed}</td></tr>`
                : '';
            const refundAmountRow = (refundAmount !== null && refundAmount !== '0.00')
                ? `<tr><td class="lbl">Refund Amount</td><td>${currency} ${refundAmount}</td></tr>`
                : '';
            const refundPointsRow = (refundPoints !== null && refundPoints !== 0)
                ? `<tr><td class="lbl">Refund Points</td><td>${refundPoints}</td></tr>`
                : '';

            const failureReason = order.failure_reason;
            const failureReasonRow = (order.status === 'FAIL' && failureReason?.message)
                ? `<tr><td class="lbl">Failure Reason</td><td>${failureReason.message}</td></tr>`
                : '';

            const templateData = {
                APPLICATION_NAME:     appName,
                MERCHANT_NAME:        merchantDisplay,
                TRANS_ID:             order.trans_id || '',
                MERCHANT_ORDER_TOKEN: order.merchant_order_token || '',
                STATUS:               order.status || '',
                AMOUNT:               (Number(order.amount || 0) / 100).toFixed(2),
                CURRENCY:             order.curr_code || '',
                CUSTOMER_EMAIL:       this.maskEmail(order.customer_email || ''),
                PAYMENT_TYPE:         order.payment_type || '',
                PAYMENT_TYPE_BADGE:   order.payment_type
                    ? `<span class="payment-badge">${order.payment_type}</span>`
                    : '—',
                TIMESTAMP:            this.formatInTimezone(order.createdAt),
                POINTS_REDEEMED_ROW:  pointsRedeemedRow,
                REFUND_AMOUNT_ROW:    refundAmountRow,
                REFUND_POINTS_ROW:    refundPointsRow,
                FAILURE_REASON_ROW:   failureReasonRow,
                ACQUIRER_NAME:        order.acquirer_name ? order.acquirer_name : '-',
                TERMINAL:             terminalDisplay,
            };

            let html = emailTemplate.tmp_template || '';
            const subjectData = {
                STATUS: order.status || '',
                TRANS_ID: order.trans_id || '',
                MERCHANT_ORDER_TOKEN: order.merchant_order_token || '',
                MERCHANT_NAME: merchantData.name || '',
            };
            const merchantName = merchantData.name;
            let subject = emailTemplate.subject || `${merchantName} txn {{STATUS}} {{TRANS_ID}} {{MERCHANT_ORDER_TOKEN}}`;

            html    = this.replacePlaceholders(html, templateData);
            subject = this.replacePlaceholders(subject, subjectData);

            const transporter = nodemailer.createTransport({
                host:   smtp.Server,
                port:   Number(smtp.PORT || smtp.Port || 587),
                secure: Number(smtp.PORT || smtp.Port) === 465,
                auth:   { user: smtp.User, pass: smtp.Password },
                connectionTimeout: 10000,
                socketTimeout:     10000,
            });

            const bccList = [recipient, smtp.Bcc].filter(Boolean).join(',');

            await transporter.sendMail({
                from:    smtp.from_email,
                bcc:     bccList || undefined,
                subject,
                html,
            });

            return { success: true };
        } catch (err) {
            return { success: false, error: err.message || 'Unknown error' };
        }
    }

    /**
     * Process a single order notification with idempotency and retry logic.
     */
    async processOrderNotification(order, merchantData) {
        
        const maxRetries = Number(merchantData.txn_email_notifications.max_retries) || 3;
        const recipients = merchantData.txn_email_notifications.recipients || [];

        // Determine eligible recipients for this order status
        const eligibleEmails = recipients
            .filter(r => r?.statuses.includes(order.status))
            .map(r => r.email);


        let recipient = eligibleEmails.length > 0
            ? eligibleEmails.join(',')
            : null;

        if (eligibleEmails.length === 0 && recipients.length === 0) {
            recipient = merchantData.email;
        }

        if (!recipient) {
            return; // No configured recipient for this status
        }

        const existing = await OrderEmailLog.findOne({
            orderId: order._id,
            status:  order.status,
        }).lean();

        // Already sent successfully
        if (existing && existing.email_sent) {
            return;
        }

        // Max retries exhausted
        if (existing && existing.retry_count >= maxRetries) {
            return;
        }

        const { success, error } = await this.sendNotificationEmail(recipient, order, merchantData);

        if (success) {
        } else {
        }

        if (!existing) {
            await OrderEmailLog.create({
                orderId:              order._id,
                merchantId:           merchantData._id,
                trans_id:             order.trans_id,
                merchant_order_token: order.merchant_order_token,
                status:               order.status,
                email_sent:           success,
                email_sent_at:        success ? new Date() : undefined,
                recipient_email:      recipient,
                retry_count:          success ? 0 : 1,
                error:                success ? undefined : error,
            });
        } else {
            await OrderEmailLog.updateOne(
                { _id: existing._id },
                {
                    $set: {
                        email_sent:      success,
                        email_sent_at:   success ? new Date() : undefined,
                        error:           success ? undefined : error,
                    },
                    $inc: { retry_count: 1 },
                }
            );
        }
    }

    /**
     * Process all notification-eligible orders for one merchant.
     */
    async processMerchant(merchantData) {
        
        const recipients = merchantData.txn_email_notifications.recipients || [];
        const allStatuses = [...new Set(recipients.flatMap(r => r.statuses || []))];


        if (allStatuses.length === 0) {
            return;
        }

        const tz = merchantData.timezone || 'Asia/Kolkata';
        const now = new Date();
        const { startOfDay, endOfDay } = this.getTodayBoundaries(tz);


        const notificationWindowHours = Number(merchantData.txn_email_notifications.last_update_time) || 0;
        const updatedAtFrom = notificationWindowHours > 0
            ? new Date(now.getTime() - notificationWindowHours * 60 * 60 * 1000)
            : null;

        if (updatedAtFrom) {
        }

        const dateCondition = updatedAtFrom
            ? { $or: [
                { createdAt: { $gte: startOfDay, $lte: endOfDay } },
                { updatedAt: { $gte: updatedAtFrom } },
            ]}
            : { createdAt: { $gte: startOfDay, $lte: endOfDay } };

        const orders = await order_model.find(
            {
                'merchant.id': merchantData._id,
                status:        { $in: allStatuses },
                ...dateCondition,
            },
            {
                _id: 1, trans_id: 1, merchant_order_token: 1,
                customer_email: 1, customer_first_name: 1, customer_last_name: 1,
                amount: 1, curr_code: 1, status: 1, payment_type: 1, 
                createdAt: 1, updatedAt: 1, acquirer_name: 1, api_key: 1, failure_reason: 1,
            }
        ).lean();


        if (orders.length > 0) {}

        for (const order of orders) {
            try {
                await this.processOrderNotification(order, merchantData);
            } catch (err) {
                console.error(`[TxnNotificationService] Order ${order.trans_id} failed:`, err.message);
            }
        }
        
    }

    /**
     * Execute the full transaction notification cycle.
     * This is the main entry point called by the scheduler handler.
     */
    async execute() {
        const startTime = Date.now();

        try {
            const merchants = await merchant.find(
                { 'txn_email_notifications.enabled': true },
                {
                    _id:                     1,
                    mid:                     1,
                    name:                    1,
                    email:                   1,
                    timezone:                1,
                    txn_email_notifications: 1,
                }
            ).lean();


            if (merchants.length === 0) {
                return {
                    status: 'completed',
                    message: 'No merchants with notifications enabled',
                    processed: 0,
                    failed: 0,
                    durationMs: Date.now() - startTime
                };
            }

            const results = await Promise.allSettled(
                merchants.map((m) => this.processMerchant(m))
            );

            let failed = 0;
            results.forEach((result, i) => {
                if (result.status === 'rejected') {
                    failed++;
                    console.error(
                        `[TxnNotificationService] Merchant ${merchants[i].mid} failed:`,
                        result.reason?.message || result.reason
                    );
                }
            });

            const processed = merchants.length - failed;
            const status = failed === 0 ? 'completed' : processed === 0 ? 'failed' : 'partial';


            return {
                status,
                message: `Processed ${processed} merchant(s), ${failed} failed`,
                processed,
                failed,
                durationMs: Date.now() - startTime
            };

        } catch (error) {
            console.error('[TxnNotificationService] Execution failed:', error.message);
            return {
                status: 'failed',
                message: error.message,
                processed: 0,
                failed: 0,
                durationMs: Date.now() - startTime
            };
        }
    }
}

module.exports = TxnNotificationService;
