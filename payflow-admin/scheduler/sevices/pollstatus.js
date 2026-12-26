const order_model = require("../models/order_model");
const merchant = require("../models/merchant");
const webhook_data = require("../models/webhook_data");
const webhook = require("../models/webhook");
const axios = require("axios");
const config = require("../config.js");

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

class PollStatusService {

    async getOrdersForPolling() {
        const orders = await order_model.find(
            {
                $and: [
                    { status: { $in: config.statuses } },
                    { acquirer_type: { $ne: null } },
                    // createdAt is stored as (actual_UTC + merchant_timezone_offset).
                    // Adding the maximum possible UTC offset (+14 h) ensures orders
                    // from any timezone (e.g. Japan UTC+9, Singapore UTC+8) are
                    // included. The precise per-merchant 5-minute age check is done
                    // in processOrder using getMerchantLocalNow().
                    { createdAt: { $lte: new Date(Date.now() + 14 * 60 * 60 * 1000 - 5 * 60 * 1000) } },
                    {
                        $or: [
                            { "cronjob.maxattempts": { $lte: config.maxattempts } },
                            { "cronjob.maxattempts": { $exists: false } }
                        ]
                    },
                    {
                        $or: [
                            { is_archive: false },
                            { is_archive: { $exists: false } }
                        ]
                    }
                ]
            }, { _id: -1, trans_id: 1, acquirer_name: 1, status: 1, merchant: 1, bot_id: 1, bot_token: 1, customer_app_chat_id: 1, bot_send_status: 1, amount: 1, cronjob: 1, createdAt: 1 }).sort({ _id: -1 });

        return orders;
    }

    async createWebhookData(ordersLength) {
        const webook_data = await new webhook({ orders: ordersLength, status: "INPROGRESS" }).save();
        return webook_data;
    }

    async updateWebhookStatus(webhookId, status) {
        await webhook.updateOne({ _id: webhookId }, { status });
    }

    async processOrder(order) {
        // DEPRECATED: Removed this flag as it is skipping over orders which do not have acquirer name (seamless cancelled) and clogging process orders along with limit.
        const shouldProcessOrder = order.acquirer_name && order.acquirer_name !== "Inhouse UPI";
        if (shouldProcessOrder) {
            try {

                const prev_order_status = order.status;
                let get_merchant = await this.getMerchantData(order._id);

                // Verify the order is genuinely at least 5 minutes old in the
                // merchant's local timezone.  createdAt is stored as
                // (actual_UTC + merchant_offset), so comparing against
                // getMerchantLocalNow() gives the correct elapsed time.
                const merchantLocalNow = getMerchantLocalNow(get_merchant.timezone);
                const ageMs = merchantLocalNow.getTime() - new Date(order.createdAt).getTime();
                if (ageMs < 5 * 60 * 1000) {
                    return;
                }

                const resp = await axios.post(
                    `${config.hosted_page_url}/api/intent/check/status`,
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
                        },
                    }
                );

				const cur_order_status = resp.data.status;
				
                if ((prev_order_status !== cur_order_status) && get_merchant.send_custom_webhook) {
                    await this.callWebhook(order, resp)
                }


                if (order.bot_send_status || resp.data.status == "CAPTURED" || resp.data.status == "FAIL") {
                    axios.post(`${config.hosted_page_url}/bot/send-status`, {
                        order_id: order._id, bot_token: order.bot_token, chat_id: order.customer_app_chat_id, status: resp.data.status, amount: Number(order.amount) / 100, trans_id: order.trans_id
                    }).catch(err => err);
                }

                let updateData = {
                    cronjob: {
                        attempts: order?.cronjob?.attempts ? (order.cronjob.attempts + 1) : 1,
                        lastattempts: new Date(),
                    }
                }


                if ( order?.cronjob?.attempts >= config.maxattempts) {
                    updateData.status = "DROPED"
                    updateData.message = "Order Closed, Customer did not complete transaction"
                }

                await order_model.updateOne({ _id: order._id }, updateData);

                if (updateData.status == "DROPED") {
                    await this.callWebhook(order, resp);
                }

            } catch (e) {
                console.error("Error", e);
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
	 *
	 * @param {object} order - Order document { trans_id, status, merchant: { id } }
	 * @param {object} resp  - Axios response from the status-check call { data: { ... } }
	 */
	async callWebhook(order, resp) {
		// ── Fetch webhook config + optional merchant-level auth header ────────────
		let merchantData = await merchant.findById(order.merchant.id, {
			webhook: 1,
			webhook_header: 1,
			name: 1,
		});

		if (!merchantData) return;

		merchantData = JSON.parse(JSON.stringify(merchantData));

		// ── Clean outgoing payload ────────────────────────────────────────────────
		const cleanPayload = { ...resp.data };
		delete cleanPayload.integration_response;

		// ── Normalise webhook config to a unified array ───────────────────────────
		// Old format : webhook = { method, url }
		// New format : webhook = [{ method, url, headers (JSON string), tid, api_key }]
		let webhookConfigs = [];

		if (Array.isArray(merchantData.webhook) && merchantData.webhook.length > 0) {
			// New format – already an array
			webhookConfigs = merchantData.webhook;
		} else if (merchantData?.webhook?.url) {
			// Old format – promote single object to array
			webhookConfigs = [merchantData.webhook];
		}

		if (webhookConfigs.length === 0) return;

		// ── Build one async task per webhook config ───────────────────────────────
		const webhookTasks = webhookConfigs.map((config) => async () => {
			const targetUrl = config.url;
			const method = (config.method || 'POST').toUpperCase();

			// Base headers always present
			let headers = { 'Content-Type': 'application/json' };

			if (config.headers) {
				// New format: inline per-entry headers stored as a JSON string
				try {
					const parsedHeaders = typeof config.headers === 'string' ? JSON.parse(config.headers) : config.headers;
					headers = { ...headers, ...parsedHeaders };
				} catch (_) {
					// Malformed header JSON – log and continue with base headers
					console.warn(`[callWebhook] Could not parse inline headers for url ${targetUrl}`, config.headers);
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
				headers,
			});
			// Persist successful delivery
			await new webhook_data({
				order_id: order.trans_id,
				data: cleanPayload,
				prev_status: { status: order.status },
				webhook_resp: webhookResp.data,
				webhook_id: config.tid || null,
				status: true,
			}).save();

			return { success: true, url: targetUrl };
		});

		// ── Fire all in parallel; allSettled so one failure never blocks the rest ─
		const settled = await Promise.allSettled(webhookTasks.map((task) => task()));

		// ── Persist failed deliveries ─────────────────────────────────────────────
		await Promise.all(
			settled.map(async (result, i) => {
				if (result.status === 'rejected') {
					const config = webhookConfigs[i];
					console.error(`[callWebhook] Delivery failed for url ${config.url}:`, result.reason?.message);

					try {
						await new webhook_data({
							order_id: order.trans_id,
							data: cleanPayload,
							prev_status: { status: order.status },
							webhook_resp: result.reason?.message,
							webhook_id: config.tid || null,
							status: false,
						}).save();
					} catch (saveError) {
						console.error(`[callWebhook] Error saving failed webhook record for url ${config.url}:`, saveError.message);
					}
				}
			})
		);
	}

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
                merchant: 1,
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
            console.error("Error in merchant_data", error);
            throw error;  // rethrow the error to be handled by the caller
        }
    }

    async isValidId(data) {
        let checkForHexRegExp = /^(?=[a-f\d]{24}$)(\d+[a-f]|[a-f]+\d)/i
        let is_data = checkForHexRegExp.test(data);
        return is_data;
    }
}

module.exports = PollStatusService;