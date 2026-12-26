const mongoose = require("mongoose");


const merchantSchema = new mongoose.Schema({
    mid: {
        type: String,
        max: 100,
        unique: true
    },
    name: {
        type: String,
        required: true
    },
    rid: {
        type: String
    },
    email: {
        type: String
    },
    website: {
        type: String
    },
    merchant_logo: {
        data: Buffer,
        contentType: String,
    },
    address: {
        type: String
    },
    contact: {
        type: String
    },
    business_type: {
        type: String
    },
    basecurrency: {
        type: String
    },
    kyc: {
        type: Object
    },
    password: {
        type: String
    },
    payment_logic: {
        type: String
    },
    roundrobin: {
        type: Number
    },
    redirection_url: {
        type: String
    },
    acquirers: {
        type: Object
    },
    acquirerservices: {
        type: Object
    },
    payout_acquirers: {
        type: Object
    },
    payout_acquirerservices: {
        type: Object
    },
    services: {
        type: Object
    },
    allow_payin: {
        type: Boolean
    },
    allow_payout: {
        type: Boolean
    },
    payout_services: {
        type: Object
    },
    tdr: {
        type: Object
    },
    prefix: {
        type: String
    },
    tax: {
        type: Object
    },
    setupcost: {
        type: String,
        default: 0
    },
    maintenance_cost: {
        type: String,
        default: 0
    },
    rolling_reserve: {
        type: String,
        default: 0
    },
    rolling_reserve_type: {
        type: String,
        default: 'percent'
    },
    rolling_reserve_days: {
        type: Number,
        default: 30
    },
    refund_fees: {
        type: Number,
        default: 0
    },
    chargeback_fees: {
        type: Number,
        default: 0
    },
    settlement_cycle: {
        type: Number,
        default: 1
    },
    payout_settlement_cycle: {
        type: Number,
        default: 1
    },
    week_start: {
        type: String,
        default: 'Mon'
    },
    week_days: {
        type: Number,
        default: 5
    },
    status: {
        type: String
    },
    velocityMappings: {
        type: Object
    },
    rules: {
        type: Object
    },
    is_random_customer: {
        type: String
    },
    transfer_balance: {
        type: String,
        default: 0
    },
    reseller_id: {
        type: String
    },
    is_surcharge_on: {
        type: String
    },
    surcharge_percentfees: {
        type: String
    },
    surcharge_fixedfees: {
        type: String
    },
    webhook: {
        method: String,
        url: String,
    },
    webhook_payout: {
        method: String,
        url: String,
    },
    more_contact: {
        type: Object
    },
    is_qr_code: {
        type: Boolean
    },
    is_subscription: {
        type: Boolean
    },
    qr_mapping_name: {
        type: String
    },
    qr_mapping_code: {
        type: String
    },
    template: {
        type: String
    },
    email_trigger: {
        type: Boolean
    },
    qr_mapping: {
        type: Object
    },
    allow_international_pay: {
        type: Boolean
    },
    settelement_currency: {
        type: String
    },
    allowed_currencies: {
        type: Object
    },
    is_bank_transfer: {
        type: Boolean
    },
    bank_transfer_details: {
        type: Object
    },
    min_bank_transfer_amt: {
        type: String,
        default: 0
    },
    whitelabel_id: {
        type: String
    },
    monitoring: {
        type: Object
    },
    allow_acq_mail: {
        type: String,
        enum: ['none', 'manual', 'auto', 'both'],
        default: 'none'
    }
}, {
    timestamps: true
});


module.exports = mongoose.model("merchant", merchantSchema);