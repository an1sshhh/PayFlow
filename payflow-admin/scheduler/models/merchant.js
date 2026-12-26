const mongoose = require('mongoose');

const serviceDetailsSchema = new mongoose.Schema({
	selected: { type: Boolean, default: false },
	fixedfees: { type: Number, default: 0 },
	gst: { type: Number, default: 0 },
	above: { type: Number, default: 0 },
	abovecharge: { type: Number, default: 0 },
	abovetype: { type: String, default: 'percent' },
	below: { type: Number, default: 0 },
	belowcharge: { type: Number, default: 0 },
	belowtype: { type: String, default: 'percent' },
});

const credentialSchema = new mongoose.Schema({
	client_id: { type: String },
	client_secret: { type: String },
	url: { type: String },
	redirection_url: { type: String },
	YOUR_API_LOGIN_ID: { type: String },
	YOUR_TRANSACTION_KEY: { type: String },
	CLIENT_KEY: { type: String },
	'API Endpoint': { type: String },
	API_URL: { type: String },
	FORM_JS_URL: { type: String },
});

const acquirerSchema = new mongoose.Schema({
	name: { type: String, required: true }, // Acquirer ID
	proprity: { type: Number, required: true }, // Priority of the acquirer
	round: { type: Number, required: true }, // Round number
	value: { type: String, required: true }, // Value (e.g., 'A')
	identifier: { type: String, required: true }, // Identifier (e.g., 'Wallet Curacao')
	credential: { type: credentialSchema, required: true }, // Credential details
	status: { type: Boolean, required: true }, // Status of the acquirer
});

const merchantSchema = new mongoose.Schema(
	{
		mid: {
			type: String,
			required: true,
			max: 100,
			unique: true,
		},
		name: { type: String, required: true },
		email: { type: String },
		website: { type: String },
		address: { type: String },
		contact: { type: String },
		business_type: { type: String },
		basecurrency: { type: String },
		kyc: { type: Object },
		password: { type: String },
		isroundrobin: { type: Boolean },
		acquirers: { type: [acquirerSchema] },
		services: {
			creditcards: { type: serviceDetailsSchema, default: () => ({}) },
			debitcards: { type: serviceDetailsSchema, default: () => ({}) },
			upis: { type: serviceDetailsSchema, default: () => ({}) },
			wallets: { type: serviceDetailsSchema, default: () => ({}) },
			banks: { type: serviceDetailsSchema, default: () => ({}) },
		},
		tdr: { type: Object },
		tax: { type: Object },
		prefix: { type: String },
		setupcost: { type: String, default: '0' },
		maintenance_cost: { type: String, default: '0' },
		rolling_reserve: { type: String, default: '0' },
		rolling_reserve_type: { type: String, default: 'percent' },
		rolling_reserve_days: { type: Number, default: 30 },
		refund_fees: { type: Number, default: 0 },
		chargeback_fees: { type: Number, default: 0 },
		settlement_cycle: { type: Number, default: 1 },
		week_start: { type: String, default: 'Mon' },
		week_days: { type: Number, default: 5 },
		status: { type: String },
		allow_payout: { type: Boolean },
		allow_payin: { type: Boolean },
		payout_services: { type: Object },
		rules: { type: mongoose.Schema.Types.Mixed },
		merchant_logo: {
			data: Buffer,
			contentType: String,
		},
		payout_acquirers: { type: Object },
		is_random_customer: { type: String },
		transfer_balance: { type: String, default: '0' },
		reseller_id: { type: String },
		is_surcharge_on: { type: String },
		surcharge_percentfees: { type: Number, default: 0 },
		surcharge_fixedfees: { type: Number, default: 0 },
		webhook: [{ method: String, url: String, headers: String, tid: String, api_key: String }],
		is_qr_code: { type: Boolean },
		qr_mapping_name: { type: String },
		qr_mapping_code: { type: String },
		template: { type: String },
		email_trigger: { type: Boolean },
		qr_code_round_robin: { type: Number },
		qr_mapping: { type: Object },
		allow_international_pay: { type: Boolean },
		settelement_currency: { type: String },
		allowed_currencies: { type: Object },
		is_bank_transfer: { type: Boolean },
		bank_transfer_details: { type: Object },
		min_bank_transfer_amt: { type: Number, default: '0' },
		bank_transfer_round_robin: { type: Number },
		whitelabel_id: { type: String },
		active_acq_round_robin: { type: Number },
		monitoring: { type: Object },
		allow_acq_mail: {
			type: String,
			enum: ['none', 'manual', 'auto', 'both'],
			default: 'none',
		},
		is_subscription: { type: Boolean },
		webhook_header: {
			type: String,
		},
		client_public_rsa: {
			type: String,
		},
		client_private_rsa: {
			type: String,
		},
		payflow_public_rsa: {
			type: String,
		},
		payflow_private_rsa: {
			type: String,
		},
		// aes_key: {
		//     type: String
		// },
		aes_salt: {
			type: String,
		},
		card_tokenization: {
			type: Boolean,
			default: false,
		},
		save_card_html: {
			type: String,
		},
		card_token_payment_html: {
			type: String,
		},
		timezone: { type: String, default: 'Asia/Kolkata' },
		oauth2_config: {
			type: Object,
		},
		balance_api: {
			type: String,
		},
		balance_api_headers: {
			type: String,
		},
		balance_api_body: {
			type: Object,
		},
		reedem_api: {
			type: String,
		},
		reedem_api_headers: {
			type: String,
		},
		reedem_api_body: {
			type: Object,
		},
		cancel_reedem_api: {
			type: String,
		},
		cancel_reedem_api_headers: {
			type: String,
		},
		cancel_reedem_api_body: {
			type: Object,
		},
		token_api: {
			type: String,
		},
		token_storage: { type: String },
		token_updatedAt: { type: Date },
		token_expiresAt: { type: Date, index: true },
		points_multiplier: {
			type: Number,
		},
		dummyCardNo: { type: String, default: '' },
		session_timeout: { type: Number, default: 15 }, // in minutes
		VacUrl: { type: String },
		VacMerchId: { type: String },
		VacKeyId: { type: String },
		VacPrivateKey: { type: String },
		VacPublicKey: { type: String },
		WEBHOOK_DEC_KEY: { type: String },
		WEBHOOK_SECRET: { type: String },
		enable_hash_validation: { type: Boolean },
		hash_secret: { type: String },
		hash_payload: { type: String },
        send_custom_webhook:{
            type:Boolean,
            default:false
        },
		txn_email_notifications: {
        	enabled:          { type: Boolean,  default: false },
        	recipients:       { type: [{
            	email:    { type: String, required: true },
            	statuses: { type: [String], default: [] }
        	}], default: [] },
        	max_retries:      { type: Number,   default: 3     },
        	last_update_time: { type: Number,   default: 0     },
    	},
		eod_report_recipients: { type: [String], default: [] },
	},
	{ timestamps: true }
);

// Optimized indexes for merchant queries
// 1. Authentication: mid + password + status (validateMerchant middleware)
// Authentication index: do not index sensitive `password` field; index mid+status for lookup
merchantSchema.index({ mid: 1, status: 1 });

// 2. Primary lookup by mid
merchantSchema.index({ mid: 1 }, { unique: true });

// 3. Token expiration for cleanup jobs
merchantSchema.index({ token_expiresAt: 1 });

// 4. Status filtering
merchantSchema.index({ status: 1 });

// 5. Reseller/Whitelabel relationships
merchantSchema.index({ reseller_id: 1 });
merchantSchema.index({ whitelabel_id: 1 });

module.exports = mongoose.model('merchant', merchantSchema);
