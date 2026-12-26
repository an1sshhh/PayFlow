const gatewayTransactionDBO = require('../../database/dbo/gatewayTransactionDBO.js');
const { findPaymentById } = require('../../database/dbo/paymentDBO.js');
const { findRefundByGatewayRefundRef } = require('../../database/dbo/refundDBO.js');
const { withTransaction } = require('../../database/index.js');
const Gateway = require('../../database/models/gateway.js');
const { logType } = require('../../shared/loggers/types.js');
const { systemContext } = require('../../shared/utils/context.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const { formatMinor } = require('../../shared/utils/money.js');
const { ok, fail } = require('../../shared/utils/serviceResult.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { StepStatus } = require('../../types/stepStatus.js');
const { GatewayFactory } = require('../payment/gateways/GatewayFactory.js');
const { listUsableMerchants, resolveMerchantClient } = require('../payment/gateways/merchantClients.js');
const stateMachine = require('../payment/stateMachine.js');

/**
 * Transaction sync: refreshes gateway_transactions, the records settlements are generated from,
 * with what the acquirers report. Run by the recurring job of ./jobs.js. It takes no lock: the
 * writes merge (gatewayTransactionDBO), so an overlapping run or a webhook cannot undo a newer state.
 */

const DEFAULT_PERIOD_MS = 24 * 60 * 60 * 1000;
const MAX_PERIOD_MS = 31 * DEFAULT_PERIOD_MS;

function validationFailure(message, path) {
	return fail(HttpStatus.BAD_REQUEST, message, ErrorCodes.VALIDATION_ERROR, { issues: [{ path, message }] });
}

/**
 * Pulls the acquirers' own records of a period into gateway_transactions (client.syncTransactions;
 * Razorpay: GET /payments and GET /refunds), so that settlements are generated from what the
 * ACQUIRER says - including fees and taxes it reported after the capture. One gateway that cannot be
 * read never stops the others.
 *
 * @param {string[]} gatewayCodes
 * @param {Date} periodStart
 * @param {Date} periodEnd
 * @param {string} requestId
 * @returns {Promise<{ gatewayCode: string, status: 'SYNCED'|'SKIPPED'|'FAILED', payments?: number,
 *           refunds?: number, requests?: number, reason?: string,
 *           merchants?: { merchantId: string, status: string, payments?: number, refunds?: number,
 *           requests?: number, reason?: string }[] }[]>} `merchants`: per merchant account, for a
 *          gateway whose merchants bring their own credentials (Razorpay)
 */
async function syncCodes(gatewayCodes, periodStart, periodEnd, requestId) {
	const results = [];
	for (const gatewayCode of gatewayCodes) {
		if (!GatewayFactory.has(gatewayCode)) {
			results.push({ gatewayCode, status: 'SKIPPED', reason: 'no client registered' });
			continue;
		}
		const client = GatewayFactory.getClient(gatewayCode);
		if (client.usesMerchantCredentials) {
			results.push(await syncPerMerchant(gatewayCode, periodStart, periodEnd, requestId));
			continue;
		}
		if (!client.isConfigured()) {
			results.push({
				gatewayCode,
				status: 'SKIPPED',
				reason: client.configurationStatus()?.status ?? 'not configured',
			});
			continue;
		}
		results.push({ gatewayCode, ...(await syncOne(client, gatewayCode, periodStart, periodEnd, requestId)) });
	}
	return results;
}

/** @private one client's syncTransactions as `{ status, payments?, refunds?, requests?, reason? }` */
async function syncOne(client, gatewayCode, periodStart, periodEnd, requestId, merchantId) {
	const startedAt = new Date();
	try {
		const summary = await client.syncTransactions(requestId, { from: periodStart, to: periodEnd });
		if (summary === null || summary === undefined) {
			return { status: 'SKIPPED', reason: 'the client does not support transaction sync' };
		}
		await reportExternalRefunds(gatewayCode, merchantId, startedAt, requestId);
		return { status: 'SYNCED', ...summary };
	} catch (error) {
		const reason = String(error?.message ?? error).slice(0, 300);
		extraLogger(
			requestId,
			{ gatewayCode, merchantId: merchantId ?? undefined },
			{ message: 'transaction sync failed', reason },
			StepStatus.GATEWAY_SYNC_FAILED,
			logType.warn
		);
		return { status: 'FAILED', reason };
	}
}

/**
 * @private Refunds made outside PayFlow (in the acquirer's own dashboard) are settled like any other,
 * but the payment and the ledger do not know them. Each one is told once: a payment event and a
 * warning. Nothing is booked from it.
 */
async function reportExternalRefunds(gatewayCode, merchantId, syncedSince, requestId) {
	const rows = await gatewayTransactionDBO.listUnreportedExternalRefunds({ gatewayCode, merchantId, syncedSince });
	for (const row of rows) {
		const payment = await findPaymentById(row.paymentId, { merchantId: row.merchantId });
		if (!payment || (await findRefundByGatewayRefundRef(gatewayCode, row.gatewayRefundRef))) continue;
		const amount = formatMinor(row.amount, row.currency);
		const data = { gatewayRefundRef: row.gatewayRefundRef, amount: row.amount, currency: row.currency };
		const reported = await withTransaction(async (session) => {
			if (!(await gatewayTransactionDBO.markExternalRefundReported(row._id, { session }))) return false;
			await stateMachine.recordEvent(
				payment,
				{
					type: StepStatus.EXTERNAL_REFUND_DETECTED,
					gatewayCode,
					message: `Refund of ${amount} was made at ${gatewayCode} outside PayFlow; the payment's refundable amount does not include it`,
					data,
				},
				systemContext(requestId, 'transaction-sync'),
				{ session }
			);
			return true;
		});
		if (!reported) continue;
		extraLogger(
			requestId,
			{ merchantId: payment.merchantId, paymentId: payment._id, gatewayCode },
			{ message: 'a refund was made at the acquirer outside PayFlow', ...data },
			StepStatus.EXTERNAL_REFUND_DETECTED,
			logType.warn
		);
	}
}

/**
 * @private A gateway whose merchants bring their own accounts: every merchant with ACTIVE, verified
 * credentials is synced with ITS client (the records are tagged with that merchant), one after the
 * other; one that fails never stops the others. The gateway's result adds up the merchants':
 * SYNCED when none failed, FAILED when one did, SKIPPED when there was no merchant to sync.
 */
async function syncPerMerchant(gatewayCode, periodStart, periodEnd, requestId) {
	const merchantIds = await listUsableMerchants(gatewayCode);
	if (merchantIds.length === 0) return { gatewayCode, status: 'SKIPPED', reason: 'no merchant credentials' };

	const merchants = [];
	for (const merchantId of merchantIds) {
		const resolved = await resolveMerchantClient(gatewayCode, merchantId);
		if (!resolved.ok) {
			merchants.push({ merchantId, status: 'SKIPPED', reason: resolved.reason });
			continue;
		}
		merchants.push({
			merchantId,
			...(await syncOne(resolved.client, gatewayCode, periodStart, periodEnd, requestId, merchantId)),
		});
	}
	const synced = merchants.filter((merchant) => merchant.status === 'SYNCED');
	const failed = merchants.filter((merchant) => merchant.status === 'FAILED');
	const total = (key) => synced.reduce((sum, merchant) => sum + (merchant[key] ?? 0), 0);
	const result = { gatewayCode, payments: total('payments'), refunds: total('refunds'), requests: total('requests') };
	if (failed.length > 0) {
		return {
			...result,
			status: 'FAILED',
			reason: `${failed.length} of ${merchants.length} merchant account(s) could not be read`,
			merchants,
		};
	}
	if (synced.length === 0) {
		return { ...result, status: 'SKIPPED', reason: merchants[0]?.reason ?? 'no merchant credentials', merchants };
	}
	return { ...result, status: 'SYNCED', merchants };
}

/**
 * Refreshes gateway_transactions from the acquirers for a period.
 *
 * @param {{ gatewayCodes?: string[], periodStart?: Date, periodEnd?: Date }} input defaults: every
 *        gateway, the 24 hours before periodEnd, periodEnd = now
 * @param {{ requestId?: string }} [ctx]
 * @returns {Promise<object>} 200 -> { periodStart, periodEnd, results }; 404 GATEWAY_NOT_FOUND,
 *          400 VALIDATION_ERROR
 */
async function syncGatewayTransactions(input = {}, ctx) {
	const known = (await Gateway.distinct('code')).sort();
	const gatewayCodes = input.gatewayCodes?.length > 0 ? [...new Set(input.gatewayCodes)].sort() : known;
	const unknown = gatewayCodes.filter((code) => !known.includes(code));
	if (unknown.length > 0) {
		return fail(HttpStatus.NOT_FOUND, `Gateway ${unknown.join(', ')} not found`, ErrorCodes.GATEWAY_NOT_FOUND, {
			gatewayCodes: unknown,
		});
	}
	const periodEnd = input.periodEnd ?? new Date();
	const periodStart = input.periodStart ?? new Date(periodEnd.getTime() - DEFAULT_PERIOD_MS);
	if (periodStart.getTime() >= periodEnd.getTime()) {
		return validationFailure('periodStart must be before periodEnd', 'periodStart');
	}
	if (periodEnd.getTime() - periodStart.getTime() > MAX_PERIOD_MS) {
		return validationFailure('the period may cover at most 31 days', 'periodEnd');
	}

	const results = await syncCodes(gatewayCodes, periodStart, periodEnd, ctx?.requestId ?? '');
	const failed = results.filter((result) => result.status === 'FAILED').length;
	return ok(
		{ periodStart, periodEnd, results },
		failed > 0 ? `Gateway transactions synchronized with ${failed} failure(s)` : 'Gateway transactions synchronized'
	);
}

module.exports = { syncGatewayTransactions };
