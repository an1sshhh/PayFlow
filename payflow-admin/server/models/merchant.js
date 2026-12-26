const mongoose = require("mongoose");
const { adminLogsPlugin } = require("../middleware/audit");
const { encryptAsync, decryptAsync } = require("../services/crypto");
const { FIELD: STATUS_CHECK_FLAG, stripFlagFromUpdate } = require("../utils/status-check-flag");

const merchantSchema = new mongoose.Schema({
    mid: { type: String, max: 100, unique: true },
    name: { type: String, required: true },
    rid: { type: String },
    email: { type: String },
    website: { type: String },
    merchant_logo: {
        data: Buffer,
        contentType: String,
    },
    address: { type: String },
    contact: { type: String },
    business_type: { type: String },
    basecurrency: { type: String },
    kyc: { type: Object },
    password: { type: String },
    payment_logic: { type: String },
    roundrobin: { type: Number },
    redirection_url: { type: String },
    acquirers: { type: Object },
    acquirerservices: { type: Object },
    payout_acquirers: { type: Object },
    payout_acquirerservices: { type: Object },
    services: { type: Object },
    allow_payin: { type: Boolean },
    allow_payout: { type: Boolean },
    payout_services: { type: Object },
    payout_velocityMappings: { type: Object },
    payout_monitoring: { type: Object },
    tdr: { type: Object },
    prefix: { type: String },
    tax: { type: Object },
    setupcost: { type: String, default: 0 },
    maintenance_cost: { type: String, default: 0 },
    rolling_reserve: { type: String, default: 0 },
    rolling_reserve_type: { type: String, default: 'percent' },
    rolling_reserve_days: { type: Number, default: 30 },
    refund_fees: { type: Number, default: 0 },
    chargeback_fees: { type: Number, default: 0 },
    settlement_cycle: { type: Number, default: 1 },
    payout_settlement_cycle: { type: Number, default: 1 },
    week_start: { type: String, default: 'Mon' },
    week_days: { type: Number, default: 5 },
    status: { type: String },
    velocityMappings: { type: Object },
    rules: { type: Object },
    postPay: { type: Boolean, default: false },
    is_random_customer: { type: String },
    transfer_balance: { type: String, default: 0 },
    reseller_id: { type: String },
    is_surcharge_on: { type: String },
    surcharge_percentfees: { type: String },
    surcharge_fixedfees: { type: String },
    webhook: [{ method: String, url: String, headers: String, tid: String, api_key: String }],
    webhook_payout: { method: String, url: String },
    // Pay-Out specific settings (mirrors the Pay-In fields above)
    payout_setupcost: { type: String, default: 0 },
    payout_maintenance_cost: { type: String, default: 0 },
    payout_rolling_reserve: { type: String, default: 0 },
    payout_rolling_reserve_days: { type: Number, default: 30 },
    payout_refund_fees: { type: Number, default: 0 },
    payout_chargeback_fees: { type: Number, default: 0 },
    payout_min_bank_transfer_amt: { type: String, default: 0 },
    payout_is_surcharge_on: { type: String },
    payout_surcharge_percentfees: { type: String },
    payout_surcharge_fixedfees: { type: String },
    payout_webhook_header: { type: String },
    payout_prefix: { type: String },
    payout_template: { type: String },
    payout_is_random_customer: { type: String },
    payout_email_trigger: { type: Boolean },
    payout_allow_acq_mail: {
        type: String,
        enum: ['none', 'manual', 'auto', 'both'],
        default: 'none'
    },
    payout_client_public_rsa: { type: String },
    payout_client_private_rsa: { type: String },
    payout_payflow_public_rsa: { type: String },
    payout_payflow_private_rsa: { type: String },
    payout_rsa_public_key: { type: String },
    payout_rsa_private_key: { type: String },
    payout_aes_salt: { type: String },
    payout_hash_secret: { type: String },
    payout_hash_payload: { type: String },
    payout_is_hash_enabled: { type: Boolean, default: false },
    payout_showHeaders: { type: Boolean, default: false },
    payout_request_headers: { type: String, default: '' },
    payout_response_headers: { type: String, default: '' },
    payout_save_card_html: { type: String },
    payout_card_token_payment_html: { type: String },
    payout_oauth2_config: { type: Object },
    payout_balance_api: { type: String },
    payout_balance_api_headers: { type: String },
    payout_balance_api_body: { type: Object },
    payout_reedem_api: { type: String },
    payout_reedem_api_headers: { type: String },
    payout_reedem_api_body: { type: Object },
    payout_cancel_reedem_api: { type: String },
    payout_cancel_reedem_api_headers: { type: String },
    payout_cancel_reedem_api_body: { type: Object },
    payout_token_api: { type: String },
    payout_points_multiplier: { type: Number },
    payout_dummyCardNo: { type: String, default: '' },
    WEBHOOK_DEC_KEY: { type: String },
    WEBHOOK_SECRET: { type: String },
    more_contact: { type: Object },
    is_qr_code: { type: Boolean },
    is_subscription: { type: Boolean },
    qr_mapping_name: { type: String },
    qr_mapping_code: { type: String },
    template: { type: String },
    email_trigger: { type: Boolean },
    qr_mapping: { type: Object },
    allow_international_pay: { type: Boolean },
    settelement_currency: { type: String },
    allowed_currencies: { type: Object },
    is_bank_transfer: { type: Boolean },
    bank_transfer_details: { type: Object },
    min_bank_transfer_amt: { type: String, default: 0 },
    whitelabel_id: { type: String },
    enable_file_encryption: { type: Boolean, default: false },
    encryption_password: { type: String },
    monitoring: { type: Object },
    allow_acq_mail: {
        type: String,
        enum: ['none', 'manual', 'auto', 'both'],
        default: 'none'
    },
    webhook_header: { type: String },
    client_public_rsa: { type: String },
    client_private_rsa: { type: String },
    payflow_public_rsa: { type: String },
    payflow_private_rsa: { type: String },
    aes_salt: { type: String },
    hash_secret: { type: String },
    hash_payload: { type: String },
    custom_report_hash_payload: { type: String },
    enable_custom_report_hash: { type: Boolean, default: false },
    enable_hash_validation: { type: Boolean, default: false },
    hash_tokenization: { type: Boolean, default: false },
    hash_passkey: { type: Boolean, default: false },
    hash_direct: { type: Boolean, default: false },
    hash_card_tokenization_direct: { type: Boolean, default: false },
    card_tokenization: { type: Boolean, default: false },
    timezone: { type: String, default: 'Asia/Kolkata' },
    domain_name: { type: String, default: '' },
    offer_api_trigger: { type: Boolean },
    showHeaders: { type: Boolean, default: false },
    request_headers: { type: String, default: '' },
    response_headers: { type: String, default: '' },
    save_card_html: {
        type: String
    },
    card_token_payment_html: {
        type: String
    },
    oauth2_config: {
        type: Object
    },
    balance_api: {
        type: String
    },
    balance_api_headers: {
        type: String
    },
    balance_api_body: {
        type: Object
    },
    reedem_api: {
        type: String
    },
    reedem_api_headers: {
        type: String
    },
    reedem_api_body: {
        type: Object
    },
    cancel_reedem_api: {
        type: String
    },
    cancel_reedem_api_headers: {
        type: String
    },
    cancel_reedem_api_body: {
        type: Object
    },
    token_api: {
        type: String
    },
    points_multiplier: {
        type: Number
    },
    dummyCardNo: { type: String, default: '' },
    session_timeout: { type: Number, default: 15 }, // in minutes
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
    sftp_config: {
        // SFTP Primary (for encrypted report upload)
        sftp_primary: {
            enabled:     { type: Boolean, default: false },
            host:        { type: String, default: '' },
            port:        { type: Number, default: 22 },
            username:    { type: String, default: '' },
            password:    { type: String, default: '' },
            remote_path: { type: String, default: '/' }
        },
        // SFTP Secondary (for unencrypted/masked report)
        sftp_secondary: {
            enabled:     { type: Boolean, default: false },
            host:        { type: String, default: '' },
            port:        { type: Number, default: 22 },
            username:    { type: String, default: '' },
            password:    { type: String, default: '' },
            remote_path: { type: String, default: '/' }
        },
        // PGP Encryption
        pgp_encryption: {
            enabled:        { type: Boolean, default: false },
            public_key:     { type: String, default: '' },
            environment:    { type: String, default: 'SIT' },
            passphrase:     { type: String, default: '' }
        },
        // Report settings
        report_password:   { type: String, default: '' },
        liability_id:      { type: String, default: '' },
        report_format:     { type: String, default: 'csv' },
        enable_masking:    { type: Boolean, default: true },
        // AES key for card decryption
        aes_key:           { type: String, default: '' },
        // Refund report email recipients (for refund/SFTP report emails)
        refund_report_recipients: { type: [{ id: { type: String }, email: { type: String } }], default: [] }
    },
    VacUrl: { type: String },
    VacMerchId: { type: String },
    VacKeyId: { type: String },
    VacPrivateKey: { type: String },
    VacPublicKey: { type: String },
    APPLE_PAY_MERCHANT_ID: { type: String },
    // Card token expiry, stored in SECONDS. Defaults to 1800 (30 minutes).
    'Save Card Exp': { type: Number, default: 1800 },
    allow_refund: { type: Boolean, default: true },
    allow_merchant_refund: { type: Boolean, default: false },
    merchant_hash: { type: String, default: '' },        // PGP Decryption Configuration
    pgpDecryption: {
        enabled: { type: Boolean, default: false },
        // Scheduler Configuration
        schedulerName: { type: String, default: 'PGP Decryption Scheduler' },
        cronExpression: { type: String, default: '0 * * * *' },
        retryCount: { type: Number, default: 3, min: 0, max: 10 },
        filePattern: { type: String, default: '*.gpg' },
        // PGP Keys
        privateKey: { type: String, default: '' },
        passphrase: { type: String, default: '' },
        // Source SFTP (Encrypted files)
        sourceSftp: {
            enabled:     { type: Boolean, default: false },
            host: { type: String, default: '' },
            port: { type: Number, default: 22 },
            username: { type: String, default: '' },
            password: { type: String, default: '' },
            remotePath: { type: String, default: '' }
        },
        // Destination SFTP (Decrypted files)
        destinationSftp: {
            enabled:     { type: Boolean, default: false },
            host: { type: String, default: '' },
            port: { type: Number, default: 22 },
            username: { type: String, default: '' },
            password: { type: String, default: '' },
            remotePath: { type: String, default: '' }
        },
        // PGP Decryption (per-environment decryption settings)
        pgpDecryption: {
            enabled:     { type: Boolean, default: false },
            environment: { type: String, default: 'SIT' },
            passphrase:  { type: String, default: '' },
            publicKey:   { type: String, default: '' }
        },
        // Execution Statistics
        lastExecutionTime: { type: Date, default: null },
        lastExecutionStatus: { type: String, enum: ['success', 'failed', 'running', 'pending', null], default: null },
        lastExecutionMessage: { type: String, default: null },
        totalExecutions: { type: Number, default: 0 },
        successfulExecutions: { type: Number, default: 0 },
        failedExecutions: { type: Number, default: 0 },
        nextScheduledExecution: { type: Date, default: null }
    },
    ga4Tags: [{
        uuid: { type: String, required: true },
        name: { type: String, required: true, maxlength: 50 },
        tag: { type: String, required: true, maxlength: 30 },
        isActive: { type: Boolean, default: true },
        parameters: [{
            uuid: { type: String, required: true },
            name: { type: String, required: true, maxlength: 100 },
            parameter: { type: String, required: true, maxlength: 500 },
            event: { type: String, required: true, maxlength: 100 },
            isActive: { type: Boolean, default: true }
        }]
    }],
    use_new_bin_config: { type: Boolean, default: false },
    mask_status_response: { type: Boolean, default: false },
    enable_seamless: { type: Boolean, default: false },
    use_token_config: { type: Boolean, default: true },
    scenario_1: { type: Boolean, default: false },
    scenario_2: { type: Boolean, default: false },
    max_token_limit: { type: Number, default: 0 },
    is_step_direct: { type: Boolean, default: false },
    // Internal and temporary: lets this merchant's transactions be status-checked beyond
    // STATUS_CHECK_LIMIT. The status API honours only a stored boolean true; a missing field means off.
    // Written only by the dedicated endpoint (see utils/status-check-flag.js).
    skip_status_check_rate_limit: { type: Boolean, default: false },
}, { timestamps: true });

// Card numbers are encrypted with Cryptr (100k-iteration PBKDF2 per value). The
// async variants run that on the libuv thread pool, so a merchant with many
// restricted cards no longer blocks the event loop for every other request.
merchantSchema.pre('findOneAndUpdate', async function () {
    if (this._update && this._update.monitoring && this._update.monitoring.restrictcard) {
        let cardData = this._update.monitoring.restrictcard;
        await Promise.all(cardData.map(async obj => {
            let value = obj.value.toString();
            // Encrypt the card number
            if (value) {
                obj.value = await encryptAsync(value);
            }
        }));
    }
});

// monitoring.restrictterminalrefund (Velocity & Monitoring → Block Terminal Refund) is owned by
// its own endpoint (merchant_controller.setTerminalRefundBlock), which changes one entry at a
// time on the rule's own path. Every other velocity rule is saved by sending the WHOLE
// monitoring object back through a generic update, which would otherwise:
//   - wipe the rule when the sender could not see it (it is redacted for admins without
//     Merchant List access, e.g. a BIN Configuration-only role),
//   - drop a block made after the sender loaded the page, and
//   - let any caller of the generic endpoint block/unblock terminals without the Edit permission.
// So a whole-monitoring write always keeps what is stored, whatever the request carried.
const TERMINAL_REFUND_RULE = 'restrictterminalrefund';
async function keepStoredTerminalRefundRule() {
    const update = this.getUpdate();
    if (!update || Array.isArray(update)) return;
    const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);
    const targets = [update, update.$set].filter((u) => isObject(u) && isObject(u.monitoring));
    if (!targets.length) return;

    const current = await this.model
        .findOne(this.getFilter(), { [`monitoring.${TERMINAL_REFUND_RULE}`]: 1 })
        .lean();
    const stored = current?.monitoring?.[TERMINAL_REFUND_RULE];
    for (const target of targets) {
        if (Array.isArray(stored)) {
            target.monitoring[TERMINAL_REFUND_RULE] = stored;
        } else {
            delete target.monitoring[TERMINAL_REFUND_RULE];
        }
    }
}
merchantSchema.pre('findOneAndUpdate', keepStoredTerminalRefundRule);
merchantSchema.pre('updateOne', keepStoredTerminalRefundRule);

// Decrypt card numbers in place; legacy values that aren't encrypted are kept as is.
async function decryptRestrictCards(doc) {
    if (doc && doc.monitoring && doc.monitoring.restrictcard) {
        await Promise.all(doc.monitoring.restrictcard.map(async obj => {
            if (obj.value) {
                try {
                    obj.value = await decryptAsync(obj.value.toString());
                } catch (err) {
                    // Value might not be encrypted (legacy data), keep as is
                }
            }
        }));
    }
}

// Post hooks to decrypt card numbers when fetching
merchantSchema.post('findOne', async function (doc) {
    await decryptRestrictCards(doc);
});

merchantSchema.post('find', async function (docs) {
    if (docs && Array.isArray(docs)) {
        await Promise.all(docs.map(decryptRestrictCards));
    }
});

merchantSchema.post('findOneAndUpdate', async function (doc) {
    await decryptRestrictCards(doc);
});

// skip_status_check_rate_limit is owned by its dedicated endpoint (utils/status-check-flag.js).
// The generic writers send back a whole merchant loaded earlier, so they must never change it:
// drop it from their updates, and from a document save, so the stored value stays as it is.
function keepStoredStatusCheckFlag() {
    stripFlagFromUpdate(this.getUpdate());
}
merchantSchema.pre('findOneAndUpdate', keepStoredStatusCheckFlag);
merchantSchema.pre('updateOne', keepStoredStatusCheckFlag);
merchantSchema.pre('updateMany', keepStoredStatusCheckFlag);
merchantSchema.pre('save', function () {
    if (this.isNew) {
        this.set(STATUS_CHECK_FLAG, false); // a new merchant always starts with the limit enforced
    } else if (this.isModified(STATUS_CHECK_FLAG)) {
        this.unmarkModified(STATUS_CHECK_FLAG);
    }
});

// The one writer. It goes to the driver directly so the hooks above (which exist to stop every
// other writer) do not apply, and it writes only the strict boolean it is given.
merchantSchema.statics.setSkipStatusCheckRateLimit = async function (id, enabled) {
    if (typeof enabled !== 'boolean') {
        throw new TypeError('skip_status_check_rate_limit must be a boolean');
    }
    const result = await this.collection.updateOne(
        { _id: new mongoose.Types.ObjectId(String(id)) },
        { $set: { [STATUS_CHECK_FLAG]: enabled, updatedAt: new Date() } }
    );
    return { matched: result.matchedCount > 0 };
};

merchantSchema.plugin(adminLogsPlugin);

module.exports = mongoose.model("merchant", merchantSchema);