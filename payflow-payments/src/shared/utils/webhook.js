/**
 * Webhook data parser utility to extract standardized data from different acquirer webhook formats
 * @param {string} acquirerName - The name of the acquirer (e.g., 'JUSPAY', 'RAZORPAY')
 * @param {object} webhookData - Raw webhook data from the acquirer
 * @returns {object} Standardized webhook data object
 */
function parseWebhookData(acquirerName, webhookData) {
	const acquirerMappings = {
		JUSPAY_NONSEAMLESS: {
			trans_id: ['content.order.order_id', 'content.txn.order_id'],
			amount: ['content.order.amount', 'content.txn.amount'],
			curr_code: ['content.order.currency', 'content.txn.currency'],
			event: 'event_name',
		},
		RAZORPAY_NONSEAMLESS: {
			trans_id: ['payload.payment.entity.order_id', 'payload.order.order_id'],
			amount: ['payload.payment.entity.amount', 'payload.order.amount'],
			curr_code: ['payload.payment.entity.currency', 'payload.order.currency'],
			event: 'event_name',
		},
		EPAY_NONSEAMLESS: {
			trans_id: 'porderid',
			amount: 'txnAmount',
			event: 'status',
		},
		ADYEN_NONSEAMLESS: {
			// Adyen standard notifications arrive as flat form-urlencoded fields
			// (merchantReference, eventCode, pspReference, success, value, currency,
			// additionalData.metadata.trans_id...). JSON notifications nest the same
			// fields under notificationItems[].NotificationRequestItem.
			trans_id: [
				'merchantReference',
				'additionalData.metadata.trans_id',
				'notificationItems.0.NotificationRequestItem.merchantReference',
			],
			amount: ['value', 'notificationItems.0.NotificationRequestItem.amount.value'],
			curr_code: ['currency', 'notificationItems.0.NotificationRequestItem.amount.currency'],
			event: ['eventCode', 'notificationItems.0.NotificationRequestItem.eventCode'],
		},
		ADYEN_SEAMLESS: {
			// Same wire formats as ADYEN_NONSEAMLESS.
			trans_id: [
				'merchantReference',
				'additionalData.metadata.trans_id',
				'notificationItems.0.NotificationRequestItem.merchantReference',
			],
			amount: ['value', 'notificationItems.0.NotificationRequestItem.amount.value'],
			curr_code: ['currency', 'notificationItems.0.NotificationRequestItem.amount.currency'],
			event: ['eventCode', 'notificationItems.0.NotificationRequestItem.eventCode'],
		},
		URBANLEDGER_NONSEAMLESS: {
			trans_id: ['data.merchant_order_id', 'data.transactionId'], // Try merchant_order_id first, then transactionId
			amount: 'data.amount',
			curr_code: 'data.currency',
			event: 'event',
		},
		URBANLEDGER_SEAMLESS: {
			trans_id: ['data.merchant_order_id', 'data.transactionId'], // Try merchant_order_id first, then transactionId
			amount: 'data.amount',
			curr_code: 'data.currency',
			event: 'event',
		},
		TAP_NONSEAMLESS: {
			trans_id: ['reference.transactionId', 'reference.order', 'reference.idempotent'],
			amount: 'amount',
			curr_code: 'currency',
		},
		NGENIUS_NONSEAMLESS: {
			// Updated mapping to support both old and new webhook formats
			trans_id: [
				'order.merchantOrderReference', // New format - primary search field
				'transaction.id', // Old format - fallback
				'order._embedded.payment.0.merchantOrderReference', // Alternative path in new format
			],
			amount: 'order.amount.value',
			curr_code: 'order.amount.currencyCode',
			event: ['eventName', 'event'], // Support both new and old event field names
		},
		NGENIUS_SEAMLESS: {
			// Updated mapping to support both old and new webhook formats
			trans_id: [
				'order.merchantOrderReference', // New format - primary search field
				'transaction.id', // Old format - fallback
				'order._embedded.payment.0.merchantOrderReference', // Alternative path in new format
			],
			transRefId: ['order.reference', 'order._embedded.payment.0.orderReference'], // New field for seamless transactions
			amount: 'order.amount.value',
			curr_code: 'order.amount.currencyCode',
			event: ['eventName', 'event'], // Support both new and old event field names
		},
		PAYTABS_NONSEAMLESS: {
			trans_id: 'cart_id',
			amount: 'cart_amount',
			curr_code: 'cart_currency',
			event: 'payment_result.response_status',
		},
		KNETOTTO_NONSEAMLESS: {
			trans_id: 'order_no',
			amount: 'amount',
			curr_code: 'currency_code',
			event: 'result',
			reference_number: 'reference_number',
			gateway_response: 'gateway_response',
		},
		HYPERPAY_NONSEAMLESS: {
			// For encrypted webhooks the body is { encryptedBody, x-initialization-vector, x-authentication-tag }.
			// trans_id is only visible after decryption; the acquirer client handles that internally.
			// For plain (non-encrypted) webhooks, HyperPay may also wrap fields under a "payload" key.
			trans_id: [
				'payload.merchantTransactionId',
				'payload.merchantInvoiceId',
				'payload.id',
				'payload.checkoutId',
				'merchantTransactionId',
				'merchantInvoiceId',
				'id',
				'checkoutId',
			],
			amount: ['payload.amount', 'amount'],
			curr_code: ['payload.currency', 'currency'],
			event: ['payload.result.code', 'payload.notificationType', 'result.code', 'notificationType'],
		},
		HYPERPAY_SEAMLESS: {
			// Same as NONSEAMLESS — decrypted payload is always unwrapped inside the acquirer client.
			trans_id: [
				'payload.merchantTransactionId',
				'payload.merchantInvoiceId',
				'payload.id',
				'payload.checkoutId',
				'merchantTransactionId',
				'merchantInvoiceId',
				'id',
				'checkoutId',
			],
			amount: ['payload.amount', 'amount'],
			curr_code: ['payload.currency', 'currency'],
			event: ['payload.result.code', 'payload.notificationType', 'result.code', 'notificationType'],
		},
		PAYU_NONSEAMLESS: {
			trans_id: 'event_payload.txnid',
			amount: 'event_payload.amount',
			// curr_code: 'currency',
			event: 'status',
			bank_ref_num: 'event_payload.bank_ref_num',
			mihpayid: 'event_payload.mihpayid',
			// mode: 'event_payload.mode',
			unmappedstatus: 'event_payload.unmappedstatus',
		},
		FOREE_NONSEAMLESS: {
			trans_id: ['response_data.bill.business_crn', 'response_data.bill.foree_reference', 'response_data.bill.psid'],
			amount: 'response_data.bill.paid_amount',
			event: 'response_data.bill.biller_settlement_status',
			pay_id: 'response_data.bill.transaction_ref_id',
		},
		PAYGLOCAL_NONSEAMLESS: {
			trans_id: 'merchantTxnId', // Try merchantTxnId first, then gid
			amount: 'amount',
			curr_code: 'currency',
			event: 'status',
			pay_id: 'gid',
		},
		PAYGLOCAL_SEAMLESS: {
			trans_id: 'merchantTxnId', // Try merchantTxnId first, then gid
			amount: 'amount',
			curr_code: 'currency',
			event: 'status',
			pay_id: 'gid',
		},

		// ---------------------------------------------------------------------
		// Mappings for the remaining registered acquirers, each derived from that
		// acquirer client's own webhook() method rather than from vendor docs.
		// Paths are relative to the RAW POSTED BODY (handleAcquirerWebHook is
		// handed req.body), so there is no `body.` prefix. Where a client unwraps
		// e.g. `body.data || body`, both the nested and flat forms are listed
		// most-specific-first. amount/curr_code appear only where the client
		// actually reads them.
		//
		// Several acquirers cannot be mapped at all — their merchant reference is
		// encrypted, positional, or only obtainable via an API re-fetch. Those are
		// recorded as NOT MAPPED comments in place rather than given invented paths.
		// ---------------------------------------------------------------------
		// NOT MAPPED — 2C2P_NONSEAMLESS: JWT-only body at `payload`; needs encryptedBody bypass. parseWebhookData
		// therefore cannot resolve trans_id and this route 400s until the payload is decoded or the order is found by
		// another key.

		// NOT MAPPED — 2C2P_SEAMLESS: JWT-only body; needs encryptedBody bypass. parseWebhookData therefore cannot
		// resolve trans_id and this route 400s until the payload is decoded or the order is found by another key.

		ADYEN_NONSEAMLESS: {
			trans_id: [
				'notificationItems.0.NotificationRequestItem.merchantReference',
				'NotificationRequestItem.merchantReference',
				'merchantReference',
			],
			event: [
				'notificationItems.0.NotificationRequestItem.eventCode',
				'NotificationRequestItem.eventCode',
				'eventCode',
			],
			pay_id: [
				'notificationItems.0.NotificationRequestItem.pspReference',
				'NotificationRequestItem.pspReference',
				'pspReference',
			],
		},
		ADYEN_SEAMLESS: {
			trans_id: [
				'notificationItems.0.NotificationRequestItem.merchantReference',
				'NotificationRequestItem.merchantReference',
				'merchantReference',
			],
			event: [
				'notificationItems.0.NotificationRequestItem.eventCode',
				'NotificationRequestItem.eventCode',
				'eventCode',
			],
			pay_id: [
				'notificationItems.0.NotificationRequestItem.pspReference',
				'NotificationRequestItem.pspReference',
				'pspReference',
			],
		},
		AFFIRM_NONSEAMLESS: {
			trans_id: ['transaction.order_id', 'data.order_id', 'order_id'],
			event: ['transaction.status', 'data.status', 'status', 'type', 'event_type'],
			pay_id: ['transaction.id', 'data.id', 'id', 'transaction_id'],
		},
		AFFIRM_SEAMLESS: {
			trans_id: ['transaction.order_id', 'data.order_id', 'order_id'],
			event: ['transaction.status', 'data.status', 'status', 'type', 'event_type'],
			pay_id: ['transaction.id', 'data.id', 'id', 'transaction_id'],
		},
		AFS_NONSEAMLESS: {
			trans_id: ['data.orderId', 'orderId'],
			event: ['data.eventType', 'eventType', 'data.status', 'status'],
			pay_id: ['data.transactionId', 'transactionId'],
		},
		AFS_SEAMLESS: {
			trans_id: ['data.orderId', 'orderId'],
			event: ['data.eventType', 'eventType', 'data.status', 'status'],
			pay_id: ['data.transactionId', 'transactionId'],
		},
		AFTERPAY_NONSEAMLESS: {
			trans_id: ['data.merchantReference', 'merchantReference'],
			event: ['data.status', 'status', 'data.paymentState', 'paymentState'],
			pay_id: ['data.id', 'id'],
		},
		AFTERPAY_SEAMLESS: {
			trans_id: ['data.merchantReference', 'merchantReference'],
			event: ['data.status', 'status', 'data.paymentState', 'paymentState'],
			pay_id: ['data.id', 'id'],
		},
		AIRTELMONEY_NONSEAMLESS: {
			trans_id: 'transaction.id',
			event: ['transaction.status_code', 'transaction.status'],
			pay_id: 'transaction.airtel_money_id',
		},
		AIRWALLEX_NONSEAMLESS: {
			trans_id: ['data.object.request_id', 'merchant_order_id'],
			event: ['data.object.status', 'status'],
			pay_id: ['data.object.id', 'id'],
		},
		AIRWALLEX_SEAMLESS: {
			trans_id: ['data.object.request_id', 'merchant_order_id'],
			event: ['data.object.status', 'status'],
			pay_id: ['data.object.id', 'id'],
		},
		ALEPAY_NONSEAMLESS: {
			trans_id: 'orderCode',
			event: ['status', 'errorCode'],
			pay_id: 'transactionCode',
		},
		ALMA_NONSEAMLESS: {
			trans_id: ['payment.custom_data.order_id', 'custom_data.order_id'],
			event: ['payment.state', 'state', 'event_type'],
			pay_id: ['payment.id', 'id'],
		},
		ALMA_SEAMLESS: {
			trans_id: ['payment.custom_data.order_id', 'custom_data.order_id'],
			event: ['payment.state', 'state', 'event_type'],
			pay_id: ['payment.id', 'id'],
		},
		ATOME_NONSEAMLESS: {
			trans_id: ['payment.orderReferenceId', 'orderReferenceId'],
			event: ['payment.status', 'status', 'eventType', 'payment.eventType'],
			pay_id: ['payment.paymentId', 'paymentId'],
		},
		ATOME_SEAMLESS: {
			trans_id: ['payment.orderReferenceId', 'orderReferenceId'],
			event: ['payment.status', 'status', 'eventType', 'payment.eventType'],
			pay_id: ['payment.paymentId', 'paymentId'],
		},
		AUTHORIZENET_NONSEAMLESS: {
			trans_id: 'payload.invoiceNumber',
			event: ['payload.responseCode', 'eventType'],
			pay_id: 'payload.id',
		},
		AUTHORIZENET_SEAMLESS: {
			trans_id: 'payload.invoiceNumber',
			event: ['payload.responseCode', 'eventType'],
			pay_id: 'payload.id',
		},
		BAOKIM_NONSEAMLESS: {
			trans_id: ['order.mrc_order_id', 'mrc_order_id'],
			event: ['order.stat', 'order.status', 'stat', 'status'],
			pay_id: ['order.order_id', 'order_id'],
		},
		// BILLDESK_NONSEAMLESS: does not parse payload; real BillDesk msg is pipe-delimited positional, not
		// dot-pathable.
		BILLDESK_NONSEAMLESS: {
			trans_id: 'trans_id',
		},
		BILLEASE_NONSEAMLESS: {
			trans_id: ['checkout.reference_id', 'data.reference_id', 'reference_id'],
			event: ['checkout.status', 'data.status', 'status'],
			pay_id: ['checkout.id', 'data.id', 'id'],
		},
		BILLEASE_SEAMLESS: {
			trans_id: ['checkout.reference_id', 'data.reference_id', 'reference_id'],
			event: ['checkout.status', 'data.status', 'status'],
			pay_id: ['checkout.id', 'data.id', 'id'],
		},
		// CCAvenue (both modes) posts the same AES-encrypted blob it uses for the
		// browser redirect (`encResp`), so the merchant reference is not dot-pathable
		// from the body.
		//
		// Only CCAvenue's OWN reference is listed. `orderNo`/`order_id` are
		// deliberately excluded even though CCAvenue often sends them in plaintext:
		// both clients post `order_id: order.merchant_order_token`, which is NOT a
		// `trans_id` and is not one of the three fields the dispatcher's order lookup
		// searches. Mapping them would be actively harmful — handleAcquirerWebHook
		// only collects candidate WORKING_KEYs when no trans_id was parsed, so a
		// plaintext `orderNo` would satisfy that gate, leave the key list empty, and
		// make the encrypted payload undecryptable. `reference_no`/`tracking_id` are
		// CCAvenue's tracking id, which IS stored as `acquirer_transaction_id`.
		CCAVENUE_NONSEAMLESS: {
			trans_id: ['reference_no', 'tracking_id'],
			event: 'order_status',
		},
		CCAVENUE_SEAMLESS: {
			trans_id: ['reference_no', 'tracking_id'],
			event: 'order_status',
		},
		CELLPOINT_NONSEAMLESS: {
			trans_id: ['data.order_id', 'order_id'],
			event: ['data.status', 'data.result', 'status', 'result'],
			pay_id: ['data.transaction_id', 'transaction_id'],
		},
		CELLULANT_NONSEAMLESS: {
			trans_id: ['merchantTransactionID', 'checkoutRequestID'],
			event: ['requestStatusCode', 'status', 'paymentStatus', 'requestStatusDescription'],
			pay_id: ['receiptNumber', 'beepTransactionID', 'CPGTransactionID'],
		},
		CHECKOUT_NONSEAMLESS: {
			trans_id: 'data.reference',
			event: ['data.status', 'type'],
			pay_id: 'data.id',
		},
		CURACAO_NONSEAMLESS: {
			trans_id: 'payment_id',
			amount: 'captured_amount',
			event: 'status',
			pay_id: 'capture_ref',
		},
		CYBERSOURCE_NONSEAMLESS: {
			trans_id: 'req_reference_number',
			event: 'decision',
			pay_id: 'transaction_id',
		},
		// Notification Subscriptions envelope: { webhookId, transactionTraceId,
		// organizationId, eventType, payload, ... }. Payment events are
		// message-level encrypted, so trans_id resolves only for a plaintext
		// payload; the client verifies the signature, decrypts and finds the order
		// itself. transRefId is what lets an encrypted notification past the
		// trans_id pre-check (validateWebhookData accepts it instead): the
		// Cybersource id when readable, else the notification's own ids, which
		// every notification carries.
		CYBERSOURCE_SEAMLESS: {
			trans_id: ['payload.clientReferenceInformation.code', 'payload.data.clientReferenceInformation.code'],
			event: 'eventType',
			transRefId: ['payload.id', 'payload.transactionResult.id', 'transactionTraceId', 'webhookId'],
		},
		DLOCAL_NONSEAMLESS: {
			trans_id: 'order_id',
			event: 'status',
			pay_id: 'id',
		},
		DLOCAL_SEAMLESS: {
			trans_id: 'order_id',
			event: 'status',
			pay_id: 'id',
		},
		// NOT MAPPED — DPO_NONSEAMLESS: token-only body; companyRef via verifyToken API; may arrive as XML.
		// parseWebhookData therefore cannot resolve trans_id and this route 400s until the payload is decoded or the
		// order is found by another key.

		// NOT MAPPED — DPO_SEAMLESS: same as NSL. parseWebhookData therefore cannot resolve trans_id and this route
		// 400s until the payload is decoded or the order is found by another key.

		EASEBUZZ_NONSEAMLESS: {
			trans_id: 'txnid',
			amount: 'amount',
			event: 'status',
			pay_id: 'easepayid',
		},
		EASEBUZZ_SEAMLESS: {
			trans_id: 'txnid',
			event: 'status',
			pay_id: 'easepayid',
		},
		FISERV_NONSEAMLESS: {
			trans_id: ['data.transactionDetails.merchantTransactionId', 'transactionDetails.merchantTransactionId'],
			event: [
				'data.gatewayResponse.transactionState',
				'gatewayResponse.transactionState',
				'data.transactionState',
				'transactionState',
			],
			pay_id: [
				'data.gatewayResponse.transactionProcessingDetails.transactionId',
				'gatewayResponse.transactionProcessingDetails.transactionId',
			],
		},
		FISERV_SEAMLESS: {
			trans_id: ['data.transactionDetails.merchantTransactionId', 'transactionDetails.merchantTransactionId'],
			event: [
				'data.gatewayResponse.transactionState',
				'gatewayResponse.transactionState',
				'data.transactionState',
				'transactionState',
			],
			pay_id: [
				'data.gatewayResponse.transactionProcessingDetails.transactionId',
				'gatewayResponse.transactionProcessingDetails.transactionId',
			],
		},
		FIUU_NONSEAMLESS: {
			trans_id: 'orderid',
			event: 'status',
			pay_id: 'tranID',
		},
		FIUU_SEAMLESS: {
			trans_id: 'orderid',
			event: 'status',
			pay_id: 'tranID',
		},
		FLUTTERWAVE_NONSEAMLESS: {
			trans_id: ['data.tx_ref', 'tx_ref'],
			event: ['data.status', 'event'],
			pay_id: ['data.id', 'id'],
		},
		FLUTTERWAVE_SEAMLESS: {
			trans_id: ['data.tx_ref', 'tx_ref'],
			event: ['data.status', 'event'],
			pay_id: ['data.id', 'id'],
		},
		FOXPAY_NONSEAMLESS: {
			trans_id: 'order_id',
			event: ['code', 'status'],
			pay_id: ['transaction_id', 'foxpay_trans_id'],
		},
		GOCARDLESS_NONSEAMLESS: {
			trans_id: 'events.0.links.billing_request',
			event: 'events.0.action',
			pay_id: 'events.0.links.payment',
		},
		GR4VY_NONSEAMLESS: {
			trans_id: ['target.external_identifier', 'data.object.external_identifier', 'external_identifier'],
			event: ['target.status', 'data.object.status', 'status'],
			pay_id: ['target.id', 'data.object.id', 'id'],
		},
		GR4VY_SEAMLESS: {
			trans_id: ['target.external_identifier', 'data.object.external_identifier', 'external_identifier'],
			event: ['target.status', 'data.object.status', 'status'],
			pay_id: ['target.id', 'data.object.id', 'id'],
		},
		// NOT MAPPED — HELCIM_NONSEAMLESS: body is only {id,type}; no merchant ref. parseWebhookData therefore cannot
		// resolve trans_id and this route 400s until the payload is decoded or the order is found by another key.

		// NOT MAPPED — HELCIM_SEAMLESS: body is only {id,type}; no merchant ref. parseWebhookData therefore cannot
		// resolve trans_id and this route 400s until the payload is decoded or the order is found by another key.

		HITPAY_NONSEAMLESS: {
			trans_id: 'payment_request_id',
			event: 'status',
			pay_id: 'payment_id',
		},
		// HYPERSWITCH_NONSEAMLESS: payment_id = temp_order_id, not trans_id.
		HYPERSWITCH_NONSEAMLESS: {
			trans_id: ['content.object.payment_id', 'data.object.payment_id', 'payment_id'],
			event: ['content.object.status', 'data.object.status', 'status'],
			pay_id: [
				'content.object.connector_transaction_id',
				'data.object.connector_transaction_id',
				'connector_transaction_id',
			],
		},
		// HYPERSWITCH_SEAMLESS: payment_id = temp_order_id, not trans_id.
		HYPERSWITCH_SEAMLESS: {
			trans_id: ['content.object.payment_id', 'data.object.payment_id', 'payment_id'],
			event: ['content.object.status', 'data.object.status', 'status'],
			pay_id: [
				'content.object.connector_transaction_id',
				'data.object.connector_transaction_id',
				'connector_transaction_id',
			],
		},
		INSTAMOJO_NONSEAMLESS: {
			trans_id: 'payment_request_id',
			event: 'status',
			pay_id: 'payment_id',
		},
		INTASEND_NONSEAMLESS: {
			trans_id: 'api_ref',
			event: 'state',
			pay_id: ['invoice_id', 'id'],
		},
		KLARNA_NONSEAMLESS: {
			trans_id: ['order.merchant_reference1', 'merchant_reference1'],
			event: ['order.status', 'status', 'order.fraud_status', 'fraud_status', 'event_type'],
			pay_id: ['order.order_id', 'order_id'],
		},
		KREDIVO_NONSEAMLESS: {
			trans_id: 'order_id',
			amount: ['gross_amount', 'amount'],
			event: 'transaction_status',
			pay_id: 'transaction_id',
		},
		KREDIVO_SEAMLESS: {
			trans_id: 'order_id',
			amount: ['gross_amount', 'amount'],
			event: 'transaction_status',
			pay_id: 'transaction_id',
		},
		MAGNATI_NONSEAMLESS: {
			trans_id: ['payment.orderReference', 'transaction.orderReference', 'orderReference'],
			event: [
				'payment.eventType',
				'transaction.eventType',
				'eventType',
				'payment.state',
				'transaction.state',
				'state',
				'payment.status',
				'transaction.status',
				'status',
			],
			pay_id: ['payment.transactionId', 'transaction.transactionId', 'transactionId'],
		},
		MAGNATI_SEAMLESS: {
			trans_id: ['payment.orderReference', 'transaction.orderReference', 'orderReference'],
			event: [
				'payment.eventType',
				'transaction.eventType',
				'eventType',
				'payment.state',
				'transaction.state',
				'state',
				'payment.status',
				'transaction.status',
				'status',
			],
			pay_id: ['payment.transactionId', 'transaction.transactionId', 'transactionId'],
		},
		MAMO_NONSEAMLESS: {
			trans_id: ['data.external_id', 'external_id', 'data.payment_link_id', 'payment_link_id'],
			event: ['data.status', 'status'],
			pay_id: ['data.id', 'id'],
		},
		METAPAY_NONSEAMLESS: {
			trans_id: ['data.order_id', 'body.data.order_id'],
			event: ['data.transaction_status', 'body.data.transaction_status'],
			pay_id: 'data.pg_order_id',
		},
		// NOT MAPPED — MOLLIE_NONSEAMLESS: body carries ONLY payment id; ref requires API re-fetch. parseWebhookData
		// therefore cannot resolve trans_id and this route 400s until the payload is decoded or the order is found by
		// another key.

		MOMO_NONSEAMLESS: {
			trans_id: 'orderId',
			amount: 'amount',
			event: 'resultCode',
			pay_id: 'transId',
		},
		MONTYPAY_NONSEAMLESS: {
			trans_id: ['order_number', 'order.number'],
			amount: ['order_amount', 'order.amount', 'amount'],
			curr_code: ['order_currency', 'order.currency', 'currency'],
			event: 'status',
			pay_id: ['payment_id', 'id'],
		},
		MONTYPAY_SEAMLESS: {
			trans_id: ['order_number', 'order.number'],
			amount: ['order_amount', 'order.amount', 'amount'],
			curr_code: ['order_currency', 'order.currency', 'currency'],
			event: 'status',
			pay_id: ['payment_id', 'id'],
		},
		// MPESA_NONSEAMLESS: 1-arg (correct); ref is CheckoutRequestID = temp_order_id, not trans_id; receipt/amount
		// live in a name-keyed Item[] array, not dot-pathable.
		MPESA_NONSEAMLESS: {
			trans_id: 'Body.stkCallback.CheckoutRequestID',
			event: 'Body.stkCallback.ResultCode',
		},
		// NOT MAPPED — MYO_NONSEAMLESS: STUB: 'processing not yet implemented'. parseWebhookData therefore cannot
		// resolve trans_id and this route 400s until the payload is decoded or the order is found by another key.

		NATPAY_NONSEAMLESS: {
			trans_id: 'data.order_id',
			amount: 'data.amount',
			event: 'data.transaction_status',
			pay_id: 'data.pg_order_id',
		},
		NEOPAY_NONSEAMLESS: {
			trans_id: ['data.reference', 'reference'],
			event: ['data.eventType', 'eventType', 'data.status', 'status'],
			pay_id: ['data.transactionId', 'transactionId'],
		},
		NEOPAY_SEAMLESS: {
			trans_id: ['data.reference', 'reference'],
			event: ['data.eventType', 'eventType', 'data.status', 'status'],
			pay_id: ['data.transactionId', 'transactionId'],
		},
		NEXI_NONSEAMLESS: {
			trans_id: 'codTrans',
			amount: 'importo',
			curr_code: 'divisa',
			event: 'esito',
			pay_id: 'codAut',
		},
		NEXI_SEAMLESS: {
			trans_id: 'codTrans',
			amount: 'importo',
			curr_code: 'divisa',
			event: 'esito',
			pay_id: 'codAut',
		},
		NGANLUONG_NONSEAMLESS: {
			trans_id: 'order_code',
			event: 'transaction_status',
			pay_id: 'transaction_id',
		},
		NMI_NONSEAMLESS: {
			trans_id: 'event_body.order_id',
			event: ['event_body.condition', 'event_type'],
			pay_id: 'event_body.transaction_id',
		},
		NMI_SEAMLESS: {
			trans_id: 'event_body.order_id',
			event: ['event_body.condition', 'event_type'],
			pay_id: 'event_body.transaction_id',
		},
		// Nuvei DMN (Direct Merchant Notification) — flat, form-encoded, identical
		// for both flows. `merchant_unique_id` is the trans_id we send on the
		// Cashier request / `clientUniqueId` on the REST request.
		NUVEI_NONSEAMLESS: {
			trans_id: ['merchant_unique_id', 'clientUniqueId', 'client_unique_id'],
			event: ['Status', 'ppp_status', 'status'],
			pay_id: ['TransactionID', 'PPP_TransactionID'],
		},
		NUVEI_SEAMLESS: {
			trans_id: ['merchant_unique_id', 'clientUniqueId', 'client_unique_id'],
			event: ['Status', 'ppp_status', 'status'],
			pay_id: ['TransactionID', 'PPP_TransactionID'],
		},
		ONEPAY_NONSEAMLESS: {
			trans_id: 'vpc_MerchTxnRef',
			event: 'vpc_TxnResponseCode',
			pay_id: 'vpc_TransactionNo',
		},
		OPEN_NONSEAMLESS: {
			trans_id: ['data.mtx', 'mtx'],
			event: ['data.status', 'status'],
			pay_id: ['data.payment_id', 'payment_id', 'data.id', 'id'],
		},
		// NOT MAPPED — OTTO_NONSEAMLESS: no merchant ref in payload; found via temp_order_id=session_id.
		// parseWebhookData therefore cannot resolve trans_id and this route 400s until the payload is decoded or the
		// order is found by another key.

		PACE_NONSEAMLESS: {
			trans_id: ['checkout.referenceId', 'data.referenceId', 'referenceId'],
			event: ['checkout.status', 'data.status', 'status'],
			pay_id: ['checkout.id', 'data.id', 'id'],
		},
		PACE_SEAMLESS: {
			trans_id: ['checkout.referenceId', 'data.referenceId', 'referenceId'],
			event: ['checkout.status', 'data.status', 'status'],
			pay_id: ['checkout.id', 'data.id', 'id'],
		},
		PAIDY_NONSEAMLESS: {
			trans_id: ['data.order.order_ref', 'payment.order.order_ref', 'order.order_ref'],
			event: ['data.status', 'payment.status', 'status', 'event_type'],
			pay_id: ['data.id', 'payment.id', 'id'],
		},
		PAIDY_SEAMLESS: {
			trans_id: ['data.order.order_ref', 'payment.order.order_ref', 'order.order_ref'],
			event: ['data.status', 'payment.status', 'status', 'event_type'],
			pay_id: ['data.id', 'payment.id', 'id'],
		},
		// NOT MAPPED — PAY10_NONSEAMLESS: ref inside encrypted encData/encResponse blob. parseWebhookData therefore
		// cannot resolve trans_id and this route 400s until the payload is decoded or the order is found by another
		// key.

		// PAYBY_NONSEAMLESS: legacy-style return with top-level transaction_id.
		PAYBY_NONSEAMLESS: {
			trans_id: ['bizContent.merchantOrderNo', 'merchantOrderNo'],
			event: ['bizContent.status', 'status', 'bizContent.orderStatus', 'orderStatus'],
			pay_id: ['bizContent.orderNo', 'orderNo'],
		},
		PAYER_NONSEAMLESS: {
			trans_id: 'order_id',
			event: 'status',
		},
		PAYFORT_NONSEAMLESS: {
			trans_id: 'merchant_reference',
			event: ['transaction_status', 'status'],
			pay_id: 'fort_id',
		},
		PAYFORT_SEAMLESS: {
			trans_id: 'merchant_reference',
			event: ['transaction_status', 'status'],
			pay_id: 'fort_id',
		},
		PAYHERO_NONSEAMLESS: {
			trans_id: 'response.ExternalReference',
			event: 'response.Status',
			pay_id: 'response.MpesaReceiptNumber',
		},
		// NOT MAPPED — PAYOO_NONSEAMLESS: data is AES-encrypted; order_no only after decrypt. parseWebhookData
		// therefore cannot resolve trans_id and this route 400s until the payload is decoded or the order is found by
		// another key.

		PAYPAL_NONSEAMLESS: {
			trans_id: ['resource.purchase_units.0.reference_id', 'resource.custom_id', 'resource.invoice_id'],
			event: 'resource.status',
			pay_id: 'resource.id',
		},
		PAYPAL_SEAMLESS: {
			trans_id: ['resource.purchase_units.0.reference_id', 'resource.custom_id', 'resource.invoice_id'],
			event: 'resource.status',
			pay_id: 'resource.id',
		},
		PAYPO_NONSEAMLESS: {
			trans_id: ['transaction.externalId', 'externalId'],
			event: ['transaction.status', 'status'],
			pay_id: ['transaction.id', 'id'],
		},
		PAYPO_SEAMLESS: {
			trans_id: ['transaction.externalId', 'externalId'],
			event: ['transaction.status', 'status'],
			pay_id: ['transaction.id', 'id'],
		},
		PAYSTACK_NONSEAMLESS: {
			trans_id: 'data.reference',
			event: ['data.status', 'event'],
			pay_id: 'data.id',
		},
		PAYSTACK_SEAMLESS: {
			trans_id: 'data.reference',
			event: ['data.status', 'event'],
			pay_id: 'data.id',
		},
		PAYTM_NONSEAMLESS: {
			trans_id: 'ORDERID',
			event: 'STATUS',
			pay_id: 'TXNID',
		},
		PAYTM_QRCODE: {
			trans_id: 'ORDERID',
			event: 'STATUS',
			pay_id: 'TXNID',
		},
		PAYTM_SEAMLESS: {
			trans_id: 'ORDERID',
			event: 'STATUS',
			pay_id: 'TXNID',
		},
		PESAKIT_NONSEAMLESS: {
			trans_id: 'reference',
			event: 'status',
			pay_id: ['transaction_id', 'id'],
		},
		// PESALINK_NONSEAMLESS: matched against temp_order_id.
		PESALINK_NONSEAMLESS: {
			trans_id: ['reference', 'transaction_id'],
			event: ['status', 'state'],
			pay_id: ['transaction_id', 'reference'],
		},
		// NOT MAPPED — PESAPAL_NONSEAMLESS: body has only OrderTrackingId (= temp_order_id); ref via
		// GetTransactionStatus. parseWebhookData therefore cannot resolve trans_id and this route 400s until the
		// payload is decoded or the order is found by another key.

		// PHONEPE_NONSEAMLESS: V2 raw JSON, not base64; looked up by temp_order_id.
		PHONEPE_NONSEAMLESS: {
			trans_id: [
				'payload.merchantOrderId',
				'payload.merchantTransactionId',
				'merchantOrderId',
				'merchantTransactionId',
			],
			event: ['payload.state', 'state', 'event'],
			pay_id: ['payload.paymentDetails.0.transactionId', 'payload.transactionId', 'transactionId'],
		},
		// PHONEPE_SEAMLESS: merchantOrderId matches temp_order_id not trans_id.
		PHONEPE_SEAMLESS: {
			trans_id: [
				'payload.merchantOrderId',
				'merchantOrderId',
				'payload.merchantTransactionId',
				'merchantTransactionId',
			],
			event: ['payload.state', 'state', 'event'],
			pay_id: [
				'payload.paymentDetails.0.transactionId',
				'paymentDetails.0.transactionId',
				'payload.transactionId',
				'transactionId',
			],
		},
		PINELABS_NONSEAMLESS: {
			trans_id: ['data.merchant_order_reference', 'merchant_order_reference'],
			event: ['data.status', 'status', 'data.order_status', 'order_status'],
			pay_id: ['data.order_id', 'order_id', 'data.id', 'id'],
		},
		PINELABS_SEAMLESS: {
			trans_id: ['data.merchant_order_reference', 'merchant_order_reference'],
			event: ['data.status', 'status', 'data.order_status', 'order_status'],
			pay_id: ['data.order_id', 'order_id', 'data.id', 'id'],
		},
		PRIMER_NONSEAMLESS: {
			trans_id: ['payment.orderId', 'data.orderId', 'orderId'],
			event: ['payment.status', 'data.status', 'status'],
			pay_id: ['payment.id', 'data.id', 'id'],
		},
		QUICKPAY_SEAMLESS: {
			trans_id: 'order_id',
			amount: 'amount',
			event: 'status_code',
			pay_id: 'transaction_id',
		},
		RAPYD_NONSEAMLESS: {
			trans_id: 'data.merchant_reference_id',
			event: 'data.status',
			pay_id: 'data.id',
		},
		RAPYD_SEAMLESS: {
			trans_id: 'data.merchant_reference_id',
			event: 'data.status',
			pay_id: 'data.id',
		},
		SABPAISA_SEAMLESS: {
			trans_id: 'clientTxnId',
			amount: 'amount',
			event: ['sabPaisaRespCode', 'status'],
			pay_id: 'txnId',
		},
		SCALAPAY_NONSEAMLESS: {
			trans_id: ['data.merchantReference', 'merchantReference'],
			event: ['data.status', 'status', 'data.paymentState', 'paymentState'],
			pay_id: ['data.token', 'token'],
		},
		SCALAPAY_SEAMLESS: {
			trans_id: ['data.merchantReference', 'merchantReference'],
			event: ['data.status', 'status', 'data.paymentState', 'paymentState'],
			pay_id: ['data.token', 'token'],
		},
		SEZZLE_NONSEAMLESS: {
			trans_id: ['order.reference_id', 'payload.reference_id', 'reference_id'],
			event: [
				'order.status.name',
				'order.status',
				'payload.status.name',
				'payload.status',
				'status.name',
				'status',
				'order.checkout.status',
				'checkout.status',
				'event',
				'type',
			],
			pay_id: ['order.uuid', 'payload.uuid', 'uuid'],
		},
		SEZZLE_SEAMLESS: {
			trans_id: ['order.reference_id', 'payload.reference_id', 'reference_id'],
			event: [
				'order.status.name',
				'order.status',
				'order.checkout.status',
				'payload.status',
				'status.name',
				'status',
				'checkout.status',
				'event',
				'type',
			],
			pay_id: ['order.uuid', 'payload.uuid', 'uuid'],
		},
		SMARTPAY_NONSEAMLESS: {
			trans_id: 'order_id',
			event: ['status', 'result'],
			pay_id: ['transaction_id', 'payment_id'],
		},
		SPAYLATER_NONSEAMLESS: {
			trans_id: ['data.reference_id', 'reference_id'],
			event: ['data.status', 'status', 'data.event', 'event'],
			pay_id: ['data.transaction_id', 'transaction_id', 'data.payment_id', 'payment_id'],
		},
		SPAYLATER_SEAMLESS: {
			trans_id: ['data.reference_id', 'reference_id'],
			event: ['data.status', 'status', 'data.event', 'event'],
			pay_id: ['data.transaction_id', 'transaction_id', 'data.payment_id', 'payment_id'],
		},
		SPREEDLY_NONSEAMLESS: {
			trans_id: ['transaction.order_id', 'order_id'],
			event: ['transaction.state', 'state'],
			pay_id: ['transaction.token', 'token'],
		},
		SPREEDLY_SEAMLESS: {
			trans_id: ['transaction.order_id', 'order_id'],
			event: ['transaction.state', 'state'],
			pay_id: ['transaction.token', 'token'],
		},
		SQUARE_NONSEAMLESS: {
			trans_id: 'data.object.payment.order_id',
			event: 'data.object.payment.status',
			pay_id: 'data.object.payment.id',
		},
		STAX_NONSEAMLESS: {
			trans_id: ['invoice.meta.reference', 'meta.reference', 'invoice.id', 'id'],
			event: ['invoice.status', 'status'],
			pay_id: ['invoice.id', 'id'],
		},
		STRIPE_NONSEAMLESS: {
			trans_id: ['data.object.metadata.trans_id', 'data.object.client_reference_id'],
			event: ['type', 'data.object.status'],
			pay_id: ['data.object.payment_intent', 'data.object.id'],
		},
		STRIPE_SEAMLESS: {
			trans_id: 'data.object.metadata.trans_id',
			event: ['type', 'data.object.status'],
			pay_id: ['data.object.payment_intent', 'data.object.id'],
		},
		TABBY_NONSEAMLESS: {
			trans_id: ['payment.order.reference_id', 'order.reference_id'],
			event: ['payment.status', 'status'],
			pay_id: ['payment.id', 'id'],
		},
		TABBY_SEAMLESS: {
			trans_id: ['payment.order.reference_id', 'order.reference_id'],
			event: ['payment.status', 'status'],
			pay_id: ['payment.id', 'id'],
		},
		TAMARA_NONSEAMLESS: {
			trans_id: ['data.order_reference_id', 'order_reference_id'],
			event: ['data.order_status', 'order_status', 'data.status', 'status', 'event_type'],
			pay_id: ['data.order_id', 'order_id'],
		},
		TAMARA_SEAMLESS: {
			trans_id: ['data.order_reference_id', 'order_reference_id'],
			event: ['data.order_status', 'order_status', 'data.status', 'status', 'event_type'],
			pay_id: ['data.order_id', 'order_id'],
		},
		// NOT MAPPED — THEMAP_NONSEAMLESS: STUB: returns 'not implemented', reads nothing. parseWebhookData therefore
		// cannot resolve trans_id and this route 400s until the payload is decoded or the order is found by another
		// key.

		THEMAP_SEAMLESS: {
			trans_id: 'OriginalOrderId',
			amount: 'Amount',
			event: 'State',
			pay_id: 'RRN',
		},
		// TUMA_NONSEAMLESS: matched against temp_order_id.
		TUMA_NONSEAMLESS: {
			trans_id: ['data.reference', 'data.transaction_id', 'data.id', 'reference', 'transaction_id', 'id'],
			event: ['data.status', 'status'],
			pay_id: ['data.transaction_id', 'data.mpesa_receipt', 'transaction_id', 'mpesa_receipt'],
		},
		UNLIMIT_NONSEAMLESS: {
			trans_id: 'merchant_order.id',
			event: 'payment_data.status',
			pay_id: 'payment_data.id',
		},
		UNLIMIT_SEAMLESS: {
			trans_id: 'merchant_order.id',
			event: 'payment_data.status',
			pay_id: 'payment_data.id',
		},
		VALU_NONSEAMLESS: {
			trans_id: ['payment.merchantReference', 'merchantReference'],
			event: ['payment.status', 'status'],
			pay_id: ['payment.paymentId', 'paymentId'],
		},
		VALU_SEAMLESS: {
			trans_id: ['payment.merchantReference', 'merchantReference'],
			event: ['payment.status', 'status'],
			pay_id: ['payment.paymentId', 'paymentId'],
		},
		// VNPAY_NONSEAMLESS: legacy-style return; vnp_TxnRef = temp_order_id.
		VNPAY_NONSEAMLESS: {
			trans_id: 'vnp_TxnRef',
			event: ['vnp_ResponseCode', 'vnp_TransactionStatus'],
			pay_id: 'vnp_TransactionNo',
		},
		// VTCPAY_NONSEAMLESS: field names UNVERIFIED per source.
		VTCPAY_NONSEAMLESS: {
			trans_id: 'reference_number',
			event: ['status', 'status_code', 'result_code', 'payment_status'],
			pay_id: ['trans_ref_no', 'transaction_id'],
		},
		WORLDPAY_NONSEAMLESS: {
			trans_id: ['eventDetails.transactionReference', 'transactionReference'],
			event: ['eventDetails.type', 'lastEvent', 'type'],
			pay_id: 'eventId',
		},
		WORLDPAY_SEAMLESS: {
			trans_id: ['eventDetails.transactionReference', 'transactionReference'],
			event: ['eventDetails.type', 'lastEvent', 'type'],
			pay_id: 'eventId',
		},
		// ZALOPAY_NONSEAMLESS: ZaloPay posts data as a JSON STRING; dot-paths only resolve if object.
		ZALOPAY_NONSEAMLESS: {
			trans_id: 'data.app_trans_id',
			event: ['data.status', 'data.return_code'],
			pay_id: 'data.zp_trans_id',
		},
		// ZIINA_NONSEAMLESS: WARNING ref is Ziina's own intent id, not a merchant ref.
		ZIINA_NONSEAMLESS: {
			trans_id: ['data.object.id', 'data.id', 'id'],
			event: ['data.object.status', 'data.status', 'status'],
			pay_id: ['data.object.id', 'data.id', 'id'],
		},
		ZIP_NONSEAMLESS: {
			trans_id: ['charge.reference', 'data.reference', 'reference'],
			event: ['charge.state', 'data.state', 'state', 'charge.status', 'data.status', 'status'],
			pay_id: ['charge.id', 'data.id', 'id', 'charge_id'],
		},
		ZIP_SEAMLESS: {
			trans_id: ['charge.reference', 'data.reference', 'reference'],
			event: ['charge.state', 'data.state', 'state', 'charge.status', 'data.status', 'status'],
			pay_id: ['charge.id', 'data.id', 'id', 'charge_id'],
		},
		// Add more acquirer mappings as needed
	};

	// Get the mapping configuration for the acquirer
	const mapping = acquirerMappings[acquirerName.toUpperCase()];

	if (!mapping) {
		console.warn(`No webhook mapping found for acquirer: ${acquirerName}`);
		return {
			success: false,
			error: `Unsupported acquirer: ${acquirerName}`,
			rawData: webhookData,
		};
	}

	// Extract data using the mapping
	const extractedData = {};

	for (const [key, paths] of Object.entries(mapping)) {
		// Handle both single path (string) and multiple paths (array)
		if (Array.isArray(paths)) {
			extractedData[key] = getNestedValueFromPaths(webhookData, paths);
		} else {
			extractedData[key] = getNestedValue(webhookData, paths);
		}
	}

	return {
		success: true,
		acquirer: acquirerName.toUpperCase(),
		data: extractedData,
		rawData: webhookData,
	};
}

/**
 * Helper function to get nested object values from multiple possible paths
 * @param {object} obj - The object to search in
 * @param {array} paths - Array of dot notation paths to try
 * @returns {any} The first non-null value found or null if none found
 */
function getNestedValueFromPaths(obj, paths) {
	if (!obj || !Array.isArray(paths)) return null;

	for (const path of paths) {
		const value = getNestedValue(obj, path);
		if (value !== null && value !== undefined) {
			return value;
		}
	}

	console.warn(`No valid value found in any of the paths: ${paths.join(', ')}`);
	return null;
}

/**
 * Helper function to get nested object values using dot notation
 * @param {object} obj - The object to search in
 * @param {string} path - Dot notation path (e.g., 'content.order.orderId')
 * @returns {any} The value at the specified path or null if not found
 */
function getNestedValue(obj, path) {
	if (!obj || !path) return null;

	try {
		return path.split('.').reduce((current, key) => {
			return current && current[key] !== undefined ? current[key] : null;
		}, obj);
	} catch (error) {
		console.warn(`Error accessing path '${path}' in webhook data:`, error);
		return null;
	}
}

/**
 * Validate if the extracted webhook data contains required fields
 * @param {object} extractedData - The extracted webhook data
 * @param {array} requiredFields - Array of required field names
 * @returns {object} Validation result
 */
function validateWebhookData(extractedData, requiredFields = ['order_id', 'status']) {
	const missingFields = [];

	for (const field of requiredFields) {
		if (!extractedData.data || extractedData.data[field] === null || extractedData.data[field] === undefined) {
			//NOSONAR
			if (extractedData.data.transRefId) {
				continue; // If transRefId is present, we can consider the webhook valid even if order_id is missing (specific to seamless transactions)
			}
			missingFields.push(field);
		}
	}

	return {
		isValid: missingFields.length === 0,
		missingFields,
		data: extractedData,
	};
}

/**
 * Main webhook parser function that combines parsing and validation
 * @param {string} acquirerName - The name of the acquirer
 * @param {object} webhookData - Raw webhook data from the acquirer
 * @param {array} requiredFields - Array of required field names (optional)
 * @returns {object} Parsed and validated webhook data
 */
function parseAndValidateWebhookData(acquirerName, webhookData, requiredFields) {
	const parsed = parseWebhookData(acquirerName, webhookData);

	if (!parsed.success) {
		return parsed;
	}

	const validation = validateWebhookData(parsed, requiredFields);

	return {
		...parsed,
		isValid: validation.isValid,
		missingFields: validation.missingFields,
	};
}

module.exports = {
	parseWebhookData,
	parseAndValidateWebhookData,
	validateWebhookData,
	getNestedValue,
};
