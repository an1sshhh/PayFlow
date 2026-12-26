/* eslint-disable no-console */
'use strict';

const mongoose = require('mongoose');
const { processMerchant } = require('../sevices/txn_notification');

// Read-only merchant schema — strict:false so all fields including
// txn_email_notifications are readable without redefining the full schema
let MerchantModel;
try {
    MerchantModel = mongoose.model('Merchant');
} catch (e) {
    const merchantSchema = new mongoose.Schema({}, { strict: false });
    MerchantModel = mongoose.model('Merchant', merchantSchema, 'merchants');
}

/**
 * Main entry point called by app_txn_notify.js.
 * Fetches all merchants with email notifications enabled and processes
 * each one in parallel (failures in one merchant do not stop others).
 *
 * @returns {{ status: 'success' | 'partial' | 'failed', processed: number, failed: number }}
 */
module.exports.execute = async function execute() {
    const merchants = await MerchantModel.find(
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

    if (!merchants || merchants.length === 0) {
        return { status: 'success', processed: 0, failed: 0 };
    }


    const results = await Promise.allSettled(
        merchants.map((merchant) => processMerchant(merchant))
    );

    let failed = 0;
    results.forEach((result, i) => {
        if (result.status === 'rejected') {
            failed++;
            console.error(
                `[TXN_NOTIFY] Merchant ${merchants[i].mid} failed:`,
                result.reason?.message || result.reason
            );
        }
    });

    const processed = merchants.length - failed;
    const status = failed === 0 ? 'success' : processed === 0 ? 'failed' : 'partial';

    return { status, processed, failed };
};
