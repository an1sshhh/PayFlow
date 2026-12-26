const { loadModel, loadAllowedModel } = require("../utils/modelLoader");
let mongoose = require('mongoose');
const { readUploadedFileBuffer, isValidImageSignature } = require('../utils/imageUpload');
const merchant_reset_password = require("../models/merchant_reset_password");
const { generateResetToken } = require("../services/resetToken");
const MERCHANT_SET_PASSWORD_LINK_TTL_MS = 10 * 60 * 60 * 1000; // matches the collection TTL index
const merchant = require("../models/merchant");
const refund = require("../models/refund_model");
const cards = require("../models/cards");
const upis = require("../models/upi");
const banks = require("../models/banks");
const wallets = require("../models/wallets");
const order_model = require("../models/order_model");
const merchant_registration = require("../models/merchant_registration");
const merchant_login = require("../models/merchant_login");
const terminal = require("../models/terminals");
const config = require("../config.js");
const axios = require('axios');
const AdminLogs = require("../models/adminLogs");

const uid = require('uid');
const base = require('./base.controller')
const whitelabel = require("../models/whitelabel");
const document = require('../models/document')
const approve_merchant_requests = require("../models/approve_merchant_requests");
const registration_documents = require('../models/registration_documents')
const workflow = require("../models/workflow");
const { createLegacyDecipher } = require('../utils/legacyCipher');
const crypto1 = require("../../server/services/crypto");
const keystore = require("../services/keystore")
const fs = require("fs")
const McpTool = require("../models/mcpTool");
const McpMerchantAccess = require("../models/mcpMerchantAccess");
const AdminLogsModel = require("../models/adminLogs");
const { validateMcpAccessPayload, parseExpectedUpdatedAt } = require("../utils/mcp-access-validator");
const { KEY_ID_PATTERN, generateMerchantKey, sealToken, openToken, parseExpectedKeyId } = require("../utils/mcp-key");
const { FIELD: STATUS_CHECK_FLAG } = require("../utils/status-check-flag");
const { listAllowedTools } = require("../utils/mcp-policy");
const { DEFAULT_TOKEN_NAME, validateTokenName, validateScopes, scopesToToolAccess } = require("../utils/mcp-token");



module.exports.merchant_config = async function (req, res) {
    if (req.params.id == undefined) {
        let outdata = await getconfig();
        let payout_data = await get_payoutconfig();
        res.send({
            config: outdata,
            payout_config: payout_data
        })
    } else {
        let merchantdata = await merchant.findById(req.params.id, {
            mid: 1,
            name: 1,
            email: 1,
            website: 1,
            address: 1,
            contact: 1,
            business_type: 1,
            basecurrency: 1,
            kyc: 1,
            password: 1,
            payment_logic: 1,
            roundrobin: 1,
            redirection_url: 1,
            acquirers: 1,
            acquirerservices: 1,
            payout_acquirers: 1,
            payout_acquirerservices: 1,
            services: 1,
            payout_services: 1,
            allow_payin: 1,
            allow_payout: 1,
            tdr: 1,
            prefix: 1,
            tax: 1,
            setupcost: 1,
            maintenance_cost: 1,
            rolling_reserve: 1,
            rolling_reserve_type: 1,
            rolling_reserve_days: 1,
            refund_fees: 1,
            chargeback_fees: 1,
            settlement_cycle: 1,
            payout_settlement_cycle: 1,
            week_start: 1,
            week_days: 1,
            status: 1,
            velocityMappings: 1,
            rules: 1,
            is_random_customer: 1,
            transfer_balance: 1,
            reseller_id: 1,
            is_surcharge_on: 1,
            surcharge_percentfees: 1,
            surcharge_fixedfees: 1,
            is_qr_code: 1,
            qr_mapping_name: 1,
            qr_mapping_code: 1,
            more_contact: 1,
            template: 1,
            email_trigger: 1,
            qr_mapping: 1,
            allow_international_pay: 1,
            settelement_currency: 1,
            allowed_currencies: 1,
            is_bank_transfer: 1,
            bank_transfer_details: 1,
            min_bank_transfer_amt: 1,
            whitelabel_id: 1,
            monitoring: 1,
            oauth2_config: 1,
            balance_api: 1,
            balance_api_headers: 1,
            reedem_api: 1,
            reedem_api_headers: 1,
            cancel_reedem_api: 1,
            cancel_reedem_api_headers: 1,
            token_api: 1,
            dummyCardNo: 1,
            session_timeout: 1,
            VacUrl: 1,
            VacMerchId: 1,
            VacKeyId: 1,
            VacPrivateKey: 1,
            VacPublicKey: 1,
            APPLE_PAY_MERCHANT_ID:1,
            'Save Card Exp': 1
        });
        if (merchantdata) {
            let outdata = await getconfig();
            let payout_data = await get_payoutconfig();



            if (merchantdata.services) {
                merchantdata.services = await updatedata(outdata, merchantdata.services, merchantdata.services)
            } else {
                merchantdata.services = await getconfig();
            }
            if (merchantdata.payout_services) {
                merchantdata.payout_services = await updatedata(payout_data, merchantdata.payout_services, merchantdata.payout_services)
            } else {
                merchantdata.payout_services = await get_payoutconfig();
            }

            res.send({

                data: merchantdata,
                platform_country: config.platform_country
            })
        } else {
            res.send({})
        }
    }
};


module.exports.basicDetails = async function (req, res) {
    try {

        if (!req.params.id) {
            return res.error("Merchant ID is required");
        }

        const merchantdata = await merchant.findById(req.params.id, {
            mid: 1,
            name: 1,
            email: 1,
            website: 1,
            address: 1,
            contact: 1,
            business_type: 1,
            basecurrency: 1,
            allow_payin: 1,
            allow_payout: 1,
            password: 1,
            status: 1,
            reseller_id: 1,
            settelement_currency: 1,
            whitelabel_id: 1,
            timezone: 1,
            domain_name: 1,
        });

        if (merchantdata) {
            return res.success({
                merchantdata,
                platform_country: config.platform_country
            }, "Merchant basic details retrieved successfully");
        } else {
            return res.error("Merchant not found", 404);
        }

    } catch (error) { //NOSONAR
        console.error("Error in basicDetails: ", error);
        return res.error("Internal server error while fetching merchant details", 500);
    }
};


module.exports.serviceDetails = async function (req, res) {
    try {

        const merchantdata = await merchant.findById(req.params.id, {
            allow_payin: 1,
            allow_payout: 1,
            services: 1,
            payout_services: 1,
            is_qr_code: 1,
            is_bank_transfer: 1,
            is_subscription: 1,
            card_tokenization: 1
        });


        if (merchantdata) {
            return res.success({ merchantdata, platform_country: config.platform_country });
        } else {
            return res.error("Merchant not found", 404);
        }
    } catch (error) { //NOSONAR
        console.error("Error in serviceDetails: ", error);
        return res.error("Internal server error while fetching service details", 500);
    }
};

module.exports.acquirerDetails = async function (req, res) {

    let merchantdata = await merchant.findById(req.params.id, {

        allow_payin: 1,
        allow_payout: 1,
        is_qr_code: 1,
        is_bank_transfer: 1,
        acquirers: 1,
        payout_acquirers: 1,
        qr_mapping: 1,
        bank_transfer_details: 1,
        allow_acq_mail: 1,
        acquirer_switch: 1


    });

    if (merchantdata) {

        res.send({
            data: merchantdata
        })
    } else {
        res.send({})
    }
};

module.exports.otherDetails = async function (req, res) {

    let merchantdata = await merchant.findById(req.params.id, {
        setupcost: 1,
        maintenance_cost: 1,
        rolling_reserve: 1,
        rolling_reserve_type: 1,
        prefix: 1,
        rolling_reserve_days: 1,
        refund_fees: 1,
        chargeback_fees: 1,
        settlement_cycle: 1,
        payout_settlement_cycle: 1,
        isroundrobin: 1,
        roundrobin: 1,
        is_random_customer: 1,
        transfer_balance: 1,
        template: 1,
        is_surcharge_on: 1,
        surcharge_percentfees: 1,
        surcharge_fixedfees: 1,
        email_trigger: 1,
        is_bank_transfer: 1,
        min_bank_transfer_amt: 1,
        more_contact: 1,
        allow_acq_mail: 1,
        acquirer_switch: 1,
        client_public_rsa: 1,
        client_private_rsa: 1,
        payflow_public_rsa: 1,
        payflow_private_rsa: 1,

        aes_salt: 1,
        webhook: 1,
        webhook_header: 1,
        request_headers: 1,
        response_headers: 1,
        showHeaders: 1,
        oauth2_config: 1,
        balance_api: 1,
        balance_api_headers: 1,
        balance_api_body: 1,
        reedem_api: 1,
        reedem_api_headers: 1,
        reedem_api_body: 1,
        cancel_reedem_api: 1,
        cancel_reedem_api_headers: 1,
        cancel_reedem_api_body: 1,
        token_api: 1,
        save_card_html: 1,
        card_token_payment_html: 1,
        points_multiplier: 1,
        dummyCardNo: 1,
        session_timeout: 1,
        send_custom_webhook: 1,
        hash_secret: 1,
        enable_hash_validation: 1,
        hash_tokenization: 1,
        hash_passkey: 1,
        hash_direct: 1,
        hash_card_tokenization_direct: 1,
        hash_payload: 1,
        custom_report_hash_payload: 1,
        enable_custom_report_hash: 1,
        VacUrl: 1,
        VacMerchId: 1,
        VacKeyId: 1,
        VacPrivateKey: 1,
        VacPublicKey: 1,
        APPLE_PAY_MERCHANT_ID:1,
        'Save Card Exp': 1,
        WEBHOOK_DEC_KEY: 1,
        WEBHOOK_SECRET: 1,
        allow_refund: 1,
        allow_merchant_refund: 1,
        merchant_hash: 1,
        enableGaMeasurement:1,
        ga4MeasurementId:1,
        ga4Properties:1,
        use_new_bin_config: 1,
        mask_status_response: 1,
        enable_seamless: 1,
        enable_file_encryption: 1,
        encryption_password: 1,
        [STATUS_CHECK_FLAG]: 1, // internal switch, shown in its own card; the tab's Save never sends it back

        // Pay-Out specific settings (mirrors the Pay-In fields above)
        payout_prefix: 1,
        payout_setupcost: 1,
        payout_maintenance_cost: 1,
        payout_rolling_reserve: 1,
        payout_rolling_reserve_days: 1,
        payout_refund_fees: 1,
        payout_chargeback_fees: 1,
        payout_min_bank_transfer_amt: 1,
        payout_is_surcharge_on: 1,
        payout_surcharge_percentfees: 1,
        payout_surcharge_fixedfees: 1,
        payout_template: 1,
        payout_is_random_customer: 1,
        payout_email_trigger: 1,
        payout_allow_acq_mail: 1,
        payout_client_public_rsa: 1,
        payout_client_private_rsa: 1,
        payout_payflow_public_rsa: 1,
        payout_payflow_private_rsa: 1,
        payout_rsa_public_key: 1,
        payout_rsa_private_key: 1,
        payout_aes_salt: 1,
        payout_hash_secret: 1,
        payout_hash_payload: 1,
        payout_is_hash_enabled: 1,
        payout_showHeaders: 1,
        payout_request_headers: 1,
        payout_response_headers: 1,
        payout_save_card_html: 1,
        payout_card_token_payment_html: 1,
        payout_oauth2_config: 1,
        payout_balance_api: 1,
        payout_balance_api_headers: 1,
        payout_balance_api_body: 1,
        payout_reedem_api: 1,
        payout_reedem_api_headers: 1,
        payout_reedem_api_body: 1,
        payout_cancel_reedem_api: 1,
        payout_cancel_reedem_api_headers: 1,
        payout_cancel_reedem_api_body: 1,
        payout_token_api: 1,
        payout_points_multiplier: 1,
        payout_dummyCardNo: 1,
        webhook_payout: 1,
        payout_webhook_header: 1
    });

    if (merchantdata) {

        res.send({
            data: merchantdata
        })
    } else {
        res.send({})
    }
};

// Decrypt a  card number using AES encryption
async function decryptCreditCardNumber(encryptedCardNumber, encryptionKey) {
    const decipher = createLegacyDecipher('aes-256-cbc', encryptionKey);
    let decrypted = decipher.update(encryptedCardNumber, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
}

// 

module.exports.velocityMonitoring = async function (req, res) {
    let merchantdata = await merchant.findById(req.params.id, {
        velocityMappings: 1,
        monitoring: 1,
        payout_velocityMappings: 1,
        payout_monitoring: 1,
        // Drives BIN overlap validation in Manage Bin Range — the stricter
        // "no BIN twice" rule applies only when the new BIN config is enabled.
        use_new_bin_config: 1
    });

    res.send({
        data: merchantdata
    });
};
module.exports.smartRouting = async function (req, res) {

    let merchantdata = await merchant.findById(req.params.id, {

        rules: 1,

    });

    if (merchantdata) {

        res.send({
            data: merchantdata
        })
    } else {
        res.send({})
    }
};

module.exports.payin_merchant_data = async function (req, res) {

    let merchantdata = await merchant.findById(req.params.id, {
        acquirers: 1,
        acquirerservices: 1,
        services: 1,
        allow_payin: 1,
        rules: 1
    });
    if (merchantdata) {
        let outdata = await getPayinconfig();
        if (merchantdata.services) {
            merchantdata.services = await updatedata(outdata, merchantdata.services, merchantdata.services)
        }
        res.send(merchantdata)
    } else {
        res.send({})
    }
};

module.exports.payout_merchant_data = async function (req, res) {

    let merchantdata = await merchant.findById(req.params.id, {
        payout_acquirers: 1,
        payout_acquirerservices: 1,
        payout_services: 1,
        allow_payout: 1,
        rules: 1
    });
    if (merchantdata) {
        let outdata = await getPayoutconfig();
        if (merchantdata.payout_services) {
            merchantdata.payout_services = await updatedata(outdata, merchantdata.payout_services, merchantdata.payout_services)
        }
        res.send(merchantdata)
    } else {
        res.send({})
    }
};

module.exports.pay_merchant_data = async function (req, res) {

    let merchantdata = await merchant.findById(req.params.id, {
        acquirers: 1,
        acquirerservices: 1,
        services: 1,
        allow_payin: 1,
        payout_acquirers: 1,
        payout_acquirerservices: 1,
        payout_services: 1,
        allow_payout: 1,
        rules: 1
    });
    if (merchantdata) {
        let indata = await getPayinconfig();
        let outdata = await getPayoutconfig();
        if (merchantdata.services) {
            merchantdata.services = await updatedata(indata, merchantdata.services, merchantdata.services)
        }
        if (merchantdata.payout_services) {
            merchantdata.payout_services = await updatedata(outdata, merchantdata.payout_services, merchantdata.payout_services)
        }
        res.send(merchantdata)
    } else {
        res.send({})
    }
};

module.exports.getKYCdocument = async function (req, res) {
    const file = await merchant_registration.findById(req.params.id, {
        _id: 0,
        kyc_documents: {
            $elemMatch: {
                code: req.params.code
            }
        }
    });
    try {
        if (file && file.kyc_documents && file.kyc_documents[0].image) {
            res.writeHead(200, {
                'Content-Type': file.kyc_documents[0].image.contentType
            });
            res.end(file.kyc_documents[0].image.data, 'binary');
        } else {
            res.send('Not Found')
        }
    } catch (e) { //NOSONAR
        res.send('Error')
    }
}

/**
 * Reject a merchant registration request
 * @route POST /api/merchant/reject/new/request
 */
module.exports.rejectMerchant = async function (req, res) {
    try {
        if (!req.body.id) {
            return res.badRequest('Merchant registration ID is required');
        }

        const registration = await merchant_registration.findById(req.body.id, {
            company_name: 1,
            email: 1,
            status: 1
        }).lean();

        if (!registration) {
            return res.notFound('Merchant registration not found');
        }

        const previousStatus = registration.status;
        await merchant_registration.updateOne(
            { _id: req.body.id },
            { status: 'D' }
        );

        // Log the rejection with field-level details
        await AdminLogs.addLogs({
            req,
            action: 'Reject',
            module_name: 'Check/Approve Request',
            module_label: 'Merchant | Check/Approve Request',
            action_description: 'Merchant registration rejected',
            new_data: {
                merchant_id: req.body.id.toString(),
                company_name: registration.company_name,
                email: registration.email,
                status: 'D',
                timestamp: new Date()
            },
            created_by: req.user?.id || '',
            created_by_name: req.user?.first_name || '',
            status: 'Success',
            platform: 'Admin Panel'
        }).catch(err => console.error('Reject merchant audit log failed:', err.message));

        return res.success(
            { id: req.body.id, status: 'D' },
            'Merchant registration rejected successfully'
        );
    } catch (error) {
        console.error('Error rejecting merchant:', error);
        return res.internalError('Failed to reject merchant registration', {
            details: error.message
        });
    }
};

/**
 * Approve a merchant registration request
 * @route POST /api/merchant/approve/new/request
 */
module.exports.approveMerchant = async function (req, res) {
    try {
        if (!req.body.id) {
            return res.badRequest('Merchant registration ID is required');
        }

        const registration = await merchant_registration.findById(req.body.id, {
            fname: 1,
            lname: 1,
            phone: 1,
            email: 1,
            address1: 1,
            address2: 1,
            postcode: 1,
            city: 1,
            state: 1,
            country: 1,
            company_name: 1,
            company_logo: 1,
            buisness_type: 1,
            company_website: 1,
            password: 1,
            status: 1
        });

        if (!registration) {
            return res.notFound('Merchant registration not found');
        }

        const merchant_model = {
            "setupcost": "0",
            "maintenance_cost": "0",
            "rolling_reserve": "0",
            "rolling_reserve_type": "percentage",
            "rolling_reserve_days": 30,
            "refund_fees": 0,
            "chargeback_fees": 0,
            "settlement_cycle": 1,
            "week_start": "Mon",
            "week_days": 5,
            "mid": uid.uid(20),
            "name": registration.company_name,
            "email": registration.email,
            "website": registration.company_website,
            "address": registration.address1 + (registration.address2 ? "\n" : "") + registration.address2 + "\nPostcode " + registration.postcode + "\nCity " + registration.city + "\n" + registration.state + " " + registration.country,
            "contact": registration.phone,
            "business_type": registration.buisness_type,
            "basecurrency": "INR",
            "password": uid.uid(25),
            "acquirers": [],
            "services": {
                "creditcards": {
                    "selected": true,
                    "methods": {}
                },
                "debitcards": {
                    "selected": true,
                    "methods": {}
                },
                "upis": {
                    "selected": true,
                    "methods": {}
                },
                "banks": {
                    "selected": true,
                    "methods": {}
                },
                "wallets": {
                    "selected": true,
                    "methods": {}
                },
            },
            "tdr": "",
            "tax": [],
            "status": "A",
            "merchant_logo": registration.company_logo,
            "velocityMappings": {
                "dailyThresholdCount": 0,
                "dailyLimitCount": 0,
                "dailyThresholdAmount": 0,
                "dailyLimitAmount": 0,
                "weeklyThresholdCount": 0,
                "weeklyLimitCount": 0,
                "weeklyThresholdAmount": 0,
                "weeklyLimitAmount": 0,
                "monthlyThresholdCount": 0,
                "monthlyLimitCount": 0,
                "monthlyThresholdAmount": 0,
                "monthlyLimitAmount": 0,
                "quarterlyThresholdCount": 0,
                "quarterlyLimitCount": 0,
                "quarterlyThresholdAmount": 0,
                "quarterlyLimitAmount": 0,
                "halfYearlyThresholdCount": 0,
                "halfYearlyLimitCount": 0,
                "halfYearlyThresholdAmount": 0,
                "halfYearlyLimitAmount": 0,
                "yearlyThresholdCount": 0,
                "yearlyLimitCount": 0,
                "yearlyThresholdAmount": 0,
                "yearlyLimitAmount": 0,
                "debitCardThresholdAmount": 0,
                "debitCardLimitAmount": 0,
                "creditCardThresholdAmount": 0,
                "creditCardLimitAmount": 0,
                "upiThresholdAmount": 0,
                "upiLimitAmount": 0,
                "walletThresholdAmount": 0,
                "walletLimitAmount": 0,
                "bankThresholdAmount": 0,
                "bankLimitAmount": 0
            },
            "payment_logic": "N"
        };

        const mrt = await merchant(merchant_model).save();
        await merchant_registration.updateOne(
            { _id: req.body.id },
            { status: 'A' }
        );
        await merchant_login({
            rid: mrt._id,
            name: registration.fname + " " + registration.lname,
            email: registration.email,
            password: registration.password
        }).save();

        // Log the approval with field-level details (fire-and-forget)
        await AdminLogs.addLogs({
            req,
            action: 'Approve',
            module_name: 'Check/Approve Request',
            module_label: 'Merchant | Check/Approve Request',
            action_description: 'Merchant registration approved',
            new_data: {
                merchant_id: req.body.id.toString(),
                company_name: registration.company_name,
                email: registration.email,
                mid: merchant_model.mid,
                status: 'A',
                timestamp: new Date()
            },
            created_by: req.user?.id || '',
            created_by_name: req.user?.first_name || '',
            status: 'Success',
            platform: 'Admin Panel'
        }).catch(err => console.error('Approve merchant audit log failed:', err.message));

        return res.created(
            { id: req.body.id, merchant_id: mrt._id, status: 'A' },
            'Merchant registration approved successfully'
        );
    } catch (error) {
        console.error('Error approving merchant:', error);
        return res.internalError('Failed to approve merchant registration', {
            details: error.message
        });
    }
};

let updatedata = async function (configdata, dbdata, rundata) {


    Object.keys(configdata).forEach(async element => {
        let srundata = undefined; // NOSONAR
        if (rundata) {
            srundata = rundata[element]
        }
        if (typeof configdata[element] != 'object') {
            if (srundata != undefined) {
                configdata[element] = srundata
            }
        } else {
            configdata[element] = srundata;

            if (configdata[element] == undefined || configdata[element] == null) {
                configdata[element] = ""
            }
            element = await updatedata(configdata[element], dbdata, srundata); // NOSONAR
        }
    });

    return configdata;
}

const getconfig = async function () {
    try {

        let outdata = {
            "creditcards": {
                selected: true
            },
            "debitcards": {
                selected: true
            },
            "upis": {
                selected: true
            },
            "banks": {
                selected: true,
                methods: {}
            },
            "wallets": {
                selected: true,
                methods: {}
            },
            "creditcards_IN": {
                selected: true
            },
            "debitcards_IN": {
                selected: true
            },
            "upis_IN": {
                selected: true
            },
            "banks_IN": {
                selected: true,
                methods: {}
            },
            "wallets_IN": {
                selected: true,
                methods: {}
            },
        }
        let carddetails = await cards.find({ // NOSONAR
            status: true
        });
        let bankdetails = await banks.find({
            status: true
        });
        let walletsdetails = await wallets.find({
            status: true
        });


        // Domestic payment data as per new change(7th feb-23)
        outdata.creditcards.selected = true;
        outdata.creditcards.fixedfees = 1;
        outdata.creditcards.gst = 1;
        outdata.creditcards.above = 1;
        outdata.creditcards.abovecharge = 1;
        outdata.creditcards.abovetype = 'percent';
        outdata.creditcards.below = 1;
        outdata.creditcards.belowcharge = 1;
        outdata.creditcards.belowtype = 'percent';



        //International payment data as per new change(7th feb-23)
        outdata.creditcards_IN.selected = true;
        outdata.creditcards_IN.fixedfees = 1;
        outdata.creditcards_IN.gst = 1;
        outdata.creditcards_IN.above = 1;
        outdata.creditcards_IN.abovecharge = 1;
        outdata.creditcards_IN.abovetype = 'percent';
        outdata.creditcards_IN.below = 1;
        outdata.creditcards_IN.belowcharge = 1;
        outdata.creditcards_IN.belowtype = 'percent';


        // Domestic payment data as per new change(7th feb-23)
        outdata.debitcards.selected = true;
        outdata.debitcards.fixedfees = 1;
        outdata.debitcards.gst = 1;
        outdata.debitcards.above = 1;
        outdata.debitcards.abovecharge = 1;
        outdata.debitcards.abovetype = 'percent';
        outdata.debitcards.below = 1;
        outdata.debitcards.belowcharge = 1;
        outdata.debitcards.belowtype = 'percent';

        // International payment data

        // International payment data as per new change(7th feb-23)
        outdata.debitcards_IN.selected = true;
        outdata.debitcards_IN.fixedfees = 1;
        outdata.debitcards_IN.gst = 1;
        outdata.debitcards_IN.above = 1;
        outdata.debitcards_IN.abovecharge = 1;
        outdata.debitcards_IN.abovetype = 'percent';
        outdata.debitcards_IN.below = 1;
        outdata.debitcards_IN.belowcharge = 1;
        outdata.debitcards_IN.belowtype = 'percent';



        // Domestic payment data
        outdata.upis.selected = true;
        outdata.upis.fixedfees = 1;
        outdata.upis.gst = 1;
        outdata.upis.above = 1;
        outdata.upis.abovecharge = 1;
        outdata.upis.abovetype = 'percent';
        outdata.upis.below = 1;
        outdata.upis.belowcharge = 1;
        outdata.upis.belowtype = 'percent';

        // International payment data
        outdata.upis_IN.selected = true;
        outdata.upis_IN.fixedfees = 1;
        outdata.upis_IN.gst = 1;
        outdata.upis_IN.above = 1;
        outdata.upis_IN.abovecharge = 1;
        outdata.upis_IN.abovetype = 'percent';
        outdata.upis_IN.below = 1;
        outdata.upis_IN.belowcharge = 1;
        outdata.upis_IN.belowtype = 'percent';


        bankdetails.forEach(element => {
            //Domestcis pay-data
            outdata.banks.methods[element.code] = {
                selected: true,
                name: element.name,
                mopcode: '',
                mopdesc: ''
            }
            outdata.banks.methods[element.code].percentfees = 1;
            outdata.banks.methods[element.code].fixedfees = 1;
            outdata.banks.methods[element.code].gst = 1;


            //International pay-data
            outdata.banks_IN.methods[element.code] = {
                selected: true,
                name: element.name,
                mopcode: '',
                mopdesc: ''
            }
            outdata.banks_IN.methods[element.code].percentfees = 1;
            outdata.banks_IN.methods[element.code].fixedfees = 1;
            outdata.banks_IN.methods[element.code].gst = 1;


        });

        walletsdetails.forEach(element => {
            //Domestic pay-data
            outdata.wallets.methods[element.code] = {
                selected: true,
                name: element.name,
                mopcode: '',
                mopdesc: ''
            }
            outdata.wallets.methods[element.code].fixedfees = 1;
            outdata.wallets.methods[element.code].gst = 1;

            outdata.wallets.methods[element.code].above = 1;
            outdata.wallets.methods[element.code].abovecharge = 1;
            outdata.wallets.methods[element.code].abovetype = 'percent';
            outdata.wallets.methods[element.code].below = 1;
            outdata.wallets.methods[element.code].belowcharge = 1;
            outdata.wallets.methods[element.code].belowtype = 'percent';

            //International pay-data
            outdata.wallets_IN.methods[element.code] = {
                selected: true,
                name: element.name,
                mopcode: '',
                mopdesc: ''
            }
            outdata.wallets_IN.methods[element.code].fixedfees = 1;
            outdata.wallets_IN.methods[element.code].gst = 1;

            outdata.wallets_IN.methods[element.code].above = 1;
            outdata.wallets_IN.methods[element.code].abovecharge = 1;
            outdata.wallets_IN.methods[element.code].abovetype = 'percent';
            outdata.wallets_IN.methods[element.code].below = 1;
            outdata.wallets_IN.methods[element.code].belowcharge = 1;
            outdata.wallets_IN.methods[element.code].belowtype = 'percent';

        });

        return outdata;

    } catch (error) { //NOSONAR
    }
}

let getPayinconfig = async function () {
    let outdata = {
        "creditcards": {
            selected: true
        },
        "debitcards": {
            selected: true
        },
        "upis": {
            selected: true
        },
        "banks": {
            selected: true,
            methods: {}
        },
        "wallets": {
            selected: true,
            methods: {}
        },
    }
    let carddetails = await cards.find({ // NOSONAR
        status: true
    });
    let bankdetails = await banks.find({
        status: true
    });
    let walletsdetails = await wallets.find({
        status: true
    });


    outdata.creditcards = {
        selected: true
    }
    outdata.debitcards = {
        selected: true
    }
    outdata.upis.selected = true;

    bankdetails.forEach(element => {
        outdata.banks.methods[element.code] = {
            selected: true,
            name: element.name,
            mopcode: '',
            mopdesc: ''
        }
    });
    walletsdetails.forEach(element => {
        outdata.wallets.methods[element.code] = {
            selected: true,
            name: element.name,
            mopcode: '',
            mopdesc: ''
        }
    });

    return outdata;
}

let getPayoutconfig = async function () {
    let outdata = {
        "upis": {
            selected: true
        },
        "banks": {
            selected: true
        },
        "wallets": {
            selected: true,
            methods: {}
        },
    }
    let walletsdetails = await wallets.find({
        status: true
    });

    outdata.upis.selected = true;

    walletsdetails.forEach(element => {
        outdata.wallets.methods[element.code] = {
            selected: true,
            name: element.name,
            mopcode: '',
            mopdesc: ''
        }
    });
    return outdata;
}

module.exports.fetchLogo = async function (req, res) {
    try {
        let merchantdata = await merchant.findById(req.params.id, {
            merchant_logo: 1
        });
        if (merchantdata && merchantdata.merchant_logo && merchantdata.merchant_logo.data) {
            res.writeHead(200, {
                'Content-Type': merchantdata.merchant_logo.contentType
            });
            res.end(merchantdata.merchant_logo.data, 'binary');
        } else {
            // No logo stored — respond with empty body so <img> falls back to the placeholder
            res.send('')
        }
    } catch (Err) { //NOSONAR
        res.send({
            status: false
        });
    }
};

module.exports.updateMerchantLogo = async function (req, res) {
    try {
        const merchantId = req.params.id;
        if (!merchantId || !mongoose.Types.ObjectId.isValid(merchantId)) {
            return res.error("Invalid merchant ID", 400);
        }

        // express-fileupload exposes uploaded files via req.files
        const uploadedFile = req.files && (req.files.merchant_logo || req.files.logo);
        if (!uploadedFile) {
            return res.error("Please select a logo image to upload", 400);
        }

        // Validate the file is an image (raster formats only — SVG is excluded
        // as it can carry executable scripts when served directly)
        const allowedTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
        if (!allowedTypes.includes(uploadedFile.mimetype)) {
            return res.error("Invalid file type. Only JPG, JPEG, PNG, GIF and WEBP images are allowed", 400);
        }

        // Validate file size (5 MB max)
        const maxSize = 5 * 1024 * 1024;
        if (uploadedFile.size > maxSize || uploadedFile.truncated) {
            return res.error("Logo file size must be less than 5MB", 400);
        }

        // express-fileupload is configured with useTempFiles: true, so the file
        // content is NOT in memory — it lives in a temp file that is available
        // for the lifetime of the request (same pattern as site_config/base.controller).
        const fileData = await readUploadedFileBuffer(uploadedFile);
        if (!fileData) {
            return res.error("Unable to read the uploaded file", 400);
        }

        // Validate file signature (magic bytes) — mimetype alone is client-controlled
        if (!isValidImageSignature(fileData, uploadedFile.mimetype)) {
            return res.error("The uploaded file is not a valid image", 400);
        }

        const existingMerchant = await merchant.findById(merchantId, { name: 1, email: 1 });
        if (!existingMerchant) {
            return res.error("Merchant not found", 404);
        }

        const merchant_logo = {
            data: fileData,
            contentType: uploadedFile.mimetype
        };

        const updated = await merchant.findByIdAndUpdate(
            merchantId,
            { merchant_logo },
            { new: true }
        );

        // Audit log — mirror the base.controller pattern. Binary data is NOT
        // persisted to the audit trail; only metadata is recorded.
        if (updated && typeof updated.logs === 'function') {
            updated._original = existingMerchant.toObject();
            updated.newDocData = { merchant_logo: { contentType: uploadedFile.mimetype, size: uploadedFile.size } };
            updated._diff = {
                before: {},
                after: { merchant_logo: `Updated logo (${uploadedFile.mimetype})` }
            };
            updated.logs({
                req,
                module_name: base.activityLabel(req, 'merchant'),
                module_label: base.activityLabel(req, 'merchant'),
                action: "Update",
                action_description: "Updated merchant logo",
                created_by_id: req.user?.id || "",
                created_by_name: req.user?.first_name || "",
                user_role: req.user?.role || ""
            }).catch(err => console.error("Merchant logo update audit log failed:", err.message));
        }

        return res.success({ merchantId, contentType: uploadedFile.mimetype }, "Merchant logo updated successfully");
    } catch (error) { //NOSONAR
        console.error("Error updating merchant logo:", error);
        return res.error("Failed to update merchant logo", 500);
    }
};

module.exports.getMerchantList = async function (req, res) {
    try {     
        let merchantListdata = await merchant.find({
            status: "A"
        }, {
            _id: 1,
            name: 1,
            email: 1,
            mid: 1
        });
        
        
        if (merchantListdata.length > 0) {
            res.send({
                status: true,
                data: merchantListdata
            })
        } else {
            res.send({
                status: false,
                data: []
            });
        }
    } catch (Err) { //NOSONAR
        res.send({
            status: false,
            data: [],
            error: Err.message
        });
    }
}

module.exports.getPgpMerchantList = async function (req, res) {
    try {
        // Find merchants that have PGP configuration
        let pgpMerchantListData = await merchant.find({
            status: "A",
            'pgpDecryption.sourceSftp.host': { $exists: true, $ne: '' }
        }, {
            _id: 1,
            name: 1,
            email: 1,
            'pgpDecryption.sourceSftp.host': 1,
            'pgpDecryption.destinationSftp.host': 1
        });
                
        if (pgpMerchantListData.length > 0) {
            // Format for scheduler dropdown
            const formattedData = pgpMerchantListData.map(m => ({
                _id: m._id,
                name: m.name,
                email: m.email,
                label: `${m.name} (${m.pgpDecryption?.sourceSftp?.host || 'No Host'})`,
                value: m._id.toString(),
                merchantId: m._id.toString(),
                merchantName: m.name
            }));
            
            res.send({
                status: true,
                data: formattedData
            });
        } else {
            res.send({
                status: false,
                data: [],
                message: 'No merchants with PGP configuration found'
            });
        }
    } catch (Err) { //NOSONAR
        res.send({
            status: false,
            data: [],
            error: Err.message
        });
    }
}

module.exports.getWhitelist = async function (req, res) {
    try {
        const whitelistdata = await whitelabel.find({}, {
            _id: 1,
            app_name: 1,
            url: 1,
            desc: 1
        });

        if (Array.isArray(whitelistdata) && whitelistdata.length > 0) {
            return res.success(whitelistdata);
        } else {
            return res.error("No whitelabel data found", 404);
        }
    } catch (error) { //NOSONAR
        console.error("getWhitelist error:", error);
        return res.error("Internal server error while fetching whitelabel data", 500);
    }
}

function maskMobile(value) {
    const s = value == null ? '' : String(value);
    if (s.length <= 4) return s ? '****' : '';
    return '*'.repeat(s.length - 4) + s.slice(-4);
}

function maskEmail(value) {
    const s = value == null ? '' : String(value);
    const at = s.lastIndexOf('@');
    if (at <= 0) return s ? '****' : '';
    const local = s.slice(0, at);
    return local[0] + '*'.repeat(Math.max(local.length - 1, 3)) + s.slice(at);
}

module.exports.confirmation = async function (req, res) {
    try {
        const order_model_data = await order_model.findOne({
            merchant_order_token: req.params.id
        });
        if (!order_model_data) {
            return res.status(404).json({
                status: false,
                message: 'Order not found',
                data: null
            });
        }

        // Return order data as JSON for Angular to display
        return res.status(200).json({
            status: true,
            data: {
                status: order_model_data.status,
                amount: order_model_data.amount,
                customer_first_name: order_model_data.customer_first_name,
                customer_last_name: order_model_data.customer_last_name,
                // This endpoint is public (gateway redirect page), so contact
                // details are masked: anyone with the order token can call it.
                customer_mobile: maskMobile(order_model_data.customer_mobile),
                customer_email: maskEmail(order_model_data.customer_email),
                trans_id: order_model_data.trans_id,
                merchant_order_token: order_model_data.merchant_order_token,
                acquirer_name: order_model_data.acquirer_name
            }
        });
    } catch (err) { //NOSONAR
        return res.status(500).json({
            status: false,
            message: 'Internal server error',
            data: null
        });
    }
}




module.exports.testBooking = async function (req, res) {
    try {
        const merchant_data = await merchant.findById(req.params.id, {
            mid: 1,
            password: 1,
            name: 1, email: 1, contact: 1
        });
        if (merchant_data) {
            let terminal_data = await terminal.findOne({}, {
                api_key: 1
            });
            if (!terminal_data) {
                terminal_data = await terminal({
                    merchant: merchant_data._id,
                    name: 'Default',
                    status: 'A'
                }).save();
            }
            //merchant
            const uuid = uid.uid(20);
            let data = JSON.stringify({
                "curr_code": config.currency.code || "INR",
                "amount": req.query.amount || 10000,
                "desc": "",
                "merchant_order_token": uuid,
                "customer_email": merchant_data.email,
                "customer_mobile": merchant_data.contact,
                "customer_first_name": merchant_data.name,
                "customer_last_name": merchant_data.name,
                "ord_title": "Deposit",
                "ord_image": "",
                "success_url": config.location + "/callback/confirmation/" + uuid,
                "fail_url": config.location + "/callback/confirmation/" + uuid,
                "pg_cancel_url": config.location + "/callback/confirmation/" + uuid,
                "api_key": terminal_data.api_key,
                "additional_info": {}
            });

            let option = {
                method: 'post',
                url: config.hosted_page_url + '/api/payment/intents',
                headers: {
                    'mid': merchant_data.mid.toLowerCase(),
                    'password': merchant_data.password,
                    'Content-Type': 'application/json'
                },
                data: data
            };
            axios(option)
                .then(function (response) {

                    if (response.data.status) {
                        res.redirect(response.data.ref_link)
                    }
                })
                .catch(function (error) { //NOSONAR

                    res.send(error);
                });
        } else {
            res.send(false)
        }
    } catch (e) { //NOSONAR
        res.send(false)
    }
}

// Get default request body for test booking
module.exports.getTestBookingDefaultPayload = async function (req, res) {
    try {
        const merchantId = req.params.id;

        // Fetch merchant data with all required fields
        const merchant_data = await merchant.findById(merchantId, {
            mid: 1,
            password: 1,
            name: 1,
            email: 1,
            contact: 1,
            basecurrency: 1
        });

        if (!merchant_data) {
            return res.status(404).json({
                status: false,
                message: 'Merchant not found'
            });
        }

        // Get or create terminal for API key
        let terminal_data = await terminal.findOne({ merchant: merchant_data._id }, {
            api_key: 1
        });

        if (!terminal_data) {
            terminal_data = await terminal({
                merchant: merchant_data._id,
                name: 'Default',
                status: 'A'
            }).save();
        }

        // Generate unique token - use same token for merchant_order_token and confirmation URLs
        const merchantOrderToken = `TEST-${Date.now()}-${Math.floor(Math.random() * 10000)}`; // NOSONAR

        // Create default request body with merchant-specific data
        const defaultPayload = {
            curr_code: merchant_data.basecurrency || config.currency.code || "INR",
            amount: "1000",
            desc: "",
            merchant_order_token: merchantOrderToken,
            customer_email: "testbooking@payflow.local",
            customer_mobile: "9999999999",
            customer_first_name: "test",
            customer_last_name: "booking",
            success_url: config.location + "/callback/confirmation/" + merchantOrderToken,
            fail_url: config.location + "/callback/confirmation/" + merchantOrderToken,
            pg_cancel_url: config.location + "/callback/confirmation/" + merchantOrderToken,
            api_key: terminal_data.api_key,
            additional_info: {}
        };

        res.json({
            status: true,
            data: defaultPayload
        });

    } catch (e) {
        console.error('Get default payload error:', e);
        res.status(500).json({
            status: false,
            message: 'Internal server error',
            error: e.message
        });
    }
}

// New test booking endpoint that accepts custom request body
module.exports.testBookingWithCustomPayload = async function (req, res) {
    try {
        const merchantId = req.params.id;
        const requestBody = req.body;

        // Fetch merchant credentials
        const merchant_data = await merchant.findById(merchantId, {
            mid: 1,
            password: 1,
            name: 1
        });

        if (!merchant_data) {
            return res.status(404).json({
                status: false,
                message: 'Merchant not found'
            });
        }

        // Make API call to payment intents with merchant credentials
        const option = {
            method: 'post',
            url: config.hosted_page_url + '/api/payment/intents',
            headers: {
                'mid': merchant_data.mid.toLowerCase(),
                'password': merchant_data.password,
                'Content-Type': 'application/json'
            },
            data: requestBody
        };

        axios(option)
            .then(function (response) {
                // Return the response from payment intent API
                res.json(response.data);
            })
            .catch(function (error) {
                console.error('Payment intent API error:', error.response?.data || error.message);
                // res.status(error.response?.status || 500).json({
                res.send({
                    status: false,
                    message: error.response?.data?.message || 'Failed to create payment intent',
                    error: error.response?.data || error.message
                });
            });

    } catch (e) {
        console.error('Test booking error:', e);
        res.status(500).json({
            status: false,
            message: 'Internal server error',
            error: e.message
        });
    }
}



module.exports.refundOrder = async function (req, res) {

    try {
        const merchant_data = await merchant.findById(req.body.merchant.id, {
            mid: 1,
            password: 1,
            merchant_hash: 1
        });
        if (merchant_data) {
            // VP-3748: a manual refund must carry the merchant's Manual Refund Hash. The host page only
            // checks the hash when Allow Refund is off, so a refund sent without one would still be
            // processed when Allow Refund is on. Refuse here instead of sending it.
            const hasManualRefundHash = typeof merchant_data.merchant_hash === 'string' && merchant_data.merchant_hash.trim() !== '';
            if (!hasManualRefundHash) {
                return res.send({
                    status: false,
                    message: 'Manual Refund Hash is not configured for this merchant. Set it under Merchant Details > Other Settings > Permissions to process a manual refund.'
                });
            }
            let terminal_data = await terminal.findOne({}, {
                api_key: 1
            });
            if (!terminal_data) {
                terminal_data = await terminal({ // NOSONAR
                    merchant: merchant_data._id,
                    name: 'Default',
                    status: 'A'
                }).save();
            }
            //merchant
            const uuid = uid.uid(20); // NOSONAR
            let data = JSON.stringify({

                "amount": req.body.data.amt,
                "transaction_id": req.body.data.txnid,
                "reason": req.body.data.reason,
                "cancel_points": req.body.data.cancel_points || 0,

            });

            let option = {
                method: 'post',
                url: config.hosted_page_url + '/api/payment/refund',
                headers: {
                    'mid': merchant_data.mid.toLowerCase(),
                    'password': merchant_data.password,
                    'Content-Type': 'application/json',
                    // Merchant hash travels as a header (never in the body) so the host page can identify admin-panel refunds
                    'merchant-hash': merchant_data.merchant_hash,
                    // Names the refund source in the hosted page's Kibana lines (VP-3754). A label only:
                    // whether it is a manual refund is decided by merchant-hash.
                    'refund-source': 'ADMIN_PANEL'
                },
                data: data
            };
            axios(option)
                .then(function (response) {
                    if (response.data) {
                        res.send(response.data)
                    }
                })
                .catch(function (error) { //NOSONAR
                    if (error?.response?.data) {
                        res.send(error.response.data);
                    } else {
                        res.send({ status: false, message: error.message || 'An error occurred during refund' });
                    }
                });
        } else {
            res.send(false)
        }
    } catch (e) { //NOSONAR
        res.send(false)
    }
}


module.exports.refundOrderDetails = async function (req, res) {


    const transid = req.params.transid
    try {

        const refund_data = await refund.find({
            "trans_id": transid
        }, {
            amount: 1,
            reason: 1,
            createdAt: 1,
            total_amount: 1,
            status: 1,
            currency: 1,
            remaining_amnt: 1,
            cancel_points: 1,
            remaining_cancel_points: 1
        });
        res.send(refund_data)


    } catch (err) { //NOSONAR

        res.send(err)


    }

}


let get_payoutconfig = async function () {
    let outdata = {
        "upis": {
            selected: true
        },
        "banks": {
            selected: true
        },
        "wallets": {
            selected: true,
            methods: {}
        },
        "upis_IN": {
            selected: true
        },
        "banks_IN": {
            selected: true
        },
        "wallets_IN": {
            selected: true,
            methods: {}
        },
    }
    let walletsdetails = await wallets.find({
        status: true
    });

    // Domestic
    outdata.upis.selected = true;
    outdata.upis.fixedfees = 1;
    outdata.upis.gst = 1;
    outdata.upis.above = 1;
    outdata.upis.abovecharge = 1;
    outdata.upis.abovetype = 'percent';
    outdata.upis.below = 1;
    outdata.upis.belowcharge = 1;
    outdata.upis.belowtype = 'percent';

    // International
    outdata.upis_IN.selected = true;
    outdata.upis_IN.fixedfees = 1;
    outdata.upis_IN.gst = 1;
    outdata.upis_IN.above = 1;
    outdata.upis_IN.abovecharge = 1;
    outdata.upis_IN.abovetype = 'percent';
    outdata.upis_IN.below = 1;
    outdata.upis_IN.belowcharge = 1;
    outdata.upis_IN.belowtype = 'percent';

    // Domestic
    outdata.banks.percentfees = 1;
    outdata.banks.fixedfees = 1;
    outdata.banks.gst = 1;

    // International
    outdata.banks_IN.percentfees = 1;
    outdata.banks_IN.fixedfees = 1;
    outdata.banks_IN.gst = 1;

    walletsdetails.forEach(element => {
        //Domestic
        outdata.wallets.methods[element.code] = {
            selected: true,
            name: element.name,
            mopcode: '',
            mopdesc: ''
        }
        outdata.wallets.methods[element.code].fixedfees = 1;
        outdata.wallets.methods[element.code].gst = 1;

        outdata.wallets.methods[element.code].above = 1;
        outdata.wallets.methods[element.code].abovecharge = 1;
        outdata.wallets.methods[element.code].abovetype = 'percent';
        outdata.wallets.methods[element.code].below = 1;
        outdata.wallets.methods[element.code].belowcharge = 1;
        outdata.wallets.methods[element.code].belowtype = 'percent';

        //International
        outdata.wallets_IN.methods[element.code] = {
            selected: true,
            name: element.name,
            mopcode: '',
            mopdesc: ''
        }
        outdata.wallets_IN.methods[element.code].fixedfees = 1;
        outdata.wallets_IN.methods[element.code].gst = 1;

        outdata.wallets_IN.methods[element.code].above = 1;
        outdata.wallets_IN.methods[element.code].abovecharge = 1;
        outdata.wallets_IN.methods[element.code].abovetype = 'percent';
        outdata.wallets_IN.methods[element.code].below = 1;
        outdata.wallets_IN.methods[element.code].belowcharge = 1;
        outdata.wallets_IN.methods[element.code].belowtype = 'percent';

    });

    return outdata;
}

module.exports.getMerchantName = async function (req, res) {
    try {
        if (req.params.id == undefined) {
            res.send({
                config: ''
            })
        } else {
            let merchantdata = await merchant.findOne({
                name: req.params.id
            }, {
                _id: 1
            });

            if (merchantdata) {
                res.send(merchantdata);
            } else {
                res.send({})
            }
        }
    } catch (Err) { //NOSONAR
        res.send({
            status: false
        });
    }


}

module.exports.merchant_acquirer_data = async function (req, res) {
    try {
        let merchantdata = await merchant.findById(req.params.id, {
            acquirers: 1,
            payout_acquirers: 1,
            acquirerservices: 1,
            payout_acquirerservices: 1,
            allow_payin: 1,
            allow_payout: 1,
            rules: 1,
            services: 1,
            payout_services: 1,
            is_qr_code: 1,
            qr_mapping_name: 1,
            qr_mapping_code: 1
        });

        if (merchantdata) {
            res.send(merchantdata)
        } else {
            res.send({})
        }
    } catch (e) { //NOSONAR
        res.send(false)
    }

};

module.exports.merchantUpdate = async function (req, res) {
    let model = loadModel(req.body.model);
    if (req.body && req.body.data) {
        let m = "";
        // Copied Smart Routing rules keep their status as a boolean, so a rule
        // shown as Suspended is not copied as a 'false' string that still routes.
        if (Array.isArray(req.body.data.smart_rules)) {
            req.body.data.smart_rules = base.normalizeRoutingRules(req.body.data.smart_rules);
        }

        if (req.body.data.payin_type && req.body.data.payin_type == true) { // NOSONAR
            m = await model.updateOne({
                _id: mongoose.Types.ObjectId.isValid(req.body.data.child_merchant_id) ? new mongoose.Types.ObjectId(req.body.data.child_merchant_id) : req.body.data.child_merchant_id
            }, {
                acquirers: req.body.data.acquirers,
                services: req.body.data.payin_services,
                is_qr_code: req.body.data.is_qr_code,
                qr_mapping_name: req.body.data.qr_mapping_name,
                qr_mapping_code: req.body.data.qr_mapping_code,
                qr_mapping: req.body.data.qr_mapping,
                rules: req.body.data.smart_rules,
                is_bank_transfer: req.body.data.is_bank_transfer,
                bank_transfer_details: req.body.data.bank_transfer_details

            });
        } else if (req.body.data.payout_type && req.body.data.payout_type == true) { // NOSONAR

            m = await model.updateOne({
                _id: new mongoose.Types.ObjectId(req.body.data.child_merchant_id)
            }, {
                payout_acquirers: req.body.data.payout_acquirers,
                payout_services: req.body.data.payout_services,
                rules: req.body.data.smart_rules

            });
        } else if (req.body.data.payin_type == true && req.body.data.payout_type == true) { // NOSONAR

            m = await model.updateOne({
                _id: new mongoose.Types.ObjectId(req.body.data.child_merchant_id)
            }, {
                acquirers: req.body.data.acquirers,
                services: req.body.data.payin_services,
                is_qr_code: req.body.data.is_qr_code,
                qr_mapping_name: req.body.data.qr_mapping_name,
                qr_mapping_code: req.body.data.qr_mapping_code,
                qr_mapping: req.body.data.qr_mapping,
                payout_acquirers: req.body.data.payout_acquirers,
                payout_services: req.body.data.payout_services,
                rules: req.body.data.smart_rules,
                is_bank_transfer: req.body.data.is_bank_transfer,
                bank_transfer_details: req.body.data.bank_transfer_details
            });

        }
        return res.success(m);
    } else {
        res.send({
            status: false
        });
    }
}

module.exports.updateAllowedCurrencies = async function (req, res) {
    try {
        let model = loadModel(req.body.model);
        if (req.body && req.body.data) {
            let m = "";
            m = await model.updateOne({
                _id: new mongoose.Types.ObjectId(req.body.data._id)
            }, {
                allowed_currencies: req.body.data.allowed_currencies
            });

            res.send(m);

        } else {
            res.send({
                status: false
            });
        }
    } catch (error) { //NOSONAR
        res.send({
            status: false
        });
    }

}

module.exports.merchant_currencies = async function (req, res) {
    try {
        let merchantdata = await merchant.findById(req.params.id, {
            allowed_currencies: 1
        });
        if (merchantdata) {
            res.send(merchantdata)
        } else {
            res.send({
                status: false
            })
        }
    } catch (error) { //NOSONAR
        res.send({
            status: false
        });
    }
};

module.exports.merchant_registration_data_old = async function (req, res) {

    let merchantdata = await merchant_registration.findById(req.params.id);
    if (merchantdata) {
        res.send(merchantdata)
    } else {
        let merchantdata = await merchant_registration.findById(req.params.id, {
            name: 1,
            isd_code: 1,
            phone_number: 1,
            email_id: 1,
            company_name: 1,
            website: 1,
            address: 1,
            city: 1,
            area_code: 1,
            email_verified: 1,
            phone_verified: 1,
            business_type: 1,
            business_category: 1,
            monthly_transactions: 1,
            employees: 1,
            current_gatewaye: 1,
            isstartup: 1,
            country: 1,
            state: 1,
            bank_acc_number: 1,
            bank_ifsc: 1,
            bank_acc_holder_name: 1,
            bank_acc_type: 1,
            bank_acc_note: 1,
            gst_number: 1,
            pan_card: 1,
            pan_card_holder: 1,
            about_company: 1,
            about_us: 1,
            contact_us: 1,
            privacy_policy: 1,
            tandc: 1,
            cancellation_refund_policy: 1,
            contacts: 1,
            assigned_to: 1,
            website_verified: 1

        });

        if (merchantdata) {
            let document_data = await document.findOne({
                business_type: JSON.parse(JSON.stringify(merchantdata)).business_category
            });
            let contacts = merchantdata.contacts
            res.send({
                data: merchantdata,
                platform_country: config.platform_country,
                documents: document_data,
                contacts: contacts
            })
        } else {
            res.send({})
        }
    }
}

// Best-effort decrypt for legacy/PII fields. aes256Decrypt() correctly throws
// ("wrong final block length") on anything that isn't valid, correctly-padded
// AES-256-CBC ciphertext — which includes records saved before the missing
// decrypter.final() call was added, or any other malformed value. Rather than
// letting one bad field 500 the whole registration-details request, log a generic
// error without exposing field names or implementation details, and return null so
// the raw ciphertext is never exposed to the client or written to logs.
function safeAesDecrypt(fieldName, value) {
    try {
        return crypto1.aes256Decrypt(value);
    } catch (err) {
        // Log the error with field name for monitoring and debugging
        console.error(`Failed to decrypt ${fieldName}:`, err.message);
        // Return null instead of raw ciphertext to prevent accidental exposure of encrypted data
        return null;
    }
}

module.exports.merchant_registration_data = async function (req, res) {
  try {
    let merchantdata = await merchant_registration.findById(req.params.id, {
        name: 1,
        isd_code: 1,
        phone_number: 1,
        email_id: 1,
        company_name: 1,
        website: 1,
        address: 1,
        city: 1,
        area_code: 1,
        email_verified: 1,
        phone_verified: 1,
        business_type: 1,
        business_category: 1,
        monthly_transactions: 1,
        employees: 1,
        current_gatewaye: 1,
        isstartup: 1,
        country: 1,
        state: 1,
        bank_acc_number: 1,
        bank_ifsc: 1,
        bank_acc_holder_name: 1,
        bank_acc_type: 1,
        bank_acc_note: 1,
        gst_number: 1,
        pan_card: 1,
        pan_card_holder: 1,
        about_company: 1,
        about_us: 1,
        contact_us: 1,
        privacy_policy: 1,
        tandc: 1,
        cancellation_refund_policy: 1,
        contacts: 1,
        percent: 1,
        website_verified: 1
    });
    if (merchantdata) {

        // Decrypt encrypted PII fields. IMPORTANT: only `pan_card` is ever
        // encrypted on write (see saveRegistration() — aes256Encrypt is only
        // called for pan_card). bank_acc_number, bank_ifsc and gst_number
        // are saved as PLAIN TEXT, so they must NOT be run through
        // aes256Decrypt — doing so fails (correctly, since the value isn't
        // ciphertext) and safeAesDecrypt() then returns null, which is why
        // Bank Acc Number / GST Number rendered blank on the Edit screen.
        // If these fields should be encrypted at rest, that requires adding
        // aes256Encrypt() calls on the write path AND migrating existing
        // plaintext records — flagged separately, not done here.
        if (merchantdata.pan_card) {
            merchantdata.pan_card = safeAesDecrypt('pan_card', merchantdata.pan_card);
        }


        let document_data = await document.findOne({
            business_type: JSON.parse(JSON.stringify(merchantdata)).business_category
        });
        let contacts = merchantdata.contacts

        return res.send({
            data: merchantdata,
            platform_country: config.platform_country,
            documents: document_data,
            contacts: contacts
        })
    } else {
        return res.send({})
    }
  } catch (error) { //NOSONAR
    return res.send({ status: false, message: 'Failed to load merchant data' });
  }
}

module.exports.findByCategoryType = async function (req, res) {
    if (req.body.cat_type) {
        let m = await document.find({
            business_type: req.body.cat_type
        }, {
            business_type: 1,
            document_data: 1
        });
        res.send(m)
    } else {
        res.send({})
    }
};


module.exports.fetchMerchantLogo = async function (req, res) {
    try {
        let merchant_data = await merchant_registration.findById(req.params.id, {
            attachment: 1
        });
        if (merchant_data) {
            res.writeHead(200, {
                'Content-Type': merchant_data.attachment.contentType
            });
            res.end(merchant_data.attachment.data, 'binary');
        } else {
            res.send('')
        }
    } catch (Err) { //NOSONAR
        res.send({
            status: false
        });
    }
};

module.exports.updateMerchantRequests = async function (req, res) {
    try {
        let data = req.body.data;
        let merchant_id = req.body.id, merchant_registration_data, workflow_user;

        data = { data, merchant_id: merchant_id }

        //Once the data is saved find out the number of rejection fields
        let rej_arr = await getRejectedParams(data.data)

        merchant_registration_data = await merchant_registration.findById(merchant_id, {});
        if (merchant_registration_data && merchant_registration_data.assigned_to) {
            workflow_user = await getWorkflow(merchant_registration_data.assigned_to, '');
        }

        if (rej_arr.length > 0) {
            data.approver_status = 'REJECTED';
            workflow_user = await getWorkflow(merchant_registration_data.assigned_to, 'R');
        } else {
            data.approver_status = 'UNDER APPROVED';
        }

        let final_status;
        // Only set to APPROVED if no rejections were found AND workflow is at Finish
        if (workflow_user.title == 'Finish' && rej_arr.length === 0) {
            final_status = 'APPROVED';
            data.approver_status = 'APPROVED';
        }

        // Determine registration status based on final approver status
        let registration_status = 'D'; // default to rejected
        if (data.approver_status === 'APPROVED') {
            registration_status = 'A'; // set to approved
        } else if (data.approver_status === 'REJECTED') {
            registration_status = 'D'; // set to rejected
        }

        await merchant_registration.updateOne({
            _id: merchant_id
        }, {
            status: registration_status, // Update registration status
            approver_status: data.approver_status,
            assigned_to: workflow_user ? workflow_user : merchant_registration_data.assigned_to, // NOSONAR
            final_status: final_status ? final_status : merchant_registration_data.final_status // NOSONAR
        });

        let result = await new approve_merchant_requests(data).save();

        // Note: Explicit AdminLogs.addLogs() below handles all activity logging
        // Do NOT use the model's .logs() method here to avoid duplicate entries
        // The model's logs() is designed for generic Create/Update/Delete operations
        // but we need custom Approve/Reject/Update classification based on approver_status

        // Log to AdminLogs for visibility in Activity Logs
        const action = data.approver_status === 'APPROVED' ? 'Approve' : data.approver_status === 'REJECTED' ? 'Reject' : 'Update';
        const action_description = data.approver_status === 'APPROVED' 
            ? 'Merchant registration approved with notes'
            : data.approver_status === 'REJECTED'
            ? 'Merchant registration rejected with notes'
            : 'Merchant registration reviewed';

        await AdminLogs.addLogs({
            req,
            action: action,
            module_name: 'Check/Approve Request',
            module_label: 'Merchant | Check/Approve Request',
            action_description: action_description,
            new_data: {
                merchant_id: merchant_id.toString(),
                company_name: merchant_registration_data?.company_name || '',
                email: merchant_registration_data?.email || '',
                status: registration_status,
                approver_status: data.approver_status,
                rejected_fields: rej_arr.length > 0 ? rej_arr : null,
                timestamp: new Date()
            },
            created_by: req.user?.id || '',
            created_by_name: req.user?.first_name || '',
            status: 'Success',
            platform: 'Admin Panel'
        }).catch(err => console.error('Update merchant requests audit log failed:', err.message));

        if (data.approver_status == 'APPROVED' && registration_status === 'A') {
            // Only create merchant and send approval email on the FIRST approval.
            // If merchant_registration already has final_status = 'APPROVED', it was
            // previously approved — skip merchant creation and email to avoid duplicates.
            const alreadyApproved = merchant_registration_data.final_status === 'APPROVED';
            if (!alreadyApproved) {
                //save approved data in merchant's table
                await saveApprovedMerchant(req.body.data);
            }

        } else if (rej_arr.length > 0 || data.approver_status === 'REJECTED' || registration_status === 'D') {
            // Send rejection email to merchant
            await sendMerchantCompletionEmail(merchant_registration_data);
        }

        res.send({
            id: result._id
        });
    } catch (error) { //NOSONAR
        console.error('Error updating merchant requests:', error);
        res.send({
            status: false,
            error: error.message
        });
    }
};

async function getRejectedParams(data) {
    let rejected_arr = []
    
    if (!data || typeof data !== 'object') {
        return rejected_arr;
    }
    
    // Check each item in the data for is_reject flag
    Object.keys(data).forEach(key => {
        const item = data[key];
        if (item && typeof item === 'object' && item.is_reject === true) {
            rejected_arr.push({
                field: key,
                note: item.note || '',
                value: item.value
            });
        }
    });

    return rejected_arr;
}


async function sendMerchantCompletionEmail(result) {
    try {
        const response1 = await axios.post(
            config.email_location + '/api/sendmail',
            {
                "tempcode": "MERCHANT_REGISTRATION",
                "email_to": result.email_id,
                "data": {
                    "name": result.name,
                    "url": config.merchant_location + "/registration/thankyou/" + result["id"]
                }
            },
            {
                headers: {
                    'Content-Type': 'application/json'
                }
            }
        );

        const response2 = await axios.post(
            config.email_location + '/api/sendmail',
            {
                "tempcode": "MERCHNAT_VERIFICATION",
                "email_to": result.email_id,
                "data": {
                    "name": result.name,
                    "url": config.merchant_location + "/api/merchant/registration/verification/" + result["id"]
                }
            },
            {
                headers: {
                    'Content-Type': 'application/json'
                }
            }
        );

        return {
            registration: response1.data,
            verification: response2.data
        };

    } catch (error) { //NOSONAR
        return null;
    }
}

async function sendMerchantSecretKeys(result) {
    try {
        const response = await axios.post(
            config.email_location + '/api/sendmail',
            {
                tempcode: "KEY_PASS_SHARE",
                email_to: result.email,
                data: {
                    name: result.name,
                    mid: result.mid,
                    password: result.password,
                    terminal_name: result.terminal_name,
                    terminal_apikey: result.terminal_apikey,
                    configlocation: config.location + "/auth/merchant-change-password/" + result.set_password_token,
                    reqid: result._id,
                }
            },
            {
                headers: { 'Content-Type': 'application/json' }
            }
        );
        return response.data;
    } catch (error) { //NOSONAR
        return null;
    }
}

module.exports.fetchDocumentLogo = async function (req, res) {
    try {
        let merchant_data = await registration_documents.findOne({
            regid: req.params.regid,
            docid: req.params.docid,
            status: true
        });
        if (merchant_data) {
            res.writeHead(200, {
                'Content-Type': merchant_data.doc.contentType
            });
            res.end(merchant_data.doc.data, 'binary');
        } else {
            res.send(`photo_size_select_actual`)
        }
    } catch (Err) { //NOSONAR
        res.send({
            status: false
        });
    }
};

async function getWorkflow(existingApprover, status) { // NOSONAR


    let workflow_data = await workflow.find(); // NOSONAR
    let workflow_approver = {};


    if (existingApprover) { // NOSONAR


        if (status != 'R') {
            if (workflow_data[0].connections.length > 0) { // NOSONAR
                for (let i = 0; i < workflow_data[0].connections.length; i++) { // NOSONAR
                    if (workflow_data[0].connections[i].from.title == existingApprover.title) { // NOSONAR
                        workflow_approver = workflow_data[0].connections[i].to
                    }
                }
            }
        } else if (status == 'R') {
            if (workflow_data[0].connections.length > 0) {
                for (let i = 0; i < workflow_data[0].connections.length; i++) { // NOSONAR
                    if (workflow_data[0].connections[i].from.title == 'Start') { // NOSONAR
                        workflow_approver = workflow_data[0].connections[i].from
                    }
                }
            }
        }
    } else {
        if (workflow_data[0].connections.length > 0) { // NOSONAR
            for (let i = 0; i < workflow_data[0].connections.length; i++) { // NOSONAR
                if (workflow_data[0].connections[i].from.title == 'Start') { // NOSONAR
                    workflow_approver = workflow_data[0].connections[i].to
                }
            }
        }
    }



    return workflow_approver;
}

module.exports.merchant_approved_data = async function (req, res) {

    let approve_data = await approve_merchant_requests.findOne({ merchant_id: req.params.id }, {}).sort({ _id: -1 });
    if (approve_data) {
        res.send({ data: approve_data.data })
    } else {
        res.send({})
    }
}

async function saveApprovedMerchant(data) {


    try {
        let outdata = await getconfig();
        let payout_data = await get_payoutconfig();

        let merchant_data = {
            mid: uid.uid(20),
            name: "",
            email: "",
            website: "",
            address: "",
            contact: "",
            business_type: "",
            basecurrency: 'INR',
            kyc: [],
            password: uid.uid(25),
            isroundrobin: false,
            roundrobin: 0,
            acquirers: [{
                name: "NA",
                proprity: 1,
                round: 0,
                value: "A",
                identifier: "Acquiere 1",
                credential: {}
            }],
            payout_acquirers: [{
                name: "NA",
                proprity: 1,
                round: 0,
                value: "A",
                identifier: "Acquiere 1",
                credential: {}
            }],
            services: outdata,
            payout_services: payout_data,
            tdr: "",
            tax: [],
            setupcost: 0,
            maintenance_cost: 0,
            rolling_reserve: 0,
            rolling_reserve_type: "percentage",
            rolling_reserve_days: 30,
            refund_fees: 0,
            chargeback_fees: 0,
            settlement_cycle: 1,
            payout_settlement_cycle: 1,
            status: "A",
            velocityMappings: {},
            rules: {},
            is_random_customer: "",
            allow_payin: false,
            allow_payout: false,
            transfer_balance: 0,
            reseller_id: "",
            is_surcharge_on: "",
            surcharge_percentfees: 0,
            surcharge_fixedfees: 0,
            is_qr_code: false,
            qr_mapping_name: "",
            qr_mapping_code: "",
            template: "",
            email_trigger: false,
            allow_international_pay: false,
            settelement_currency: "",
            allowed_currencies: [],
            qr_mapping: [
                {
                    name: "NA",
                    code: "NA",
                    priority: 1,
                    value: "A"
                }
            ],
            is_bank_transfer: false,
            bank_transfer_details: [
                {
                    payee_name: "NA",
                    payee_ifsc_code: "NA",
                    payee_acc_no: "NA",
                    priority: 1,
                    value: "A"
                }
            ],
            min_bank_transfer_amt: 0,
            whitelabel_id: ""
        };

        data.find(item => { // NOSONAR
            if (item['Company Name']) {
                merchant_data.name = item['Company Name'] ? item['Company Name'] : 'NA'
            } else if (item['Email Id']) {
                merchant_data.email = item['Email Id'] ? item['Email Id'] : 'NA'
            } else if (item['Website']) {
                merchant_data.website = item['Website'] ? item['Website'] : 'NA';
            } else if (item['Address']) {
                merchant_data.address = item['Address'] ? item['Address'] : 'NA'
            } else if (item['Phone Number']) {
                merchant_data.contact = item['Phone Number'] ? item['Phone Number'] : 'NA'
            } else if (item['Business Type']) {
                merchant_data.business_type = item['Business Type'] ? item['Business Type'] : 'NA'
            }
        })


        let mrt = await new merchant(merchant_data).save(); // NOSONAR

        //save the data in merchant's login table as well
        let mrt_login = await new merchant_login({ // NOSONAR
            rid: mrt._id,
            name: merchant_data.name,
            last_name: '-',           // required field — use placeholder when not available
            email: merchant_data.email,
            password: merchant_data.password, // required field — use generated password
            phone_no: merchant_data.contact,
            status: true,
            terminal: undefined,
            access: {}
        }).save();


        //call email function to share pvt keys
        // Use findById with the saved merchant's _id for a precise lookup,
        // avoiding ambiguity when merchant_data.email is empty or non-unique.
        let merchantdata = await merchant.findById(mrt._id, {
            mid: 1,
            name: 1,
            email: 1,
            website: 1,
            password: 1
        }).lean();

        if (merchantdata) {
            // Single-use set-password link token. Only its hash is stored; the
            // raw token goes in the email. The collection's TTL index removes
            // records 10 hours after creation, so the link expires then too.
            const { token: setPasswordToken, tokenHash } = generateResetToken();
            await merchant_reset_password.findOneAndUpdate(
                { email: merchant_data.email },
                {
                    $set: {
                        token: tokenHash,
                        expiresAt: new Date(Date.now() + MERCHANT_SET_PASSWORD_LINK_TTL_MS)
                    }
                },
                { upsert: true, new: true }
            );

            // Build a plain object so arbitrary properties can be safely attached
            const maildata = {
                _id: merchantdata._id,
                name: merchantdata.name,
                email: merchantdata.email,
                mid: merchantdata.mid,
                password: merchantdata.password,
                terminal_name: 'Terminal 1',
                terminal_apikey: uid.uid(24),
                set_password_token: setPasswordToken
            };

            const mail = await sendMerchantSecretKeys(maildata); // NOSONAR
            if (!mail || !mail.status) {
                console.error('saveApprovedMerchant: approval email (KEY_PASS_SHARE) failed to send for merchant:', merchantdata.email);
            }
        } else {
            console.error('saveApprovedMerchant: could not find saved merchant record for email trigger, merchant _id:', mrt._id);
        }
    } catch (e) {
        console.error('saveApprovedMerchant: unexpected error during merchant approval processing:', e);
    }


}



// ─────────────────────────────────────────────────────────────────────────────
// TXN Email Notification settings
// ─────────────────────────────────────────────────────────────────────────────

const OrderEmailLog = require('../models/orderEmailLog');
const StatusCodesModel = require('../models/status_codes');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const DEFAULT_TXN_EMAIL_NOTIFICATIONS = {
    enabled: false,
    recipients: [],
    max_retries: 3,
    last_update_time: 0,
};

/**
 * GET /txn-notifications/byid/:id
 * Returns the txn_email_notifications config for a merchant.
 */
module.exports.getTxnEmailNotifications = async function (req, res) {
    try {
        if (!req.params.id) {
            return res.error('Merchant ID is required', 400);
        }
        const merchantData = await merchant.findById(req.params.id, {
            txn_email_notifications: 1,
            eod_report_recipients: 1,
        });
        if (!merchantData) {
            return res.error('Merchant not found', 404);
        }
        const config_data = merchantData.txn_email_notifications || DEFAULT_TXN_EMAIL_NOTIFICATIONS;
        return res.success({
            enabled:               config_data.enabled          ?? false,
            recipients:            config_data.recipients       ?? [],
            max_retries:           config_data.max_retries      ?? 3,
            last_update_time:      config_data.last_update_time ?? 0,
            eod_report_recipients: merchantData.eod_report_recipients ?? [],
        }, 'Notification settings retrieved successfully');
    } catch (error) { //NOSONAR
        console.error('getTxnEmailNotifications error:', error);
        return res.error('Internal server error', 500);
    }
};

/**
 * PUT /txn-notifications/byid/:id
 * Updates the txn_email_notifications config for a merchant.
 */
module.exports.updateTxnEmailNotifications = async function (req, res) {
    try {
        if (!req.params.id) {
            return res.error('Merchant ID is required', 400);
        }

        const { enabled, recipients, max_retries, last_update_time, eod_report_recipients } = req.body;

        // Validate recipients array
        if (recipients && Array.isArray(recipients)) {
            for (const recipient of recipients) {
                if (!recipient.email || !EMAIL_REGEX.test(recipient.email)) {
                    return res.error(`Invalid email address: ${recipient.email || '(empty)'}`, 400);
                }
                // Validate statuses for each recipient
                if (recipient.statuses && Array.isArray(recipient.statuses) && recipient.statuses.length > 0) {
                    const validDocs = await StatusCodesModel.find({ status: true }, { abbreviation: 1, _id: 0 }).lean();
                    const validAbbreviations = validDocs.map(d => d.abbreviation);
                    const invalid = recipient.statuses.filter(s => !validAbbreviations.includes(s));
                    if (invalid.length > 0) {
                        return res.error(`Invalid status value(s) for ${recipient.email}: ${invalid.join(', ')}`, 400);
                    }
                }
            }

            // Check for duplicate emails
            const emails = recipients.map(r => r.email.toLowerCase());
            const uniqueEmails = new Set(emails);
            if (uniqueEmails.size !== emails.length) {
                return res.error('Duplicate email addresses are not allowed', 400);
            }
        }

        // Validate eod_report_recipients
        if (eod_report_recipients && Array.isArray(eod_report_recipients)) {
            const invalidEodEmails = eod_report_recipients.filter(e => !EMAIL_REGEX.test(e));
            if (invalidEodEmails.length > 0) {
                return res.error(`Invalid EOD report recipient email(s): ${invalidEodEmails.join(', ')}`, 400);
            }
        }

        // Validate max_retries
        if (max_retries !== undefined) {
            const retries = Number(max_retries);
            if (isNaN(retries) || retries < 1 || retries > 10) {
                return res.error('max_retries must be a number between 1 and 10', 400);
            }
        }

        // Validate last_update_time (in hours)
        if (last_update_time !== undefined) {
            const hours = Number(last_update_time);
            if (isNaN(hours) || hours < 0) {
                return res.error('last_update_time must be a non-negative number of hours', 400);
            }
        }

        // Normalize recipients
        const normalizedRecipients = (recipients || []).map(r => ({
            email: r.email.toLowerCase().trim(),
            statuses: r.statuses || [],
        }));

        // Fetch the old document before update for audit logging
        const oldMerchant = await merchant.findById(req.params.id).lean();

        const updatedMerchant = await merchant.findByIdAndUpdate(
            req.params.id,
            {
                $set: {
                    txn_email_notifications: {
                        enabled:          enabled          ?? false,
                        recipients:       normalizedRecipients,
                        max_retries:      Number(max_retries) || 3,
                        last_update_time: Number(last_update_time) || 0,
                    },
                    eod_report_recipients: (eod_report_recipients || []).map(e => e.toLowerCase().trim()),
                },
            },
            { new: true, runValidators: true, select: 'txn_email_notifications eod_report_recipients name email' }
        );

        if (!updatedMerchant) {
            return res.error('Merchant not found', 404);
        }

        // Create audit log entry
        if (typeof updatedMerchant.logs === 'function') {
            const newTxnConfig = {
                enabled:          enabled          ?? false,
                recipients:       normalizedRecipients,
                max_retries:      Number(max_retries) || 3,
                last_update_time: Number(last_update_time) || 0,
            };
            const newEodRecipients = (eod_report_recipients || []).map(e => e.toLowerCase().trim());

            updatedMerchant._original = oldMerchant || {};
            updatedMerchant.newDocData = {
                txn_email_notifications: newTxnConfig,
                eod_report_recipients: newEodRecipients,
            };

            updatedMerchant.logs({
                req,
                module_label: 'Merchant Notifications',
                action: 'Update',
                action_description: `Updated notification settings for merchant: ${updatedMerchant.name || req.params.id}`,
                created_by_id: req.user?.id || '',
                created_by_name: req.user?.first_name || '',
                user_role: req.user?.role || '',
            }).catch(err => console.error('updateTxnEmailNotifications audit log failed:', err.message));
        }

        return res.success({
            ...updatedMerchant.txn_email_notifications.toObject(),
            eod_report_recipients: updatedMerchant.eod_report_recipients || [],
        }, 'Notification settings updated successfully');
    } catch (error) { //NOSONAR
        console.error('updateTxnEmailNotifications error:', error);
        return res.error('Internal server error', 500);
    }
};

/**
 * PUT /ga4-tags/byid/:id
 * Updates the ga4Tags configuration for a merchant.
 */
module.exports.updateGa4Tags = async function (req, res) {
    try {
        if (!req.params.id) {
            return res.error('Merchant ID is required', 400);
        }

        const { ga4Tags } = req.body;
        const { validateGa4Tags, normalizeGa4Tags } = require('../utils/ga4-tags-validator');

        const validation = validateGa4Tags(ga4Tags);
        if (!validation.valid) {
            return res.error(validation.error, 400);
        }

        // Normalize tags before saving
        const normalizedTags = normalizeGa4Tags(ga4Tags);

        // Fetch the old document before update for audit logging
        const oldMerchant = await merchant.findById(req.params.id).lean();

        const updatedMerchant = await merchant.findByIdAndUpdate(
            req.params.id,
            { $set: { ga4Tags: normalizedTags } },
            { new: true, runValidators: true, select: 'ga4Tags name email' }
        );

        if (!updatedMerchant) {
            return res.error('Merchant not found', 404);
        }

        // Create audit log entry
        if (typeof updatedMerchant.logs === 'function') {
            updatedMerchant._original = oldMerchant || {};
            updatedMerchant.newDocData = { ga4Tags: normalizedTags };

            updatedMerchant.logs({
                req,
                module_label: 'Analytics (GA4 Tags)',
                action: 'Update',
                action_description: `Updated GA4 tags for merchant: ${updatedMerchant.name || req.params.id}`,
                created_by_id: req.user?.id || '',
                created_by_name: req.user?.first_name || req.user?.name || '',
                user_role: req.user?.role || '',
            }).catch(err => console.error('updateGa4Tags audit log failed:', err.message));
        }

        return res.success({ ga4Tags: updatedMerchant.ga4Tags }, 'GA4 tags updated successfully');
    } catch (error) { //NOSONAR
        console.error('updateGa4Tags error:', error);
        return res.error('Internal server error', 500);
    }
};

/**
 * GET /txn-email-logs/byid/:id
 * Returns paginated order_email_logs for a merchant.
 * Optional query param: ?trans_id= to filter for a specific transaction.
 */
module.exports.getTxnEmailLogs = async function (req, res) {
    try {
        if (!req.params.id) {
            return res.error('Merchant ID is required', 400);
        }

        const merchantData = await merchant.findById(req.params.id, { _id: 1 });
        if (!merchantData) {
            return res.error('Merchant not found', 404);
        }

        const page  = Math.max(1, parseInt(req.query.page)  || 1);
        const limit = Math.min(100, parseInt(req.query.limit) || 20);
        const skip  = (page - 1) * limit;

        const filter = { merchantId: merchantData._id };
        if (req.query.trans_id) {
            filter.trans_id = req.query.trans_id;
        }

        const [logs, total] = await Promise.all([
            OrderEmailLog.find(filter)
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(limit)
                .lean(),
            OrderEmailLog.countDocuments(filter),
        ]);

        return res.success(
            { logs, total, page, limit },
            'Email logs retrieved successfully'
        );
    } catch (error) { //NOSONAR
        console.error('getTxnEmailLogs error:', error);
        return res.error('Internal server error', 500);
    }
};

// ─────────────────────────────────────────────────────────────────────────────

module.exports.saveRegistration = async function (req, res) {
    let data = req.body;
    if (data && data.email_id) {
        // Check if email already exists in merchant_login
        const existingEmail = await merchant_login.findOne({ email: data.email_id });
        if (existingEmail) {
            return res.send({ status: false, message: "Email already exists" });
        }
    }

    let workflow_user = await getWorkflow('', '');

    data.assigned_to = workflow_user;

    //check the status of website
    const url = data.website;
    const curl_response = await isValidWebsite(url);
    if (curl_response == '200') {
        data.website_verified = 'V'
    } else {
        data.website_verified = 'U'
    }

    //encrypt the user details
    if (data.pan_card) {
        data.pan_card = crypto1.aes256Encrypt(data.pan_card);
    }

    let result = await new merchant_registration(data).save();

    let mail = await sendMerchantCompletionEmail(result); // NOSONAR

    res.send({ status: true, id: result._id });
}

/**
 * GET /merchant/ga4-tags/byid/:id
 * Returns the ga4Tags for a merchant.
 */
module.exports.getGa4Tags = async function (req, res) {
    try {
        if (!req.params.id) {
            return res.error('Merchant ID is required', 400);
        }
        const merchantData = await merchant.findById(req.params.id, {
            ga4Tags: 1
        });
        if (!merchantData) {
            return res.error('Merchant not found', 404);
        }
        return res.success({
            ga4Tags: merchantData.ga4Tags || []
        }, 'GA4 tags retrieved successfully');
    } catch (error) { //NOSONAR
        console.error('getGa4Tags error:', error);
        return res.error('Internal server error', 500);
    }
};

module.exports.getTokenConfig = async function (req, res) {
    try {
        if (!req.params.id) {
            return res.error('Merchant ID is required', 400);
        }
        const merchantData = await merchant.findById(req.params.id, {
            use_token_config: 1,
            scenario_1: 1,
            scenario_2: 1,
            max_token_limit: 1,
            is_step_direct: 1
        }).lean();
        if (!merchantData) {
            return res.error('Merchant not found', 404);
        }
        return res.success({
            use_token_config: merchantData.use_token_config === true,
            scenario_1: merchantData.scenario_1 === true,
            scenario_2: merchantData.scenario_2 === true,
            max_token_limit: Number(merchantData.max_token_limit) || 0,
            is_step_direct: merchantData.is_step_direct === true
        }, 'Token config retrieved successfully');
    } catch (error) { //NOSONAR
        console.error('getTokenConfig error:', error);
        return res.error('Internal server error', 500);
    }
};

// ── MCP Access ───────────────────────────────────────────────────────────────
// Per-merchant access to the MCP (agentic payments) server. The collections are
// shared with the MCP server, which only reads mcpMerchantAccess. This panel
// writes mcpMerchantAccess only and treats mcpTools as a read-only catalogue.
// Contract: MCP Access admin-panel handoff (field ownership + rules 1-10).

const MCP_TOOL_FIELDS = {
    _id: 0, name: 1, title: 1, description: 1, group: 1, risk: 1,
    mutating: 1, status: 1, default_access: 1, createdAt: 1, last_synced_at: 1
};
const MCP_ACCESS_CONFLICT = 'MCP access was changed by someone else. Reload and try again.';

// The merchant's mid is read from the merchant document, never from the client,
// so a row can only ever be written for a merchant that exists (rule 7).
async function resolveMcpMerchant(id) {
    if (!id || !mongoose.isValidObjectId(id)) {
        return { failure: ['Merchant ID is required', 400] };
    }
    const merchantData = await merchant.findById(id, { mid: 1, name: 1 }).lean();
    if (!merchantData) {
        return { failure: ['Merchant not found', 404] };
    }
    return { merchantData, mid: String(merchantData.mid || '').trim() };
}

const MCP_KEY_CONFLICT = 'The MCP key was changed by someone else. Reload and try again.';
const MCP_KEY_NOT_ENABLED = 'Turn MCP access on and save before regenerating the token.';
const MCP_KEY_NO_TOOLS = 'The token has no scopes left. Edit its scopes before regenerating it.';

// Who issued or rotated a key. The shared schema has no field for it (updated_by is "last editor",
// which a later tool change would overwrite), so read it from this panel's own audit trail.
async function findMcpKeyIssuer(keyId) {
    if (!KEY_ID_PATTERN.test(String(keyId))) return null;
    try {
        const entry = await AdminLogsModel.findOne(
            { module_label: 'MCP Access', action_description: new RegExp(`^(Issued|Rotated) MCP key ${keyId}\\b`) },
            { created_by_name: 1 }
        ).sort({ createdAt: -1 }).lean();
        return entry?.created_by_name || null;
    } catch (error) { //NOSONAR
        console.error('findMcpKeyIssuer error:', error.message);
        return null;
    }
}

async function buildMcpAccessPayload(mid) {
    // Tools that left the code are never offered (rule 3). key_hash is excluded in the query itself,
    // and the key fields below are copied one by one, so the hash can never reach a response.
    const [row, tools] = await Promise.all([
        mid ? McpMerchantAccess.findOne({ mid }, { key_hash: 0 }).lean() : null,
        McpTool.find({ in_code: true }, MCP_TOOL_FIELDS).sort({ group: 1, name: 1 }).lean()
    ]);
    const live = new Set(tools.map(t => t.name));
    const overrides = (row?.tool_access || []).map(e => ({ tool: e.tool, access: e.access }));
    const hasKey = typeof row?.key_id === 'string' && row.key_id !== '';
    return {
        mid,
        exists: !!row,
        enabled: row?.enabled === true,
        notes: row?.notes || '',
        updated_by: row?.updated_by || '',
        updatedAt: row?.updatedAt || null,
        tool_access: overrides.filter(e => live.has(e.tool)),
        // Overrides for tools no longer in code: not shown, dropped on the next save.
        retired_overrides: overrides.filter(e => !live.has(e.tool)).map(e => e.tool),
        tools,
        // The tools this merchant can use as saved: what a key for it covers.
        allowed_tools: listAllowedTools(row, tools),
        has_key: hasKey,
        // Only the fact that a stored copy exists goes out, never the copy: the screen needs it to know whether
        // "show" can work (a token issued before tokens could be shown has none, and must be regenerated).
        can_reveal: hasKey && !row.key_revoked_at && typeof row.key_token_enc === 'string' && row.key_token_enc !== '',
        key_id: hasKey ? row.key_id : null,
        key_name: hasKey ? row.key_name || null : null,
        key_issued_at: hasKey ? row.key_issued_at || null : null,
        key_revoked_at: hasKey ? row.key_revoked_at || null : null,
        key_issued_by: hasKey ? await findMcpKeyIssuer(row.key_id) : null
    };
}

// updated_by comes from the signed-in admin, never from the request body (rule 8).
const mcpUpdatedBy = (req) => req.user?.email || req.user?.first_name || req.user?.name || String(req.user?.id || '');

// Same stable label as the other self-logging tabs: the x-activity-page header would otherwise win.
// Fire-and-forget: a failed audit write is reported to the console but never fails the request.
function writeMcpAudit(req, merchantData, entry) {
    if (req.headers) delete req.headers['x-activity-page'];
    AdminLogsModel.addLogs({
        req,
        module_id: merchantData._id,
        module_name: 'mcp_merchant_access',
        module_label: 'MCP Access',
        created_by: req.user?.id || null,
        created_by_name: req.user?.first_name || req.user?.name || req.user?.email || '',
        user_role: req.user?.role || '',
        status: 'Success',
        platform: 'Admin Panel',
        ...entry
    }).catch(err => console.error('MCP access audit log failed:', err.message));
}

module.exports.getMcpAccess = async function (req, res) {
    try {
        const resolved = await resolveMcpMerchant(req.params.id);
        if (resolved.failure) {
            return res.error(...resolved.failure);
        }
        return res.success(await buildMcpAccessPayload(resolved.mid), 'MCP access retrieved successfully');
    } catch (error) { //NOSONAR
        console.error('getMcpAccess error:', error);
        return res.error('Internal server error', 500);
    }
};

module.exports.updateMcpAccess = async function (req, res) {
    try {
        const resolved = await resolveMcpMerchant(req.params.id);
        if (resolved.failure) {
            return res.error(...resolved.failure);
        }
        const { merchantData, mid } = resolved;
        if (!mid) {
            return res.badRequest('This merchant has no MID yet. Assign a MID before configuring MCP access.');
        }

        const catalogue = await McpTool.find({ in_code: true }, { name: 1, _id: 0 }).lean();
        const validation = validateMcpAccessPayload(req.body, catalogue.map(t => t.name));
        if (!validation.valid) {
            return res.badRequest(validation.error);
        }
        const { enabled, notes, tool_access, expected_updated_at } = validation.data;

        const existing = await McpMerchantAccess.findOne({ mid }).lean();

        if (expected_updated_at !== undefined) {
            const current = existing?.updatedAt ? new Date(existing.updatedAt).toISOString() : null;
            if (current !== expected_updated_at) {
                return res.error(MCP_ACCESS_CONFLICT, 409);
            }
        }

        // Sorted by tool so the same set of overrides compares equal whatever order it arrives in.
        const byTool = (list) => list.map(e => ({ tool: e.tool, access: e.access })).sort((a, b) => a.tool.localeCompare(b.tool));
        const snapshot = (doc) => ({
            enabled: doc?.enabled === true,
            notes: doc?.notes || '',
            tool_access: byTool(doc?.tool_access || [])
        });
        const before = snapshot(existing);
        const after = { enabled, notes, tool_access: byTool(tool_access) };
        // A retired-tool override only in `before` also shows up here, so it still triggers the cleanup write.
        const changedFields = Object.keys(after).filter(k => JSON.stringify(before[k]) !== JSON.stringify(after[k]));

        // Nothing to write: skip the save and the audit entry.
        if (existing && changedFields.length === 0) {
            return res.success(await buildMcpAccessPayload(mid), 'No changes to save');
        }

        // Only these four fields are ever written here. The key_* fields are deliberately absent:
        // they change only through issueMcpKey / revokeMcpKey, whatever the request body says.
        const fields = { ...after, updated_by: mcpUpdatedBy(req) };

        try {
            if (existing) {
                // Compare-and-set on updatedAt so two admins saving at once cannot silently overwrite each other.
                const filter = existing.updatedAt ? { mid, updatedAt: existing.updatedAt } : { mid };
                const saved = await McpMerchantAccess.findOneAndUpdate(filter, { $set: fields }, { new: true, runValidators: true });
                if (!saved) {
                    return res.error(MCP_ACCESS_CONFLICT, 409);
                }
            } else {
                await McpMerchantAccess.create({ mid, ...fields });
            }
        } catch (writeError) { //NOSONAR
            if (writeError?.code === 11000) {
                return res.error(MCP_ACCESS_CONFLICT, 409);
            }
            throw writeError;
        }

        // Retired-tool overrides are not editable here; the write above drops them. old_data keeps
        // the full previous list, so the audit entry can restore them.
        const live = new Set(catalogue.map(t => t.name));
        const droppedRetired = (existing?.tool_access || []).map(e => e.tool).filter(t => !live.has(t));

        writeMcpAudit(req, merchantData, {
            action: existing ? 'Update' : 'Create',
            action_description: `${existing ? 'Updated' : 'Created'} MCP access for merchant: ${merchantData.name || mid}`,
            changed_fields: changedFields,
            old_data: { mid, ...(existing ? before : {}) },
            new_data: { mid, ...after, ...(droppedRetired.length ? { dropped_retired_tool_overrides: droppedRetired } : {}) }
        });

        return res.success(await buildMcpAccessPayload(mid), 'MCP access saved successfully');
    } catch (error) { //NOSONAR
        console.error('updateMcpAccess error:', error);
        return res.error('Internal server error', 500);
    }
};

// ── MCP key: issue / rotate / revoke ─────────────────────────────────────────
// The key is `vmcp_<key_id>_<secret>`. Only key_id and sha256(secret) are stored; the
// token exists in memory for this one request and in the one-time response. It is never
// passed to the database, the audit log, an error message or console output.

// The request body carries {expected_key_id}: the key the operator was looking at. If it is no
// longer the stored key (someone else rotated or revoked meanwhile), refuse rather than act on a
// key the operator never saw.
async function loadMcpKeyContext(req, res, extraFields = {}) {
    const resolved = await resolveMcpMerchant(req.params.id);
    if (resolved.failure) {
        res.error(...resolved.failure);
        return null;
    }
    if (!resolved.mid) {
        res.badRequest('This merchant has no MID yet. Assign a MID before managing its MCP key.');
        return null;
    }
    const expectedKeyId = parseExpectedKeyId(req.body);
    if (expectedKeyId === false) {
        res.badRequest('expected_key_id must be a key id or null');
        return null;
    }
    const existing = await McpMerchantAccess.findOne(
        { mid: resolved.mid },
        { key_id: 1, key_name: 1, key_revoked_at: 1, enabled: 1, tool_access: 1, ...extraFields }
    ).lean();
    const currentKeyId = existing?.key_id || null;
    if (expectedKeyId !== undefined && expectedKeyId !== currentKeyId) {
        res.error(MCP_KEY_CONFLICT, 409);
        return null;
    }
    return { ...resolved, existing, currentKeyId };
}

const mcpCatalogue = () => McpTool.find({ in_code: true }, { name: 1, status: 1, default_access: 1, _id: 0 }).lean();

/**
 * Generate a token, or regenerate the active one.
 *
 * A NEW token (none yet, or the last one revoked) is created like a personal access token: the body
 * carries a name and the scopes it may use. Both are validated, the merchant is switched on, and the
 * scopes are saved as the merchant's access list, which is what the MCP server enforces.
 *
 * An ACTIVE token is only ever regenerated: a new secret, the same name and the same scopes. Its scopes are
 * changed with updateMcpKeyScopes; its name is fixed (revoke it and generate a new token to rename).
 */
module.exports.issueMcpKey = async function (req, res) {
    try {
        const context = await loadMcpKeyContext(req, res);
        if (!context) return;
        const { merchantData, mid, existing, currentKeyId } = context;

        const rotating = !!currentKeyId && !existing.key_revoked_at;
        const catalogue = await mcpCatalogue();

        let name;
        let toolAccess = null;
        let allowedTools;
        if (rotating) {
            if (req.body?.name !== undefined || req.body?.scopes !== undefined) {
                return res.badRequest('Regenerating keeps the token\'s name and scopes. Edit the scopes on the token, or revoke it and generate a new token.');
            }
            // Regenerating keeps the saved access list, which must still let the merchant use a tool.
            if (existing.enabled !== true) return res.error(MCP_KEY_NOT_ENABLED, 409);
            allowedTools = listAllowedTools(existing, catalogue);
            if (!allowedTools.length) return res.error(MCP_KEY_NO_TOOLS, 409);
            name = existing.key_name || DEFAULT_TOKEN_NAME;
        } else {
            if (req.body?.scopes === undefined) {
                return res.badRequest('Name the token and select its scopes to generate it.');
            }
            const named = validateTokenName(req.body?.name);
            if (!named.valid) return res.badRequest(named.error);
            const scoped = validateScopes(req.body.scopes, catalogue);
            if (!scoped.valid) return res.badRequest(scoped.error);
            name = named.name;
            toolAccess = scopesToToolAccess(scoped.scopes, catalogue);
            allowedTools = scoped.scopes;
        }

        const { token, keyId, keyHash } = generateMerchantKey();
        const issuedAt = new Date();
        // key_hash is what the MCP server checks. key_token_enc is the token encrypted, so an admin can show it again.
        const keyFields = { key_id: keyId, key_hash: keyHash, key_token_enc: await sealToken(token), key_issued_at: issuedAt, key_name: name, updated_by: mcpUpdatedBy(req) };

        try {
            if (!existing) {
                // First time for this merchant: scopes were given (checked above), so enabling it and keying it are one act.
                await McpMerchantAccess.create({ mid, enabled: true, tool_access: toolAccess, ...keyFields });
            } else {
                // Compare-and-set on the key we just read: two admins issuing at once cannot both win. Regenerating
                // also requires the merchant to still be switched on.
                const filter = currentKeyId ? { mid, key_id: currentKeyId } : { mid, key_id: { $exists: false } };
                const result = await McpMerchantAccess.updateOne(
                    rotating ? { ...filter, enabled: true } : filter,
                    {
                        $set: { ...keyFields, ...(rotating ? {} : { enabled: true, tool_access: toolAccess }) },
                        $unset: { key_revoked_at: 1 }
                    }
                );
                if (!result.matchedCount) {
                    return res.error(MCP_KEY_CONFLICT, 409);
                }
            }
        } catch (writeError) { //NOSONAR
            if (writeError?.code === 11000) {
                return res.error(MCP_KEY_CONFLICT, 409);
            }
            throw writeError;
        }

        writeMcpAudit(req, merchantData, {
            action: rotating ? 'Update' : 'Create',
            action_description: `${rotating ? 'Rotated' : 'Issued'} MCP key ${keyId} for merchant: ${merchantData.name || mid}`,
            changed_fields: ['key_id', 'key_issued_at', 'key_name', ...(rotating ? [] : ['enabled', 'tool_access'])],
            old_data: { mid, key_id: currentKeyId, key_name: existing?.key_name || null, key_revoked_at: existing?.key_revoked_at || null },
            // The scopes the token was given, for the audit trail. The token itself is never recorded.
            new_data: { mid, key_id: keyId, key_name: name, key_issued_at: issuedAt, allowed_tools: allowedTools }
        });

        // The only response that ever carries the token: keep it out of caches and out of the central logger.
        res.locals.sensitiveResponse = true;
        res.set('Cache-Control', 'no-store');
        return res.success({ ...(await buildMcpAccessPayload(mid)), token }, rotating ? 'MCP key rotated' : 'MCP key issued');
    } catch (error) { //NOSONAR
        console.error('issueMcpKey error:', error.name, error.message);
        return res.error('Internal server error', 500);
    }
};

module.exports.revokeMcpKey = async function (req, res) {
    try {
        const context = await loadMcpKeyContext(req, res);
        if (!context) return;
        const { merchantData, mid, existing, currentKeyId } = context;

        if (!currentKeyId) {
            return res.badRequest('This merchant has no MCP key to revoke.');
        }
        // Already revoked: nothing to change, so keep the original revoked date and write no audit entry.
        if (existing.key_revoked_at) {
            return res.success(await buildMcpAccessPayload(mid), 'MCP key was already revoked');
        }

        // key_id and key_hash stay on record; key_revoked_at is set. The recoverable copy of the token is removed:
        // a dead token has no reason to stay readable.
        const revokedAt = new Date();
        const result = await McpMerchantAccess.updateOne(
            { mid, key_id: currentKeyId, key_revoked_at: null },
            { $set: { key_revoked_at: revokedAt, updated_by: mcpUpdatedBy(req) }, $unset: { key_token_enc: 1 } }
        );
        if (!result.matchedCount) {
            return res.error(MCP_KEY_CONFLICT, 409);
        }

        writeMcpAudit(req, merchantData, {
            action: 'Deactivate',
            action_description: `Revoked MCP key ${currentKeyId} for merchant: ${merchantData.name || mid}`,
            changed_fields: ['key_revoked_at'],
            old_data: { mid, key_id: currentKeyId, key_revoked_at: null },
            new_data: { mid, key_id: currentKeyId, key_revoked_at: revokedAt }
        });

        return res.success(await buildMcpAccessPayload(mid), 'MCP key revoked');
    } catch (error) { //NOSONAR
        console.error('revokeMcpKey error:', error.name, error.message);
        return res.error('Internal server error', 500);
    }
};

const MCP_KEY_REVOKED = 'This token was revoked. Generate a new token.';
const MCP_KEY_NOT_SHOWABLE = 'This token was issued before tokens could be shown again. Regenerate it to get a token you can copy.';
const MCP_KEY_UNREADABLE = 'The stored copy of this token could not be read. Regenerate it to get a token you can copy.';
const MCP_SCOPES_NOT_ENABLED = 'Turn MCP access on before changing the token\'s scopes.';

/**
 * Show the active token again. The stored copy is opened only if it is this key's token and its secret
 * hashes to the stored key_hash, so what an admin sees is exactly what authenticates. Every view is audited,
 * and the response is kept out of caches and the central logger, like the one that issued it.
 */
module.exports.revealMcpKey = async function (req, res) {
    try {
        const context = await loadMcpKeyContext(req, res, { key_hash: 1, key_token_enc: 1 });
        if (!context) return;
        const { merchantData, mid, existing, currentKeyId } = context;

        if (!currentKeyId) {
            return res.badRequest('This merchant has no MCP token to show.');
        }
        if (existing.key_revoked_at) {
            return res.error(MCP_KEY_REVOKED, 409);
        }
        if (!existing.key_token_enc) {
            return res.error(MCP_KEY_NOT_SHOWABLE, 409);
        }
        const token = await openToken(existing.key_token_enc, { keyId: currentKeyId, keyHash: existing.key_hash });
        if (!token) {
            return res.error(MCP_KEY_UNREADABLE, 409);
        }

        writeMcpAudit(req, merchantData, {
            action: 'View',
            action_description: `Viewed MCP key ${currentKeyId} for merchant: ${merchantData.name || mid}`,
            changed_fields: [],
            old_data: { mid, key_id: currentKeyId },
            new_data: { mid, key_id: currentKeyId }
        });

        res.locals.sensitiveResponse = true;
        res.set('Cache-Control', 'no-store');
        return res.success({ key_id: currentKeyId, token }, 'MCP token');
    } catch (error) { //NOSONAR
        console.error('revealMcpKey error:', error.name, error.message);
        return res.error('Internal server error', 500);
    }
};

/**
 * Change which tools the active token covers, without touching the token. Scopes are the merchant's saved
 * access list (see mcp-token.js), so a tool added to the catalogue later can be ticked on the same token.
 * Every catalogue tool gets an explicit ALLOW or DENY, as when the token was generated.
 */
module.exports.updateMcpKeyScopes = async function (req, res) {
    try {
        const context = await loadMcpKeyContext(req, res, { updatedAt: 1 });
        if (!context) return;
        const { merchantData, mid, existing, currentKeyId } = context;

        const revision = parseExpectedUpdatedAt(req.body);
        if (!revision.valid) {
            return res.badRequest(revision.error);
        }
        if (!currentKeyId) {
            return res.badRequest('This merchant has no MCP token to edit.');
        }
        if (existing.key_revoked_at) {
            return res.error(MCP_KEY_REVOKED, 409);
        }
        if (existing.enabled !== true) {
            return res.error(MCP_SCOPES_NOT_ENABLED, 409);
        }
        if (revision.value !== undefined) {
            const current = existing.updatedAt ? new Date(existing.updatedAt).toISOString() : null;
            if (current !== revision.value) {
                return res.error(MCP_ACCESS_CONFLICT, 409);
            }
        }

        const catalogue = await mcpCatalogue();
        const scoped = validateScopes(req.body?.scopes, catalogue);
        if (!scoped.valid) {
            return res.badRequest(scoped.error);
        }

        const before = listAllowedTools(existing, catalogue);
        const after = catalogue.map(t => t.name).filter(name => scoped.scopes.includes(name));
        const added = after.filter(t => !before.includes(t));
        const removed = before.filter(t => !after.includes(t));
        if (!added.length && !removed.length) {
            return res.success(await buildMcpAccessPayload(mid), 'No changes to save');
        }

        // Compare-and-set on the key and the revision we read: a revoke, a regenerate, a switch-off or another
        // admin's save in between makes this write miss instead of overwriting.
        const filter = { mid, key_id: currentKeyId, key_revoked_at: null, enabled: true, ...(existing.updatedAt ? { updatedAt: existing.updatedAt } : {}) };
        const result = await McpMerchantAccess.updateOne(
            filter,
            { $set: { tool_access: scopesToToolAccess(scoped.scopes, catalogue), updated_by: mcpUpdatedBy(req) } }
        );
        if (!result.matchedCount) {
            return res.error(MCP_KEY_CONFLICT, 409);
        }

        writeMcpAudit(req, merchantData, {
            action: 'Update',
            action_description: `Updated scopes of MCP key ${currentKeyId} for merchant: ${merchantData.name || mid}`,
            changed_fields: ['tool_access'],
            old_data: { mid, key_id: currentKeyId, allowed_tools: before },
            new_data: { mid, key_id: currentKeyId, allowed_tools: after, added, removed }
        });

        return res.success(await buildMcpAccessPayload(mid), 'MCP token scopes updated');
    } catch (error) { //NOSONAR
        console.error('updateMcpKeyScopes error:', error.name, error.message);
        return res.error('Internal server error', 500);
    }
};

// ---- Terminals -------------------------------------------------------------
// Same "terminals" collection the merchant panel writes (merchant_service.createterminal),
// so the field names and caps below must stay in sync with it.
const TERMINAL_STATUSES = ['A', 'R', 'S'];
const TERMINAL_TEXT_CAPS = [['narration', 100], ['description', 500]];
const TERMINAL_LOGO_TYPES = ['image/jpeg', 'image/png', 'image/gif'];
const TERMINAL_LOGO_MAX_BYTES = 2 * 1024 * 1024;

// Older merchant-panel builds saved the whole select option, e.g.
// '{"id":"A","itemName":"Approved"}', instead of the code, and the auto-created
// "Default" terminal (test booking) used to be saved with status: true. Read every shape.
function normalizeTerminalStatus(status) {
    if (status === true || status === 'true') return 'A';
    if (status === false || status === 'false') return 'R';
    if (status && typeof status === 'object') return status.id || '';
    if (typeof status === 'string' && status.trim().startsWith('{')) {
        try {
            return JSON.parse(status).id || '';
        } catch (e) { //NOSONAR
            return status;
        }
    }
    return status || '';
}

module.exports.getMerchantTerminals = async function (req, res) {
    try {
        const merchantId = req.params.id;
        if (!merchantId || !mongoose.Types.ObjectId.isValid(merchantId)) {
            return res.error('Invalid merchant ID', 400);
        }
        const pagesize = Math.min(Math.max(parseInt(req.query.pagesize, 10) || 10, 1), 100);
        const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
        const filter = { merchant: merchantId };

        const [items, totalItems] = await Promise.all([
            terminal.find(filter, {
                name: 1, api_key: 1, website: 1, color: 1, narration: 1, description: 1,
                status: 1, createdAt: 1, updatedAt: 1,
                'terminal_logo.contentType': 1
            }).sort({ createdAt: -1 }).skip((page - 1) * pagesize).limit(pagesize).lean(),
            terminal.countDocuments(filter)
        ]);

        const data = items.map(({ terminal_logo, ...t }) => ({
            ...t,
            status: normalizeTerminalStatus(t.status),
            has_logo: !!terminal_logo?.contentType
        }));

        return res.success(data, 'Terminals retrieved successfully', {
            currentPage: page,
            limit: pagesize,
            totalPages: Math.ceil(totalItems / pagesize) || 1,
            totalItems
        });
    } catch (error) { //NOSONAR
        console.error('getMerchantTerminals error:', error);
        return res.error('Internal server error', 500);
    }
};

module.exports.saveMerchantTerminal = async function (req, res) { // NOSONAR
    try {
        const merchantId = req.params.id;
        if (!merchantId || !mongoose.Types.ObjectId.isValid(merchantId)) {
            return res.error('Invalid merchant ID', 400);
        }
        const body = req.body || {};
        const terminalId = body._id;
        if (terminalId && !mongoose.Types.ObjectId.isValid(terminalId)) {
            return res.error('Invalid terminal ID', 400);
        }

        const name = String(body.name ?? '').trim();
        const website = String(body.website ?? '').trim();
        if (!name) return res.error('Terminal name is required', 400);
        if (name.length > 50) return res.error('Terminal name must not exceed 50 characters', 400);
        if (!website) return res.error('Website is required', 400);

        const status = normalizeTerminalStatus(body.status) || 'A';
        if (!TERMINAL_STATUSES.includes(status)) {
            return res.error('Invalid status', 400);
        }

        // Only these fields are writable; merchant and api_key are never taken from the client.
        const data = { name, website, status };
        if (body.color) data.color = String(body.color);
        for (const [field, max] of TERMINAL_TEXT_CAPS) {
            if (body[field] !== undefined) {
                data[field] = String(body[field] ?? '').trim();
                if (data[field].length > max) {
                    return res.error(`${field.charAt(0).toUpperCase() + field.slice(1)} must not exceed ${max} characters`, 400);
                }
            }
        }

        const uploadedFile = req.files?.terminal_logo;
        if (uploadedFile) {
            if (uploadedFile.size > TERMINAL_LOGO_MAX_BYTES || uploadedFile.truncated) {
                return res.error('Logo file size must be less than 2MB', 400);
            }
            const fileData = await readUploadedFileBuffer(uploadedFile);
            // The type comes from the file's bytes, not its name or the client's mimetype:
            // a JPEG saved as "logo.png" is still stored (and served) as image/jpeg.
            const contentType = fileData && TERMINAL_LOGO_TYPES.find(type => isValidImageSignature(fileData, type));
            if (!contentType) {
                return res.error('Invalid logo. Only JPEG, PNG and GIF images are allowed', 400);
            }
            data.terminal_logo = { data: fileData, contentType };
        }

        const merchantExists = await merchant.exists({ _id: merchantId });
        if (!merchantExists) {
            return res.error('Merchant not found', 404);
        }

        let saved;
        if (terminalId) {
            // Scoped to the merchant so one merchant's tab can't edit another's terminal.
            saved = await terminal.findOneAndUpdate(
                { _id: terminalId, merchant: merchantId },
                { $set: data },
                { new: true, projection: { terminal_logo: 0 } }
            ).lean();
            if (!saved) return res.error('Terminal not found', 404);
        } else {
            const created = await new terminal({ ...data, merchant: merchantId }).save();
            const { terminal_logo, ...rest } = created.toObject();
            saved = rest;
        }

        return res.success(saved, terminalId ? 'Terminal updated successfully' : 'Terminal created successfully');
    } catch (error) { //NOSONAR
        console.error('saveMerchantTerminal error:', error);
        return res.error('Internal server error', 500);
    }
};

module.exports.fetchTerminalLogo = async function (req, res) {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.send('');
        }
        const data = await terminal.findById(req.params.id, { terminal_logo: 1 }).lean();
        if (data?.terminal_logo?.data && TERMINAL_LOGO_TYPES.includes(data.terminal_logo.contentType)) {
            res.writeHead(200, { 'Content-Type': data.terminal_logo.contentType });
            return res.end(data.terminal_logo.data.buffer ?? data.terminal_logo.data, 'binary');
        }
        // No logo stored — empty body so <img> falls back to the placeholder
        return res.send('');
    } catch (error) { //NOSONAR
        return res.send('');
    }
};

// ---- Velocity & Monitoring → Block Terminal Refund ---------------------------
// Stored on the merchant document like every other velocity rule:
//   merchant.monitoring.restrictterminalrefund = [{ value: <terminal api_key>, blocked_at }]
// A terminal whose api_key is in that list has refunds blocked. The hosted page reads the
// same list on every refund (payflow_new_hostpage src/middleware/refundAccess.js).
// The terminals collection is only read here, never written.
const TERMINAL_REFUND_RULE_KEY = 'restrictterminalrefund';
const TERMINAL_REFUND_RULE_PATH = `monitoring.${TERMINAL_REFUND_RULE_KEY}`;

/** api_key → blocked_at (or null) for every well-formed entry of the merchant's rule. */
function refundBlockedTerminals(merchantDoc) {
    const rules = merchantDoc?.monitoring?.[TERMINAL_REFUND_RULE_KEY];
    const blocked = new Map();
    if (!Array.isArray(rules)) return blocked;
    for (const rule of rules) {
        if (rule && typeof rule.value === 'string' && rule.value) {
            blocked.set(rule.value, rule.blocked_at || null);
        }
    }
    return blocked;
}

module.exports.getTerminalRefundBlocks = async function (req, res) {
    try {
        const merchantId = req.params.id;
        if (typeof merchantId !== 'string' || !mongoose.Types.ObjectId.isValid(merchantId)) {
            return res.error('Invalid merchant ID', 400);
        }
        const pagesize = Math.min(Math.max(parseInt(req.query.pagesize, 10) || 10, 1), 100);
        const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
        const filter = { merchant: merchantId };

        const merchantDoc = await merchant.findById(merchantId, { [TERMINAL_REFUND_RULE_PATH]: 1 }).lean();
        if (!merchantDoc) {
            return res.error('Merchant not found', 404);
        }
        const blocked = refundBlockedTerminals(merchantDoc);
        const blockedKeys = [...blocked.keys()];

        // ?blocked=true  → only the blocked terminals (View Rules)
        // ?blocked=false → only the terminals that can still be blocked (Add Rules)
        // anything else  → all of the merchant's terminals
        let listFilter = filter;
        if (req.query.blocked === 'true') listFilter = { ...filter, api_key: { $in: blockedKeys } };
        else if (req.query.blocked === 'false') listFilter = { ...filter, api_key: { $nin: blockedKeys } };

        // Counted against the merchant's real terminals, so a stale api_key left in the
        // rule (terminal removed outside the panel) is not shown as a blocked terminal.
        const [items, listedItems, totalCount, blockedCount] = await Promise.all([
            terminal.find(listFilter, { name: 1, api_key: 1, status: 1 })
                .sort({ createdAt: -1, _id: -1 })
                .skip((page - 1) * pagesize)
                .limit(pagesize)
                .lean(),
            terminal.countDocuments(listFilter),
            terminal.countDocuments(filter),
            blockedKeys.length ? terminal.countDocuments({ ...filter, api_key: { $in: blockedKeys } }) : 0
        ]);

        const terminals = items.map((t) => ({
            _id: t._id,
            name: t.name,
            api_key: t.api_key,
            status: normalizeTerminalStatus(t.status),
            refund_blocked: blocked.has(t.api_key),
            refund_blocked_at: blocked.get(t.api_key) || null
        }));

        return res.success(
            { terminals, blocked_count: blockedCount, total_count: totalCount },
            'Terminals retrieved successfully',
            {
                currentPage: page,
                limit: pagesize,
                totalPages: Math.ceil(listedItems / pagesize) || 1,
                totalItems: listedItems
            }
        );
    } catch (error) { //NOSONAR
        console.error('getTerminalRefundBlocks error:', error);
        return res.error('Internal server error', 500);
    }
};

module.exports.setTerminalRefundBlock = async function (req, res) {
    try {
        const merchantId = req.params.id;
        if (typeof merchantId !== 'string' || !mongoose.Types.ObjectId.isValid(merchantId)) {
            return res.error('Invalid merchant ID', 400);
        }
        const { terminal_id: terminalId, blocked } = req.body || {};
        if (typeof terminalId !== 'string' || !mongoose.Types.ObjectId.isValid(terminalId)) {
            return res.error('Invalid terminal ID', 400);
        }
        // Strict boolean only: a string such as "false" is truthy and must never be read as "block".
        if (typeof blocked !== 'boolean') {
            return res.error('blocked must be true or false', 400);
        }

        // The api_key is always resolved from the merchant's own terminal, never taken from
        // the request, so only a real terminal of this merchant can be put in the rule.
        const term = await terminal.findOne(
            { _id: terminalId, merchant: merchantId },
            { name: 1, api_key: 1 }
        ).lean();
        if (!term) {
            return res.error('Terminal not found', 404);
        }
        const apiKey = term.api_key ? String(term.api_key) : '';
        if (!apiKey) {
            return res.error('Terminal has no API key', 400);
        }

        // Single-entry $push / $pull on the rule's own path: unlike the other velocity rules
        // (which send the whole monitoring object back), this cannot overwrite a rule that
        // someone else changed in the meantime.
        if (blocked) {
            // $push cannot create a field under "monitoring: null" (matches missing too).
            await merchant.updateOne({ _id: merchantId, monitoring: null }, { $set: { monitoring: {} } });
            await merchant.updateOne(
                { _id: merchantId, [`${TERMINAL_REFUND_RULE_PATH}.value`]: { $ne: apiKey } }, // no duplicate entries
                { $push: { [TERMINAL_REFUND_RULE_PATH]: { value: apiKey, blocked_at: new Date() } } }
            );
        } else {
            await merchant.updateOne({ _id: merchantId }, { $pull: { [TERMINAL_REFUND_RULE_PATH]: { value: apiKey } } });
        }

        // Answer with what is actually stored now, not with what was asked for.
        const merchantDoc = await merchant.findById(merchantId, { [TERMINAL_REFUND_RULE_PATH]: 1 }).lean();
        if (!merchantDoc) {
            return res.error('Merchant not found', 404);
        }
        const stored = refundBlockedTerminals(merchantDoc);
        const isBlocked = stored.has(apiKey);
        if (isBlocked !== blocked) {
            return res.error('Failed to update terminal refund block', 500);
        }

        return res.success(
            {
                _id: term._id,
                name: term.name,
                refund_blocked: isBlocked,
                refund_blocked_at: stored.get(apiKey) || null
            },
            blocked ? 'Refund blocked for this terminal' : 'Refund unblocked for this terminal'
        );
    } catch (error) { //NOSONAR
        console.error('setTerminalRefundBlock error:', error);
        return res.error('Internal server error', 500);
    }
};

/**
 * PUT /merchant/skip-status-check-rate-limit/byid/:id   body: { enabled: true | false }
 *
 * The only writer of merchants.skip_status_check_rate_limit (see utils/status-check-flag.js).
 * Route-gated by the Edit permission on Merchant List. Internal: nothing merchant-facing reads it.
 */
module.exports.setSkipStatusCheckRateLimit = async function (req, res) {
    try {
        const merchantId = req.params.id;
        if (typeof merchantId !== 'string' || !mongoose.Types.ObjectId.isValid(merchantId)) {
            return res.error('Invalid merchant ID', 400);
        }
        const enabled = req.body?.enabled;
        // Strict boolean only: Mongoose would cast "true" or 1 to true on a Boolean path, which would
        // switch the limit OFF for a request that was never meant to.
        if (typeof enabled !== 'boolean') {
            return res.error('enabled must be true or false', 400);
        }

        const before = await merchant.findById(merchantId, { mid: 1, name: 1, [STATUS_CHECK_FLAG]: 1 }).lean();
        if (!before) {
            return res.error('Merchant not found', 404);
        }
        const wasEnabled = before[STATUS_CHECK_FLAG] === true;

        if (wasEnabled !== enabled) {
            const { matched } = await merchant.setSkipStatusCheckRateLimit(merchantId, enabled);
            if (!matched) {
                return res.error('Merchant not found', 404);
            }
        }

        // Answer with what is actually stored now, not with what was asked for.
        const after = await merchant.findById(merchantId, { [STATUS_CHECK_FLAG]: 1 }).lean();
        if (!after) {
            return res.error('Merchant not found', 404);
        }
        const stored = after[STATUS_CHECK_FLAG] === true;
        if (stored !== enabled) {
            return res.error('Failed to update the status check rate limit setting', 500);
        }

        if (wasEnabled !== enabled) {
            if (req.headers) delete req.headers['x-activity-page']; // keep the stable label below
            AdminLogsModel.addLogs({
                req,
                module_id: before._id,
                module_name: 'merchant',
                module_label: 'Status Check Rate Limit',
                created_by: req.user?.id || null,
                created_by_name: req.user?.first_name || req.user?.name || req.user?.email || '',
                user_role: req.user?.role || '',
                status: 'Success',
                platform: 'Admin Panel',
                action: 'Update',
                action_description: `${enabled ? 'Switched ON' : 'Switched OFF'} status check rate limit skip for merchant: ${before.name || before.mid || merchantId}`,
                changed_fields: [STATUS_CHECK_FLAG],
                old_data: { mid: before.mid, [STATUS_CHECK_FLAG]: wasEnabled },
                new_data: { mid: before.mid, [STATUS_CHECK_FLAG]: enabled }
            }).catch(err => console.error('setSkipStatusCheckRateLimit audit log failed:', err.message));
        }

        return res.success(
            { [STATUS_CHECK_FLAG]: stored, changed: wasEnabled !== enabled },
            enabled ? 'Status check rate limit is now skipped for this merchant' : 'Status check rate limit is enforced for this merchant'
        );
    } catch (error) { //NOSONAR
        console.error('setSkipStatusCheckRateLimit error:', error);
        return res.error('Internal server error', 500);
    }
};

async function isValidWebsite(url) {
    try {
        // Validate URL format first
        const urlObj = new URL(url);
        if (!['http:', 'https:'].includes(urlObj.protocol)) {
            return '000';
        }

        const response = await axios.head(url, {
            timeout: 3000,
            maxRedirects: 5,
            validateStatus: () => true // Accept any status to check it manually
        });

        return response.status === 200 ? '200' : '000';

    } catch (error) { //NOSONAR
        return '000';
    }
}



