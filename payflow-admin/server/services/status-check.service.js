/**
 * Status Check Service
 *
 * Migrated from scheduler/sevices/pollstatus.js into the Admin server.
 * This service polls transaction statuses via the hosted page API and updates
 * order records accordingly.
 *
 * Behaviour (unchanged from original):
 * 1. Queries orders with status PENDING or INPROGRESS that are at least 5 minutes old
 * 2. For each eligible order:
 *    a. Checks status via hosted page API
 *    b. Sends bot notification if applicable
 *    c. Calls merchant webhook if status changed
 *    d. Drops order if max attempts exceeded
 * 3. Records webhook tracking data
 */

const order_model = require('../models/order_model');
const merchant = require('../models/merchant');
const webhook_data = require('../models/webhook_data');
const webhook = require('../models/webhook');
const axios = require('axios');
const config = require('../config');

// ── Constants (mirroring scheduler/config.js defaults) ──────────────────────
const STATUSES = ['PENDING', 'INPROGRESS'];
const MAX_ATTEMPTS = 20;
const BATCH_SIZE = 100; // Process orders in batches to avoid overwhelming the API
const MAX_ORDERS_PER_RUN = 500; // Limit total orders processed per execution

/**
 * Returns "now" expressed in the merchant's local timezone as a Date whose
 * numeric value matches the same wall-clock representation used when storing
 * createdAt (i.e. actual_UTC + timezone_offset).
 *
 * This is needed because the order model stores createdAt as:
 *   stored_createdAt = actual_UTC + merchant_timezone_offset
 * So to compute elapsed time correctly we must compare against:
 *   (actual_UTC_now + merchant_timezone_offset)  ← "local now"
 */
function getMerchantLocalNow(timezone) {
    const now = new Date();
    if (!timezone) return now;
    try {
        const targetTime = new Date(now.toLocaleString('en-US', { timeZone: timezone }));
        const localTime  = new Date(now.toLocaleString('en-US'));
        const offsetMs   = targetTime.getTime() - localTime.getTime();
        return new Date(now.getTime() + offsetMs);
    } catch (_) {
        return now; // fallback to UTC if timezone string is invalid
    }
}

class StatusCheckService {

    /**
     * Retrieve orders eligible for status polling.
     * Orders must be:
     *   - Status PENDING or INPROGRESS
     *   - Have an acquirer_type set
     *   - At least 5 minutes old (UTC + 14h max offset cushion)
     *   - Under the max retry attempt threshold
     *   - Not archived
     *   - Not older than 48 hours (to avoid processing very old stuck orders)
     */
    async getOrdersForPolling() {
        const orders = await order_model.find(
            {
                $and: [
                    { status: { $in: STATUSES } },
                    { acquirer_type: { $ne: null } },
                    // Orders between 5 minutes and 48 hours old
                    { createdAt: { 
                        $gte: new Date(Date.now() - 48 * 60 * 60 * 1000), // Not older than 48 hours
                        $lte: new Date(Date.now() + 14 * 60 * 60 * 1000 - 5 * 60 * 1000) // At least 5 min old
                    } },
                    {
                        $or: [
                            { 'cronjob.maxattempts': { $lte: MAX_ATTEMPTS } },
                            { 'cronjob.maxattempts': { $exists: false } }
                        ]
                    },
                    {
                        $or: [
                            { is_archive: false },
                            { is_archive: { $exists: false } }
                        ]
                    }
                ]
            },
            {
                _id: 1,
                trans_id: 1,
                acquirer_name: 1,
                status: 1,
                merchant: 1,
                bot_id: 1,
                bot_token: 1,
                customer_app_chat_id: 1,
                bot_send_status: 1,
                amount: 1,
                cronjob: 1,
                createdAt: 1
            }
        )
        .sort({ _id: -1 })
        .limit(MAX_ORDERS_PER_RUN); // Limit total orders to prevent overwhelming the system

        return orders;
    }

    /**
     * Create a webhook tracking record for this batch run.
     */
    async createWebhookData(ordersLength) {
        const record = await new webhook({ orders: ordersLength, status: 'INPROGRESS' }).save();
        return record;
    }

    /**
     * Update the status of a webhook tracking record.
     */
    async updateWebhookStatus(webhookId, status) {
        await webhook.updateOne({ _id: webhookId }, { status });
    }

    /**
     * Process a single order: check its status via the hosted page API,
     * fire webhooks if needed, and update the cronjob attempt counters.
     */
    async processOrder(order) {
        // DEPRECATED: Removed this flag as it was skipping over orders which do not have
        // acquirer name (seamless cancelled) and clogging process orders along with limit.
        const shouldProcessOrder = order.acquirer_name && order.acquirer_name !== 'Inhouse UPI';
        if (shouldProcessOrder) {
            try {
                const prev_order_status = order.status;
                const get_merchant = await this.getMerchantData(order._id);

                // Verify the order is genuinely at least 5 minutes old in the
                // merchant's local timezone. createdAt is stored as
                // (actual_UTC + merchant_offset), so comparing against
                // getMerchantLocalNow() gives the correct elapsed time.
                const merchantLocalNow = getMerchantLocalNow(get_merchant.timezone);
                const ageMs = merchantLocalNow.getTime() - new Date(order.createdAt).getTime();
                if (ageMs < 5 * 60 * 1000) {
                    return;
                }

                const hostedPageUrl = config.hosted_page_url;
                if (!hostedPageUrl) {
                    console.error('[StatusCheckService] hosted_page_url is not configured');
                    return;
                }

                const resp = await axios.post(
                    `${hostedPageUrl}/api/intent/check/status`,
                    {
                        identifier: order._id,
                        verifySupplier: true
                    },
                    {
                        timeout: 50000,
                        headers: {
                            mid: get_merchant.mid,
                            password: get_merchant.password,
                            'Content-Type': 'application/json',
                            'x-source-app': 'PayFlow Schedule'
                        }
                    }
                );



                const cur_order_status = resp.data.status;

                // Fire webhook if status changed and merchant has webhooks enabled
                if ((prev_order_status !== cur_order_status) && get_merchant.send_custom_webhook) {
                    await this.callWebhook(order, resp);
                }

                // Bot notification if applicable
                if (order.bot_send_status || resp.data.status === 'CAPTURED' || resp.data.status === 'FAIL') {
                    axios.post(`${hostedPageUrl}/bot/send-status`, {
                        order_id: order._id,
                        bot_token: order.bot_token,
                        chat_id: order.customer_app_chat_id,
                        status: resp.data.status,
                        amount: Number(order.amount) / 100,
                        trans_id: order.trans_id
                    }).catch(err => err);
                }

                // Build update payload
                const updateData = {
                    cronjob: {
                        attempts: order?.cronjob?.attempts ? (order.cronjob.attempts + 1) : 1,
                        lastattempts: new Date()
                    }
                };

                // Drop order if max attempts exceeded
                if (order?.cronjob?.attempts >= MAX_ATTEMPTS) {
                    updateData.status = 'DROPED';
                    updateData.message = 'Order Closed, Customer did not complete transaction';
                }

                await order_model.updateOne({ _id: order._id }, updateData);

                // Fire webhook on drop
                if (updateData.status === 'DROPED') {
                    await this.callWebhook(order, resp);
                }

            } catch (e) {
                console.error('[StatusCheckService] Error processing order:', e.message);
            }
        }
    }

    /**
     * callWebhook – fires the merchant's configured webhook endpoint(s).
     *
     * Supports two webhook storage formats (same as processMerchantWebhook in the host-page):
     *   Old format : webhook = { method, url }
     *                optional merchant-level webhook_header used as Authorization.
     *   New format : webhook = [{ method, url, headers (JSON string), tid, api_key }, ...]
     *                each entry carries its own inline headers.
     *
     * All configured endpoints are fired in parallel via Promise.allSettled so that
     * one failing delivery never blocks the rest.
     */
    async callWebhook(order, resp) {
        // Fetch webhook config + optional merchant-level auth header
        let merchantData = await merchant.findById(order.merchant.id, {
            webhook: 1,
            webhook_header: 1,
            name: 1
        });

        if (!merchantData) return;

        merchantData = JSON.parse(JSON.stringify(merchantData));

        // Clean outgoing payload
        const cleanPayload = { ...resp.data };
        delete cleanPayload.integration_response;

        // Normalise webhook config to a unified array
        let webhookConfigs = [];

        if (Array.isArray(merchantData.webhook) && merchantData.webhook.length > 0) {
            // New format – already an array
            webhookConfigs = merchantData.webhook;
        } else if (merchantData?.webhook?.url) {
            // Old format – promote single object to array
            webhookConfigs = [merchantData.webhook];
        }

        if (webhookConfigs.length === 0) return;

        // Build one async task per webhook config
        const webhookTasks = webhookConfigs.map((cfg) => async () => {
            const targetUrl = cfg.url;
            const method = (cfg.method || 'POST').toUpperCase();

            // Base headers always present
            let headers = { 'Content-Type': 'application/json' };

            if (cfg.headers) {
                // New format: inline per-entry headers stored as a JSON string
                try {
                    const parsedHeaders = typeof cfg.headers === 'string' ? JSON.parse(cfg.headers) : cfg.headers;
                    headers = { ...headers, ...parsedHeaders };
                } catch (_) {
                    console.warn(`[StatusCheckService] Could not parse inline headers for url ${targetUrl}`, cfg.headers);
                }
            } else if (merchantData.webhook_header) {
                // Old format: merchant-level Authorization header
                headers = { ...headers, Authorization: merchantData.webhook_header };
            }

            // Deliver webhook
            const webhookResp = await axios.request({
                method,
                url: targetUrl,
                data: cleanPayload,
                timeout: 10000,
                headers
            });

            // Persist successful delivery
            await new webhook_data({
                order_id: order.trans_id,
                data: cleanPayload,
                prev_status: { status: order.status },
                webhook_resp: webhookResp.data,
                webhook_id: cfg.tid || null,
                status: true
            }).save();

            return { success: true, url: targetUrl };
        });

        // Fire all in parallel; allSettled so one failure never blocks the rest
        const settled = await Promise.allSettled(webhookTasks.map((task) => task()));

        // Persist failed deliveries
        await Promise.all(
            settled.map(async (result, i) => {
                if (result.status === 'rejected') {
                    const cfg = webhookConfigs[i];
                    console.error(`[StatusCheckService] Delivery failed for url ${cfg.url}:`, result.reason?.message);

                    try {
                        await new webhook_data({
                            order_id: order.trans_id,
                            data: cleanPayload,
                            prev_status: { status: order.status },
                            webhook_resp: result.reason?.message,
                            webhook_id: cfg.tid || null,
                            status: false
                        }).save();
                    } catch (saveError) {
                        console.error(`[StatusCheckService] Error saving failed webhook record for url ${cfg.url}:`, saveError.message);
                    }
                }
            })
        );
    }

    /**
     * Retrieve merchant authentication data for a given order.
     */
    async getMerchantData(orderid) {
        if (!orderid) {
            throw new Error('Order ID is required');
        }

        try {
            const is_data = await this.isValidId(orderid);

            const order = await order_model.findOne({
                $or: [
                    is_data ? { _id: orderid } : { trans_id: orderid },
                    { merchant_order_token: orderid }
                ]
            }, {
                merchant: 1
            });

            if (!order?.merchant?.id) {
                throw new Error('Order or Merchant not found');
            }

            const merchant_info = await merchant.findOne({
                _id: order.merchant.id
            }, {
                mid: 1,
                password: 1,
                send_custom_webhook: 1,
                timezone: 1
            });

            if (!merchant_info) {
                throw new Error('Merchant info not found');
            }

            return merchant_info;

        } catch (error) {
            console.error('[StatusCheckService] Error in merchant_data', error.message);
            throw error;
        }
    }

    /**
     * Check if a string is a valid MongoDB ObjectId.
     */
    async isValidId(data) {
        const checkForHexRegExp = /^(?=[a-f\d]{24}$)(\d+[a-f]|[a-f]+\d)/i;
        return checkForHexRegExp.test(data);
    }

    /**
     * Execute the full status check cycle with batch processing.
     * This is the main entry point called by the scheduler handler.
     */
    async execute() {
        const startTime = Date.now();

        try {
            const orders = await this.getOrdersForPolling();

            if (orders.length === 0) {
                return {
                    status: 'completed',
                    message: 'No orders found to poll',
                    ordersChecked: 0,
                    durationMs: Date.now() - startTime
                };
            }

            const webhookData = await this.createWebhookData(orders.length);

            // Process orders in batches to avoid overwhelming the API
            let processedCount = 0;
            let successCount = 0;
            let errorCount = 0;

            for (let i = 0; i < orders.length; i += BATCH_SIZE) {
                const batch = orders.slice(i, i + BATCH_SIZE);
                
                // Process batch in parallel but wait for completion before next batch
                const results = await Promise.allSettled(
                    batch.map(order => this.processOrder(order))
                );

                // Count successes and failures
                results.forEach(result => {
                    processedCount++;
                    if (result.status === 'fulfilled') {
                        successCount++;
                    } else {
                        errorCount++;
                    }
                });

                // Small delay between batches to avoid rate limiting
                if (i + BATCH_SIZE < orders.length) {
                    await new Promise(resolve => setTimeout(resolve, 500));
                }
            }

            await this.updateWebhookStatus(webhookData._id, 'FINISHED');

            return {
                status: errorCount === 0 ? 'completed' : 'partial',
                message: `Processed ${processedCount} order(s) - ${successCount} success, ${errorCount} errors`,
                ordersChecked: processedCount,
                successCount,
                errorCount,
                durationMs: Date.now() - startTime
            };

        } catch (error) {
            console.error('[StatusCheckService] Execution failed:', error.message);
            return {
                status: 'failed',
                message: error.message,
                ordersChecked: 0,
                durationMs: Date.now() - startTime
            };
        }
    }
}

module.exports = StatusCheckService;
