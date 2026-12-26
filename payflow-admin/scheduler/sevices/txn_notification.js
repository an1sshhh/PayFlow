/* eslint-disable no-console */
'use strict';

const nodemailer = require('nodemailer');

const OrderEmailLog = require('../models/orderEmailLog');

// Read-only minimal order schema
const mongoose = require('mongoose');
let OrderModel;
try {
    OrderModel = mongoose.model('Order');
} catch (e) {
    const orderSchema = new mongoose.Schema({}, { strict: false });
    OrderModel = mongoose.model('Order', orderSchema, 'orders');
}

// Read-only minimal smtp config
let SmtpConfig;
try {
    SmtpConfig = mongoose.model('smtp_config');
} catch (e) {
    const smtpSchema = new mongoose.Schema({}, { strict: false });
    SmtpConfig = mongoose.model('smtp_config', smtpSchema);
}

// Read-only email template
let EmailTemplate;
try {
    EmailTemplate = mongoose.model('email_template');
} catch (e) {
    const templateSchema = new mongoose.Schema({}, { strict: false });
    EmailTemplate = mongoose.model('email_template', templateSchema);
}

// Read-only site config (for logo/app name)
let SiteConfig;
try {
    SiteConfig = mongoose.model('site_config');
} catch (e) {
    const siteSchema = new mongoose.Schema({}, { strict: false });
    SiteConfig = mongoose.model('site_config', siteSchema);
}

// Read-only xlsPoints (for redeemed points)
let XlsPoints;
try {
    XlsPoints = mongoose.model('xlsPoints');
} catch (e) {
    const xlsSchema = new mongoose.Schema({}, { strict: false });
    XlsPoints = mongoose.model('xlsPoints', xlsSchema);
}

// Read-only refund (for refund amount & cancel points)
let RefundModel;
try {
    RefundModel = mongoose.model('refund');
} catch (e) {
    const refundSchema = new mongoose.Schema({}, { strict: false });
    RefundModel = mongoose.model('refund', refundSchema);
}

// Read-only terminal model
let TerminalModel;
try {
    TerminalModel = mongoose.model('terminals');
} catch (e) {
    const terminalSchema = new mongoose.Schema({}, { strict: false });
    TerminalModel = mongoose.model('terminals', terminalSchema);
}

const REFUND_STATUSES = ['REFUNDED', 'PARTIALLY_REFUNDED'];

const TEMPLATE_CODE = 'TXN_STATUS_NOTIFICATION';

/**
 * Returns the start (00:00:00) and end (23:59:59.999) of today expressed as
 * UTC Date objects, where "today" is defined in the given IANA timezone.
 */
function getTodayBoundaries(timezone) {
    const tz = timezone || 'Asia/Kolkata';

    const now = new Date();

    // Get the current date string in the target timezone
    const formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    });
    const localDateStr = formatter.format(now); // e.g. "2026-05-12"

    // Build midnight in that timezone by parsing the ISO date + timezone offset
    const startLocal = new Date(`${localDateStr}T00:00:00`);
    const endLocal   = new Date(`${localDateStr}T23:59:59.999`);

    // Convert to UTC offsets using the timezone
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
 * Falls back to UTC if timezone is invalid.
 */
function formatInTimezone(date, timezone) {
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
 * e.g. "pranit@gmail.com" → "pr****@gmail.com"
 */
function maskEmail(email) {
    if (!email) return '';
    const atIndex = email.indexOf('@');
    if (atIndex <= 0) return email;
    const local   = email.slice(0, atIndex);
    const domain  = email.slice(atIndex); // includes '@'
    const visible = Math.max(1, Math.ceil(local.length * 0.3));
    return local.slice(0, visible) + '*'.repeat(local.length - visible) + domain;
}

/**
 * Replace {{KEY}} placeholders in a template string.
 */
function replacePlaceholders(template, data) {
    let result = template;
    for (const key of Object.keys(data)) {
        const re = new RegExp(`{{${key}}}`, 'ig');
        result = result.replace(re, data[key] ?? '');
    }
    return result;
}

/**
 * Send a single notification email for one order+status pair.
 * Returns { success: boolean, error?: string }
 */
async function sendNotificationEmail(recipient, order, merchant) {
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

        const merchantDisplay = merchant.name
            ? `${merchant.name} (${merchant.mid})`
            : (merchant.mid || 'Merchant');

        // Fetch redeemed points from xlsPoints
        const xlsRecord = await XlsPoints.findOne(
            { orderId: order._id, IsRedeem: true },
            { numberofpointsredeemed: 1, points: 1 }
        ).lean();
        const pointsRedeemed = xlsRecord
            ? (xlsRecord.numberofpointsredeemed ?? xlsRecord.points ?? 0)
            : 0;

        // Fetch latest refund record if status is refunded / partially refunded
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

        // Fetch terminal info using order's api_key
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

        // Build conditional rows — empty string hides the row from the email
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

        // Build failure reason row — shown only for FAIL status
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
            CUSTOMER_EMAIL:       maskEmail(order.customer_email || ''),
            PAYMENT_TYPE:         order.payment_type || '',
            PAYMENT_TYPE_BADGE:   order.payment_type
                ? `<span class="payment-badge">${order.payment_type}</span>`
                : '—',
            TIMESTAMP:            formatInTimezone(order.createdAt),
            POINTS_REDEEMED_ROW:  pointsRedeemedRow,
            REFUND_AMOUNT_ROW:    refundAmountRow,
            REFUND_POINTS_ROW:    refundPointsRow,
            FAILURE_REASON_ROW:   failureReasonRow,
            ACQUIRER_NAME:        order.acquirer_name ? order.acquirer_name : '-',
            TERMINAL:         terminalDisplay,
        };

        let html    = emailTemplate.tmp_template || '';
        let subjectData = {
            STATUS: order.status || '',
            TRANS_ID: order.trans_id || '',
            MERCHANT_ORDER_TOKEN: order.merchant_order_token || '',
            MERCHANT_NAME: merchant.name || '',
        }
        let merchantName = merchant.name;
        let subject = emailTemplate.subject      || `${merchantName} txn {{STATUS}} {{TRANS_ID}} {{MERCHANT_ORDER_TOKEN}}`;

        html    = replacePlaceholders(html,    templateData);
        subject = replacePlaceholders(subject, subjectData);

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
 * Process a single order notification — idempotency + retry guard.
 * Now sends to each recipient that has the order's status in their configured list.
 */
async function processOrderNotification(order, merchant) {
    const maxRetries = Number(merchant.txn_email_notifications.max_retries) || 3;
    const recipients = merchant.txn_email_notifications.recipients || [];

    // Determine which emails should receive this notification based on order status
    const eligibleEmails = recipients
        .filter(r => r?.statuses.includes(order.status))
        .map(r => r.email);
    // Fallback to merchant primary email if no recipients configured at all
    let recipient = eligibleEmails.length > 0
        ? eligibleEmails.join(',')
   : null;

    if (eligibleEmails.length === 0 && recipients.length === 0) {
        recipient = merchant.email;
    }

    if (!recipient) {
        // No one is configured to receive this status — skip silently
        return;
    }


    const existing = await OrderEmailLog.findOne({
        orderId: order._id,
        status:  order.status,
    }).lean();

    // Already sent successfully — skip
    if (existing?.email_sent) return;

    // Max retries exhausted — skip
    if (existing && existing.retry_count >= maxRetries) return;

    const { success, error } = await sendNotificationEmail(recipient, order, merchant);

    if (!existing) {
        await OrderEmailLog.create({
            orderId:              order._id,
            merchantId:           merchant._id,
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
        // Retry path — increment retry count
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
async function processMerchant(merchant) {
    const recipients = merchant.txn_email_notifications.recipients || [];

    // Collect all unique statuses across all recipients
    const allStatuses = [...new Set(recipients.flatMap(r => r.statuses || []))];

    if (allStatuses.length === 0) return;

    const tz = merchant.timezone || 'Asia/Kolkata';
    const now = new Date();
    const { startOfDay, endOfDay } = getTodayBoundaries(tz);


    const notificationWindowHours = Number(merchant.txn_email_notifications.last_update_time) || 0;
    // updatedAtFrom: current time minus N hours (rolling window).
    // now is already the correct absolute UTC moment representing "current time
    // in the merchant's timezone" — timezone only affects display, not the value.
    const updatedAtFrom = notificationWindowHours > 0
        ? new Date(now.getTime() - notificationWindowHours * 60 * 60 * 1000)
        : null;


    const dateCondition = updatedAtFrom
        ? { $or: [
            { createdAt: { $gte: startOfDay, $lte: endOfDay } },
            { updatedAt: { $gte: updatedAtFrom} },
        ]}
        : { createdAt: { $gte: startOfDay, $lte: endOfDay } };

    const orders = await OrderModel.find(
        {
            'merchant.id': merchant._id,
            status:        { $in: allStatuses },
            ...dateCondition,
        },
        {
            _id: 1, trans_id: 1, merchant_order_token: 1,
            customer_email: 1, customer_first_name: 1, customer_last_name: 1,
            amount: 1, curr_code: 1, status: 1, payment_type: 1, createdAt: 1, updatedAt: 1, acquirer_name: 1, api_key: 1, failure_reason: 1,
        }
    ).lean();

    for (const order of orders) {
        try {
            await processOrderNotification(order, merchant);
        } catch (err) {
            console.error(`[TXN_NOTIFY] processOrderNotification failed for ${order.trans_id}:`, err.message);
        }
    }
}

module.exports = { processMerchant };
