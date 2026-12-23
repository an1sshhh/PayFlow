const GatewayStatusMapping = require('../../database/models/gatewayStatusMapping.js');
const StatusCode = require('../../database/models/statusCode.js');
const { newId } = require('../../shared/utils/ids.js');
const { DefaultStatusCode } = require('../../types/statusMapping.js');
const { GatewayFactory } = require('../payment/gateways/GatewayFactory.js');

/**
 * Defaults of the status mapping, inserted at boot next to the default gateway rows (and by the
 * seed script and the test factories): one status code per payment / refund status, and for every
 * registered acquirer client that declares a `defaultStatusMapping`, that mapping. Together they
 * reproduce the clients' own outcomes, so nothing changes until an admin edits a code or a
 * mapping. Insert-if-missing only: a status code that exists (by code) and a gateway that already
 * has a mapping document are never touched, whatever an admin did to them.
 */

/** The default status codes (code = abbreviation = the status). Messages are shown to merchants. */
const DEFAULT_STATUS_CODES = Object.freeze(
	[
		[DefaultStatusCode.CREATED, 'Payment created', 'The payment was created and has not reached an acquirer yet.'],
		[DefaultStatusCode.PENDING, 'Pending', 'The transaction is waiting for the customer or the acquirer.'],
		[DefaultStatusCode.AUTHORIZED, 'Payment authorized', 'The payment is authorized and waiting to be captured.'],
		[DefaultStatusCode.CAPTURED, 'Payment captured', 'The payment was successful.'],
		[DefaultStatusCode.FAILED, 'Transaction failed', 'The transaction was declined or could not be completed.'],
		[DefaultStatusCode.CANCELLED, 'Payment cancelled', 'The payment was cancelled; nothing was charged.'],
		[DefaultStatusCode.PARTIALLY_REFUNDED, 'Payment partially refunded', 'Part of the payment was refunded.'],
		[DefaultStatusCode.REFUNDED, 'Payment refunded', 'The payment was refunded in full.'],
		[DefaultStatusCode.PROCESSED, 'Refund processed', 'The refund was processed by the acquirer.'],
	].map(([code, description, message]) => Object.freeze({ code, description, abbreviation: code, message }))
);

/** @private true for a duplicate key error (another instance inserted the same default) */
function isDuplicate(error) {
	return (
		error?.code === 11000 || (Array.isArray(error?.writeErrors) && error.writeErrors.every((e) => e.code === 11000))
	);
}

/**
 * Inserts the default status codes that are missing (by code). Idempotent.
 * @returns {Promise<number>} number of status codes inserted
 */
async function ensureDefaultStatusCodes() {
	let inserted = 0;
	for (const statusCode of DEFAULT_STATUS_CODES) {
		const now = new Date();
		try {
			// timestamps off: an existing code must not even get a new updatedAt.
			const result = await StatusCode.updateOne(
				{ code: statusCode.code },
				{
					$setOnInsert: {
						_id: newId('statusCode'),
						...statusCode,
						active: true,
						createdBy: null,
						updatedBy: null,
						createdAt: now,
						updatedAt: now,
					},
				},
				{ upsert: true, timestamps: false }
			).exec();
			inserted += result.upsertedCount ?? 0;
		} catch (error) {
			if (!isDuplicate(error)) throw error;
		}
	}
	return inserted;
}

/**
 * The default mapping of every registered acquirer client that declares one, by gateway code.
 * @returns {{ gatewayCode: string, mappings: { acquirerCode: string, transactionCode: string, statusCode: string, description: string }[] }[]}
 */
function defaultStatusMappings() {
	return GatewayFactory.listClients()
		.map((client) => {
			const descriptions = new Map(
				(client.constructor.acquirerStatusCodes ?? []).map((entry) => [entry.code.toLowerCase(), entry.description])
			);
			const mappings = (client.constructor.defaultStatusMapping ?? []).map((row) => ({
				acquirerCode: row.acquirerCode,
				transactionCode: '',
				statusCode: row.statusCode,
				description: (descriptions.get(row.acquirerCode.toLowerCase()) ?? '').slice(0, 200),
			}));
			return { gatewayCode: client.code, mappings };
		})
		.filter((entry) => entry.mappings.length > 0);
}

/**
 * Inserts the default status codes, then the default mapping of each gateway that has no mapping
 * document yet. Idempotent; never overwrites an existing code or mapping.
 * @returns {Promise<{ statusCodes: number, mappings: string[] }>} codes inserted, gateways seeded
 */
async function ensureDefaultStatusMappings() {
	const statusCodes = await ensureDefaultStatusCodes();
	const mappings = [];
	for (const { gatewayCode, mappings: rows } of defaultStatusMappings()) {
		const now = new Date();
		try {
			const result = await GatewayStatusMapping.updateOne(
				{ gatewayCode },
				{
					$setOnInsert: {
						_id: newId('gatewayStatusMapping'),
						gatewayCode,
						mappings: rows,
						updatedBy: null,
						createdAt: now,
						updatedAt: now,
					},
				},
				{ upsert: true, timestamps: false }
			).exec();
			if (result.upsertedCount) mappings.push(gatewayCode);
		} catch (error) {
			if (!isDuplicate(error)) throw error;
		}
	}
	return { statusCodes, mappings };
}

Object.assign(module.exports, {
	DEFAULT_STATUS_CODES,
	defaultStatusMappings,
	ensureDefaultStatusCodes,
	ensureDefaultStatusMappings,
});
