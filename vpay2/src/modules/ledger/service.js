const ApiError = require('../../core/ApiError.js');
const { findGatewayByCode } = require('../../database/dbo/gatewayDBO.js');
const { findMerchantById } = require('../../database/dbo/merchantDBO.js');
const { withTransaction, isDuplicateKeyError, isTransientTransactionError } = require('../../database/index.js');
const Gateway = require('../../database/models/gateway.js');
const GatewayTransaction = require('../../database/models/gatewayTransaction.js');
const LedgerAccount = require('../../database/models/ledgerAccount.js');
const LedgerTransaction = require('../../database/models/ledgerTransaction.js');
const { logType } = require('../../shared/loggers/types.js');
const { newId } = require('../../shared/utils/ids.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const { formatMinor, isSupportedCurrency } = require('../../shared/utils/money.js');
const {
	parsePagination,
	parseSort,
	paginate,
	buildPagination,
	dateRangeFilter,
} = require('../../shared/utils/pagination.js');
const { ok, page, fail, unwrap } = require('../../shared/utils/serviceResult.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');
const { GatewayTxnKind, GatewayTxnStatus } = require('../../types/gatewayOutcome.js');
const {
	LedgerAccountKind,
	LedgerDirection,
	LedgerOwnerType,
	LedgerTxnType,
	LedgerAccountDefinitions,
	ledgerAccountCode,
	ledgerIdempotencyKey,
} = require('../../types/ledgerAccounts.js');
const { DEFAULT_CURRENCY } = require('../../types/paymentMethods.js');
const { StepStatus } = require('../../types/stepStatus.js');

/**
 * Double-entry ledger (docs/CONTRACT.md sections 9.4, 12.3, 13.11).
 *
 *  - Every LedgerTransaction has at least two lines and its debits equal its credits. The rule is
 *    enforced here before anything is written and again by the model.
 *  - The journal is append-only: nothing in this file updates or deletes a LedgerTransaction.
 *    A correction is a new ADJUSTMENT entry (reverseTransaction()).
 *  - Account totals (`debitTotal`, `creditTotal`, `balance`, `entryCount`) are moved with `$inc` in
 *    the SAME database transaction as the journal entry, so they always equal the sum of the
 *    entries. verifyBalances() proves it, rebuildBalances() restores it from the journal.
 *  - Postings are idempotent on `idempotencyKey` (unique index): the second posting of a business
 *    event returns the stored entry and moves no balance.
 *  - Posting functions take `opts.session`: with one they join the caller's transaction, without
 *    one they open their own.
 */

// Concurrent postings touch the same account documents (every capture on a gateway moves that
// gateway's receivable, every fee moves platform revenue), so write conflicts are expected and
// simply retried. Each conflict means another posting on the hot account committed, so the number
// of attempts a posting needs grows with the number of concurrent postings: a fixed attempt count
// runs out under load (30 concurrent captures on a busy machine needed more than 15). The retry is
// therefore bounded by time, with the attempt count as the floor.
const OWN_TRANSACTION_RETRIES = 15;
const OWN_TRANSACTION_RETRY_TIME_MS = 20_000;
const OWN_TRANSACTION_OPTIONS = Object.freeze({
	maxRetries: OWN_TRANSACTION_RETRIES,
	maxRetryTimeMS: OWN_TRANSACTION_RETRY_TIME_MS,
});
const IDEMPOTENCY_KEY_MAX_LENGTH = 200;

const ACCOUNT_SORT_FIELDS = ['code', 'balance', 'lastPostedAt'];
const TRANSACTION_SORT_FIELDS = ['postedAt', 'totalAmount'];
const ENTRY_SORT_FIELDS = ['postedAt'];

/* ------------------------------------------------------------------ accounts */

/** Account references used when building postings: the account is created on first use. */
const accountRef = Object.freeze({
	merchantPayable: (merchantId) => ({ kind: LedgerAccountKind.MERCHANT_PAYABLE, ownerId: merchantId }),
	gatewayReceivable: (gatewayCode) => ({ kind: LedgerAccountKind.GATEWAY_RECEIVABLE, ownerId: gatewayCode }),
	platformRevenue: () => ({ kind: LedgerAccountKind.PLATFORM_REVENUE, ownerId: null }),
	platformBank: () => ({ kind: LedgerAccountKind.PLATFORM_BANK, ownerId: null }),
	platformExpense: () => ({ kind: LedgerAccountKind.PLATFORM_EXPENSE, ownerId: null }),
});

/** @returns {string|null} the unique account code of an account reference, null for an unknown kind */
function codeOf(ref, currency) {
	switch (ref?.kind) {
		case LedgerAccountKind.MERCHANT_PAYABLE:
			return ref.ownerId ? ledgerAccountCode.merchantPayable(ref.ownerId, currency) : null;
		case LedgerAccountKind.GATEWAY_RECEIVABLE:
			return ref.ownerId ? ledgerAccountCode.gatewayReceivable(ref.ownerId, currency) : null;
		case LedgerAccountKind.PLATFORM_REVENUE:
			return ledgerAccountCode.platformRevenue(currency);
		case LedgerAccountKind.PLATFORM_BANK:
			return ledgerAccountCode.platformBank(currency);
		case LedgerAccountKind.PLATFORM_EXPENSE:
			return ledgerAccountCode.platformExpense(currency);
		default:
			return null;
	}
}

async function describeAccount(ref, currency, session) {
	switch (ref.kind) {
		case LedgerAccountKind.MERCHANT_PAYABLE: {
			const merchant = await findMerchantById(ref.ownerId, { session });
			return `Payable to ${merchant?.name ?? ref.ownerId} (${currency})`;
		}
		case LedgerAccountKind.GATEWAY_RECEIVABLE: {
			const gateway = await findGatewayByCode(ref.ownerId, { session });
			return `Receivable from ${gateway?.name ?? ref.ownerId} (${currency})`;
		}
		case LedgerAccountKind.PLATFORM_REVENUE:
			return `Platform fee revenue (${currency})`;
		case LedgerAccountKind.PLATFORM_EXPENSE:
			return `Gateway fees absorbed by the platform (${currency})`;
		default:
			return `Platform bank account (${currency})`;
	}
}

/**
 * Loads the accounts of a posting, creating the ones that do not exist yet (upsert on `code`).
 * @returns {Promise<object[]>} one lean account per line, in line order
 */
async function resolveAccounts(lines, currency, session) {
	const codes = [...new Set(lines.filter((line) => line.account).map((line) => codeOf(line.account, currency)))];
	const ids = [...new Set(lines.filter((line) => !line.account).map((line) => line.accountId))];

	// Sequential on purpose: operations of one transaction must never run in parallel on its session.
	const byCodeList =
		codes.length > 0
			? await LedgerAccount.find({ code: { $in: codes } })
					.session(session)
					.lean()
			: [];
	const byIdList =
		ids.length > 0
			? await LedgerAccount.find({ _id: { $in: ids } })
					.session(session)
					.lean()
			: [];
	const byCode = new Map(byCodeList.map((account) => [account.code, account]));
	const byId = new Map(byIdList.map((account) => [account._id, account]));

	const resolved = [];
	for (const line of lines) {
		if (!line.account) {
			const account = byId.get(line.accountId);
			if (!account) {
				throw ApiError.notFound('Ledger account not found', ErrorCodes.NOT_FOUND, {
					resource: 'LedgerAccount',
					id: line.accountId,
				});
			}
			resolved.push(account);
			continue;
		}

		const code = codeOf(line.account, currency);
		let account = byCode.get(code);
		if (!account) {
			const definition = LedgerAccountDefinitions[line.account.kind];
			account = await LedgerAccount.findOneAndUpdate(
				{ code },
				{
					$setOnInsert: {
						_id: newId('ledgerAccount'),
						kind: line.account.kind,
						name: await describeAccount(line.account, currency, session),
						type: definition.type,
						normalSide: definition.normalSide,
						ownerType: definition.ownerType,
						ownerId: line.account.ownerId ?? null,
						currency,
						debitTotal: 0,
						creditTotal: 0,
						balance: 0,
						entryCount: 0,
						lastPostedAt: null,
					},
				},
				{ upsert: true, returnDocument: 'after', session }
			).lean();
			byCode.set(code, account);
		}
		resolved.push(account);
	}

	const foreign = resolved.find((account) => account.currency !== currency);
	if (foreign) {
		throw ApiError.unprocessableEntity(
			`Account ${foreign.code} is kept in ${foreign.currency}, the posting is in ${currency}`,
			ErrorCodes.LEDGER_CURRENCY_MISMATCH,
			{ accountId: foreign._id, accountCurrency: foreign.currency, currency }
		);
	}
	return resolved;
}

/* ------------------------------------------------------------------ posting engine */

/** @returns {{ debits: number, credits: number }} */
function sumByDirection(lines) {
	let debits = 0;
	let credits = 0;
	for (const line of lines) {
		if (line.direction === LedgerDirection.DEBIT) debits += line.amount;
		else credits += line.amount;
	}
	return { debits, credits };
}

/** @returns {object|null} a failed ServiceResult describing what is wrong with the entry, or null */
function validateEntry(entry) {
	if (!entry || typeof entry !== 'object') {
		return fail(HttpStatus.UNPROCESSABLE_ENTITY, 'A ledger posting is required', ErrorCodes.UNPROCESSABLE);
	}
	if (!Object.values(LedgerTxnType).includes(entry.type)) {
		return fail(
			HttpStatus.UNPROCESSABLE_ENTITY,
			`Unknown ledger transaction type "${entry.type}"`,
			ErrorCodes.UNPROCESSABLE
		);
	}
	if (
		typeof entry.idempotencyKey !== 'string' ||
		entry.idempotencyKey === '' ||
		entry.idempotencyKey.length > IDEMPOTENCY_KEY_MAX_LENGTH
	) {
		return fail(HttpStatus.UNPROCESSABLE_ENTITY, 'A ledger posting needs an idempotency key', ErrorCodes.UNPROCESSABLE);
	}
	if (!isSupportedCurrency(entry.currency)) {
		return fail(
			HttpStatus.UNPROCESSABLE_ENTITY,
			`Unsupported ledger currency "${entry.currency}"`,
			ErrorCodes.LEDGER_CURRENCY_MISMATCH,
			{ currency: entry.currency ?? null }
		);
	}

	const lines = Array.isArray(entry.lines) ? entry.lines : [];
	if (lines.length < 2) {
		return fail(
			HttpStatus.INTERNAL_SERVER_ERROR,
			'A ledger transaction needs at least two lines',
			ErrorCodes.LEDGER_UNBALANCED,
			{ lines: lines.length }
		);
	}
	for (const [index, line] of lines.entries()) {
		if (![LedgerDirection.DEBIT, LedgerDirection.CREDIT].includes(line?.direction)) {
			return fail(
				HttpStatus.UNPROCESSABLE_ENTITY,
				`Line ${index + 1} needs direction DEBIT or CREDIT`,
				ErrorCodes.UNPROCESSABLE
			);
		}
		if (!Number.isSafeInteger(line.amount) || line.amount <= 0) {
			return fail(
				HttpStatus.UNPROCESSABLE_ENTITY,
				`Line ${index + 1} needs a positive integer amount in minor units`,
				ErrorCodes.UNPROCESSABLE,
				{ amount: line.amount ?? null }
			);
		}
		const hasReference = line.account
			? codeOf(line.account, entry.currency) !== null
			: typeof line.accountId === 'string';
		if (!hasReference) {
			return fail(
				HttpStatus.UNPROCESSABLE_ENTITY,
				`Line ${index + 1} does not name a ledger account`,
				ErrorCodes.UNPROCESSABLE
			);
		}
	}

	const { debits, credits } = sumByDirection(lines);
	if (debits !== credits || !Number.isSafeInteger(debits)) {
		return fail(
			HttpStatus.INTERNAL_SERVER_ERROR,
			`Ledger posting is unbalanced: debits ${debits} != credits ${credits}`,
			ErrorCodes.LEDGER_UNBALANCED,
			{ debits, credits }
		);
	}
	return null;
}

/**
 * Lost a race on a unique index (the same idempotency key, or the same new account, written by a
 * concurrent transaction). The error carries the TransientTransactionError label, so
 * withTransaction() runs the whole body again - and the second pass finds what the winner wrote.
 */
function concurrentPostingError(cause) {
	const error = ApiError.conflict(
		'The ledger is being updated by another operation. Retry shortly.',
		ErrorCodes.CONCURRENT_MODIFICATION
	);
	error.errorLabels = ['TransientTransactionError'];
	error.cause = cause;
	return error;
}

/**
 * A write conflict that outlived the retries (or that the caller's transaction will retry) leaves
 * the ledger as a 409 CONCURRENT_MODIFICATION that keeps the TransientTransactionError label,
 * instead of a raw driver error that the error handler would render as a 500.
 * @returns {Error} the error to rethrow
 */
function asConcurrentPosting(error) {
	if (ApiError.isApiError(error) || !isTransientTransactionError(error)) return error;
	return concurrentPostingError(error);
}

/**
 * Expected business failures of a posting are RETURNED as a failed ServiceResult. Everything
 * else keeps propagating: inside a caller's transaction a throw is what makes withTransaction()
 * retry or abort.
 * @returns {object|null}
 */
function asFailure(error) {
	const expected = [
		ErrorCodes.LEDGER_CURRENCY_MISMATCH,
		ErrorCodes.LEDGER_UNBALANCED,
		ErrorCodes.NOT_FOUND,
		ErrorCodes.UNPROCESSABLE,
	];
	if (!ApiError.isApiError(error) || !expected.includes(error.code)) return null;
	return fail(error.statusCode, error.message, error.code, error.details);
}

/** Writes one validated entry and moves the account totals. Runs inside a transaction. */
async function writeEntry(entry, session) {
	const existing = await LedgerTransaction.findOne({ idempotencyKey: entry.idempotencyKey }).session(session).lean();
	if (existing) return { transaction: existing, alreadyPosted: true };

	try {
		const accounts = await resolveAccounts(entry.lines, entry.currency, session);
		const lines = entry.lines.map((line, index) => ({
			accountId: accounts[index]._id,
			accountCode: accounts[index].code,
			direction: line.direction,
			amount: line.amount,
		}));
		const postedAt = new Date();
		const [document] = await LedgerTransaction.create(
			[
				{
					type: entry.type,
					idempotencyKey: entry.idempotencyKey,
					currency: entry.currency,
					lines,
					totalAmount: sumByDirection(lines).debits,
					description: entry.description ?? '',
					merchantId: entry.merchantId ?? null,
					gatewayCode: entry.gatewayCode ?? null,
					paymentId: entry.paymentId ?? null,
					refundId: entry.refundId ?? null,
					settlementId: entry.settlementId ?? null,
					metadata: entry.metadata ?? {},
					postedAt,
				},
			],
			{ session }
		);

		// One atomic $inc per touched account, in the same transaction as the journal entry.
		const movements = new Map();
		lines.forEach((line, index) => {
			const account = accounts[index];
			const movement = movements.get(account._id) ?? { debit: 0, credit: 0, balance: 0, entries: 0 };
			if (line.direction === LedgerDirection.DEBIT) movement.debit += line.amount;
			else movement.credit += line.amount;
			movement.balance += line.direction === account.normalSide ? line.amount : -line.amount;
			movement.entries += 1;
			movements.set(account._id, movement);
		});
		const result = await LedgerAccount.bulkWrite(
			[...movements.entries()].map(([accountId, movement]) => ({
				updateOne: {
					filter: { _id: accountId },
					update: {
						$inc: {
							debitTotal: movement.debit,
							creditTotal: movement.credit,
							balance: movement.balance,
							entryCount: movement.entries,
						},
						$set: { lastPostedAt: postedAt },
					},
				},
			})),
			{ session }
		);
		if (result.matchedCount !== movements.size) {
			throw ApiError.internal('A ledger account disappeared while posting', ErrorCodes.INTERNAL_ERROR);
		}
		return { transaction: document.toObject(), alreadyPosted: false };
	} catch (error) {
		if (isDuplicateKeyError(error)) throw concurrentPostingError(error);
		if (error?.name === 'ValidationError') {
			throw ApiError.internal(error.message, ErrorCodes.LEDGER_UNBALANCED);
		}
		throw error;
	}
}

/**
 * Posts one double-entry transaction. The engine behind postCapture / postRefund /
 * postSettlement, and the way to post an ADJUSTMENT.
 *
 * @param {object} input
 * @param {string} input.type            LedgerTxnType
 * @param {string} input.idempotencyKey  one posting per key, ever
 * @param {string} input.currency
 * @param {{ account?: { kind: string, ownerId: string|null }, accountId?: string,
 *           direction: string, amount: number }[]} input.lines at least two; debits must equal
 *        credits. A line names its account by `account` (created on first use) or by `accountId`.
 * @param {string} [input.description]
 * @param {string|null} [input.merchantId]
 * @param {string|null} [input.gatewayCode]
 * @param {string|null} [input.paymentId]
 * @param {string|null} [input.refundId]
 * @param {string|null} [input.settlementId]
 * @param {object} [input.metadata]
 * @param {{ session?: import('mongoose').ClientSession, requestId?: string }} [opts]
 * @returns {Promise<{ success: boolean, statusCode: number, message: string,
 *           data: { transaction: object, alreadyPosted: boolean }|null }>} fails with
 *          500 LEDGER_UNBALANCED, 422 LEDGER_CURRENCY_MISMATCH, 422 UNPROCESSABLE, 404 NOT_FOUND
 *          (unknown `accountId`)
 */
async function postTransaction(input, opts = {}) {
	const invalid = validateEntry(input);
	if (invalid) {
		extraLogger(
			opts.requestId,
			input ?? {},
			{ message: invalid.message, code: invalid.code },
			StepStatus.LEDGER_POSTED,
			logType.error
		);
		return invalid;
	}

	let outcome;
	try {
		outcome = await withTransaction((session) => writeEntry(input, session), {
			...OWN_TRANSACTION_OPTIONS,
			session: opts.session,
		});
	} catch (error) {
		const failure = asFailure(error);
		if (failure) return failure;
		throw asConcurrentPosting(error);
	}

	extraLogger(
		opts.requestId,
		{
			merchantId: input.merchantId,
			paymentId: input.paymentId,
			refundId: input.refundId,
			currency: input.currency,
			amount: outcome.transaction.totalAmount,
			gatewayCode: input.gatewayCode,
		},
		{
			ledgerTransactionId: outcome.transaction._id,
			type: input.type,
			idempotencyKey: input.idempotencyKey,
			alreadyPosted: outcome.alreadyPosted,
			joinedTransaction: Boolean(opts.session),
		},
		StepStatus.LEDGER_POSTED
	);
	return ok(outcome, outcome.alreadyPosted ? 'Ledger transaction already posted' : 'Ledger transaction posted');
}

function invalidAmount(name, value, { allowZero = false, allowNegative = false } = {}) {
	if (!Number.isSafeInteger(value) || (!allowNegative && value < 0) || (!allowZero && value === 0)) {
		return fail(
			HttpStatus.UNPROCESSABLE_ENTITY,
			`${name} must be an integer number of minor units`,
			ErrorCodes.UNPROCESSABLE,
			{ [name]: value ?? null }
		);
	}
	return null;
}

function missingReference(input, names) {
	const missing = names.find((name) => typeof input?.[name] !== 'string' || input[name] === '');
	if (!missing) return null;
	return fail(
		HttpStatus.UNPROCESSABLE_ENTITY,
		`${missing} is required for a ledger posting`,
		ErrorCodes.UNPROCESSABLE,
		{
			field: missing,
		}
	);
}

/**
 * Posts the capture of a payment and, when there are fees, the fee entry:
 *   PAYMENT_CAPTURE  DR gateway_receivable amount            CR merchant_payable amount
 *   PAYMENT_FEE      DR merchant_payable gatewayFee+platformFee
 *                                                            CR gateway_receivable gatewayFee
 *                                                            CR platform_revenue  platformFee
 *
 * @param {object} input
 * @param {string} input.paymentId
 * @param {string} input.merchantId
 * @param {string} input.gatewayCode
 * @param {string} input.currency
 * @param {number} input.amount       captured amount, minor units, > 0
 * @param {number} input.gatewayFee   minor units, >= 0
 * @param {number} input.platformFee  minor units, >= 0
 * @param {{ session?: import('mongoose').ClientSession }} [opts]
 * @returns {Promise<{ success: true, statusCode: 200, message: string,
 *           data: { capture: object, fee: object|null } }>} the LedgerTransaction documents
 *          (`fee` is null when both fees are 0)
 */
async function postCapture(input, opts = {}) {
	const gatewayFee = input?.gatewayFee ?? 0;
	const platformFee = input?.platformFee ?? 0;
	const invalid =
		missingReference(input, ['paymentId', 'merchantId', 'gatewayCode', 'currency']) ??
		invalidAmount('amount', input.amount) ??
		invalidAmount('gatewayFee', gatewayFee, { allowZero: true }) ??
		invalidAmount('platformFee', platformFee, { allowZero: true });
	if (invalid) return invalid;
	if (gatewayFee + platformFee > input.amount) {
		return fail(HttpStatus.UNPROCESSABLE_ENTITY, 'Fees cannot exceed the captured amount', ErrorCodes.UNPROCESSABLE, {
			amount: input.amount,
			gatewayFee,
			platformFee,
		});
	}

	const { paymentId, merchantId, gatewayCode, currency, amount } = input;
	const references = { currency, merchantId, gatewayCode, paymentId };

	// Capture and fee entry are one unit: both are posted, or neither.
	const data = await withTransaction(
		async (session) => {
			const capture = unwrap(
				await postTransaction(
					{
						...references,
						type: LedgerTxnType.PAYMENT_CAPTURE,
						idempotencyKey: ledgerIdempotencyKey.capture(paymentId),
						description: `Capture of payment ${paymentId} (${formatMinor(amount, currency)})`,
						lines: [
							{ account: accountRef.gatewayReceivable(gatewayCode), direction: LedgerDirection.DEBIT, amount },
							{ account: accountRef.merchantPayable(merchantId), direction: LedgerDirection.CREDIT, amount },
						],
					},
					{ ...opts, session }
				)
			);

			if (gatewayFee + platformFee === 0) return { capture: capture.transaction, fee: null };

			const fee = unwrap(
				await postTransaction(
					{
						...references,
						type: LedgerTxnType.PAYMENT_FEE,
						idempotencyKey: ledgerIdempotencyKey.fee(paymentId),
						description: `Fees for payment ${paymentId}`,
						metadata: { gatewayFee, platformFee },
						lines: [
							{
								account: accountRef.merchantPayable(merchantId),
								direction: LedgerDirection.DEBIT,
								amount: gatewayFee + platformFee,
							},
							{
								account: accountRef.gatewayReceivable(gatewayCode),
								direction: LedgerDirection.CREDIT,
								amount: gatewayFee,
							},
							{ account: accountRef.platformRevenue(), direction: LedgerDirection.CREDIT, amount: platformFee },
						].filter((line) => line.amount > 0),
					},
					{ ...opts, session }
				)
			);
			return { capture: capture.transaction, fee: fee.transaction };
		},
		{ ...OWN_TRANSACTION_OPTIONS, session: opts.session }
	).catch((error) => {
		const failure = asFailure(error);
		if (!failure) throw asConcurrentPosting(error);
		return failure;
	});
	if (data.success === false) return data;
	return ok(data, 'Capture posted to the ledger');
}

/**
 * Posts a processed refund:  REFUND  DR merchant_payable amount  CR gateway_receivable amount
 *
 * @param {object} input
 * @param {string} input.refundId
 * @param {string} input.paymentId
 * @param {string} input.merchantId
 * @param {string} input.gatewayCode
 * @param {string} input.currency
 * @param {number} input.amount minor units, > 0
 * @param {{ session?: import('mongoose').ClientSession }} [opts]
 * @returns {Promise<{ success: true, statusCode: 200, message: string, data: { transaction: object } }>}
 */
async function postRefund(input, opts = {}) {
	const invalid =
		missingReference(input, ['refundId', 'paymentId', 'merchantId', 'gatewayCode', 'currency']) ??
		invalidAmount('amount', input.amount);
	if (invalid) return invalid;

	const { refundId, paymentId, merchantId, gatewayCode, currency, amount } = input;
	const result = await postTransaction(
		{
			type: LedgerTxnType.REFUND,
			idempotencyKey: ledgerIdempotencyKey.refund(refundId),
			currency,
			merchantId,
			gatewayCode,
			paymentId,
			refundId,
			description: `Refund ${refundId} of payment ${paymentId} (${formatMinor(amount, currency)})`,
			lines: [
				{ account: accountRef.merchantPayable(merchantId), direction: LedgerDirection.DEBIT, amount },
				{ account: accountRef.gatewayReceivable(gatewayCode), direction: LedgerDirection.CREDIT, amount },
			],
		},
		opts
	);
	if (!result.success) return result;
	return ok({ transaction: result.data.transaction }, 'Refund posted to the ledger');
}

/**
 * Posts a gateway settlement (the gateway pays out what it collected):
 *   net > 0   GATEWAY_SETTLEMENT  DR platform_bank net        CR gateway_receivable net
 *   net < 0   GATEWAY_SETTLEMENT  DR gateway_receivable -net  CR platform_bank -net
 *   net = 0   nothing is posted (`transaction` is null)
 *
 * `absorbedFeeAmount` is the part of the gateway fees in the settlement that no capture posting
 * ever booked: fees the gateway kept on late charges PayFlow reversed (the payment is FAILED /
 * CANCELLED, so nothing is receivable for it). It is a cost of the platform, not a receivable:
 *   DR platform_expense absorbed, and gateway_receivable moves by net + absorbed instead of net.
 *
 * @param {object} input
 * @param {string} input.settlementId
 * @param {string} input.gatewayCode
 * @param {string} input.currency
 * @param {number} input.netAmount minor units, may be negative
 * @param {number} [input.absorbedFeeAmount] minor units, >= 0 (default 0)
 * @param {{ session?: import('mongoose').ClientSession }} [opts]
 * @returns {Promise<{ success: true, statusCode: 200, message: string, data: { transaction: object|null } }>}
 */
async function postSettlement(input, opts = {}) {
	const absorbedFeeAmount = input?.absorbedFeeAmount ?? 0;
	const invalid =
		missingReference(input, ['settlementId', 'gatewayCode', 'currency']) ??
		invalidAmount('netAmount', input.netAmount, { allowZero: true, allowNegative: true }) ??
		invalidAmount('absorbedFeeAmount', absorbedFeeAmount, { allowZero: true });
	if (invalid) return invalid;

	const { settlementId, gatewayCode, currency, netAmount } = input;
	if (netAmount === 0 && absorbedFeeAmount === 0)
		return ok({ transaction: null }, 'Nothing to post for a zero settlement');

	// Signed amounts (positive = debit): bank + expense = receivable, so the posting balances.
	const lines = [
		{ account: accountRef.platformBank(), signed: netAmount },
		{ account: accountRef.gatewayReceivable(gatewayCode), signed: -(netAmount + absorbedFeeAmount) },
		{ account: accountRef.platformExpense(), signed: absorbedFeeAmount },
	]
		.filter((line) => line.signed !== 0)
		.map((line) => ({
			account: line.account,
			direction: line.signed > 0 ? LedgerDirection.DEBIT : LedgerDirection.CREDIT,
			amount: Math.abs(line.signed),
		}))
		.sort((a, b) => (a.direction === b.direction ? 0 : a.direction === LedgerDirection.DEBIT ? -1 : 1));

	const amount = Math.abs(netAmount);
	const absorbed = absorbedFeeAmount > 0 ? `; ${formatMinor(absorbedFeeAmount, currency)} of fees absorbed` : '';
	const result = await postTransaction(
		{
			type: LedgerTxnType.GATEWAY_SETTLEMENT,
			idempotencyKey: ledgerIdempotencyKey.settlement(settlementId),
			currency,
			gatewayCode,
			settlementId,
			description:
				netAmount >= 0
					? `Settlement ${settlementId} received from ${gatewayCode} (${formatMinor(amount, currency)}${absorbed})`
					: `Settlement ${settlementId} paid back to ${gatewayCode} (${formatMinor(amount, currency)}${absorbed})`,
			...(absorbedFeeAmount > 0 ? { metadata: { absorbedFeeAmount } } : {}),
			lines,
		},
		opts
	);
	if (!result.success) return result;
	return ok({ transaction: result.data.transaction }, 'Settlement posted to the ledger');
}

/**
 * Corrects a posted transaction the only way the ledger allows: a new ADJUSTMENT entry with the
 * same lines in the opposite direction. The original stays untouched. Reversing the same
 * transaction twice posts once.
 *
 * @param {string} transactionId the transaction to reverse
 * @param {{ reason?: string }} [input]
 * @param {{ session?: import('mongoose').ClientSession }} [opts]
 * @returns {Promise<{ success: boolean, statusCode: number, message: string,
 *           data: { transaction: object, alreadyPosted: boolean }|null }>} 404 NOT_FOUND
 */
async function reverseTransaction(transactionId, input = {}, opts = {}) {
	const original = await LedgerTransaction.findById(transactionId)
		.session(opts.session ?? null)
		.lean();
	if (!original) {
		return fail(HttpStatus.NOT_FOUND, 'Ledger transaction not found', ErrorCodes.NOT_FOUND, {
			resource: 'LedgerTransaction',
			id: transactionId,
		});
	}
	return postTransaction(
		{
			type: LedgerTxnType.ADJUSTMENT,
			idempotencyKey: `adjustment:reversal:${original._id}`,
			currency: original.currency,
			merchantId: original.merchantId,
			gatewayCode: original.gatewayCode,
			paymentId: original.paymentId,
			refundId: original.refundId,
			settlementId: original.settlementId,
			description: `Reversal of ${original._id}${input.reason ? `: ${input.reason}` : ''}`,
			metadata: { reverses: original._id, reason: input.reason ?? null },
			lines: original.lines.map((line) => ({
				accountId: line.accountId,
				direction: line.direction === LedgerDirection.DEBIT ? LedgerDirection.CREDIT : LedgerDirection.DEBIT,
				amount: line.amount,
			})),
		},
		opts
	);
}

/* ------------------------------------------------------------------ balances */

/**
 * @typedef {object} MerchantBalance
 * @property {string} merchantId
 * @property {string} currency
 * @property {string|null} accountId   null when the merchant has no ledger account yet
 * @property {number} balance          what PayFlow owes the merchant, minor units
 * @property {number} totalCredits
 * @property {number} totalDebits
 * @property {Date|null} lastPostedAt
 */

/**
 * Balance of the merchant's MERCHANT_PAYABLE account in one currency (zeros when there is none).
 *
 * @param {string} merchantId
 * @param {string} [currency] default INR
 * @param {{ session?: import('mongoose').ClientSession }} [opts]
 * @returns {Promise<{ success: true, statusCode: 200, message: string, data: MerchantBalance }>}
 */
async function getMerchantBalance(merchantId, currency, opts = {}) {
	const balanceCurrency = currency ?? DEFAULT_CURRENCY;
	const account = await LedgerAccount.findOne({ code: ledgerAccountCode.merchantPayable(merchantId, balanceCurrency) })
		.session(opts.session ?? null)
		.lean();
	return ok({
		merchantId,
		currency: balanceCurrency,
		accountId: account?._id ?? null,
		balance: account?.balance ?? 0,
		totalCredits: account?.creditTotal ?? 0,
		totalDebits: account?.debitTotal ?? 0,
		lastPostedAt: account?.lastPostedAt ?? null,
	});
}

/**
 * The merchant's share of what the gateways hold and have not paid out to PayFlow yet:
 * unsettled captures net of fees, minus unsettled refunds. Read from the gateways' own records.
 */
async function unsettledMerchantAmount(merchantId, currency) {
	const gatewayCodes = await Gateway.distinct('code');
	if (gatewayCodes.length === 0) return 0;
	// Leading fields of the settlement index: gatewayCode, currency, settlementId, kind, status.
	const unsettled = { gatewayCode: { $in: gatewayCodes }, currency, settlementId: null };

	const [captures, refunds] = await Promise.all([
		GatewayTransaction.aggregate([
			{ $match: { ...unsettled, kind: GatewayTxnKind.PAYMENT, status: GatewayTxnStatus.CAPTURED, merchantId } },
			{ $lookup: { from: 'payments', localField: 'paymentId', foreignField: '_id', as: 'payment' } },
			{ $set: { payment: { $first: '$payment' } } },
			{
				$group: {
					_id: null,
					amount: {
						$sum: {
							$cond: [
								{ $ifNull: ['$payment._id', false] },
								{ $subtract: ['$payment.amountCaptured', { $ifNull: ['$payment.fees.totalFee', 0] }] },
								{ $subtract: ['$amountCaptured', '$fee'] },
							],
						},
					},
				},
			},
		]),
		GatewayTransaction.aggregate([
			{ $match: { ...unsettled, kind: GatewayTxnKind.REFUND, status: GatewayTxnStatus.PROCESSED, merchantId } },
			{ $group: { _id: null, amount: { $sum: '$amount' } } },
		]),
	]);
	return (captures[0]?.amount ?? 0) - (refunds[0]?.amount ?? 0);
}

/**
 * GET /core/ledger/balance: the MerchantBalance of the scope plus how much of it is already
 * backed by settled money.
 *   pendingBalance   = part of `balance` the gateways still hold (not settled to PayFlow yet)
 *   availableBalance = balance - pendingBalance
 *
 * @param {string} merchantId
 * @param {{ currency?: string }} [query]
 * @returns {Promise<{ success: true, statusCode: 200, message: string,
 *           data: MerchantBalance & { availableBalance: number, pendingBalance: number } }>}
 */
async function getMerchantBalanceSummary(merchantId, query = {}) {
	const currency = query.currency ?? DEFAULT_CURRENCY;
	const balance = unwrap(await getMerchantBalance(merchantId, currency));
	const unsettled = await unsettledMerchantAmount(merchantId, currency);
	const pendingBalance = Math.min(Math.max(unsettled, 0), Math.max(balance.balance, 0));
	return ok({ ...balance, availableBalance: balance.balance - pendingBalance, pendingBalance });
}

/** Per-account totals recomputed from the journal lines. */
async function computeTotalsFromEntries(currency, session) {
	const rows = await LedgerTransaction.aggregate([
		{ $match: currency ? { currency } : {} },
		{ $unwind: '$lines' },
		{
			$group: {
				_id: '$lines.accountId',
				debitTotal: { $sum: { $cond: [{ $eq: ['$lines.direction', LedgerDirection.DEBIT] }, '$lines.amount', 0] } },
				creditTotal: { $sum: { $cond: [{ $eq: ['$lines.direction', LedgerDirection.CREDIT] }, '$lines.amount', 0] } },
				entryCount: { $sum: 1 },
				lastPostedAt: { $max: '$postedAt' },
			},
		},
	]).session(session);
	return new Map(rows.map((row) => [row._id, row]));
}

function expectedTotals(account, computed) {
	const debitTotal = computed?.debitTotal ?? 0;
	const creditTotal = computed?.creditTotal ?? 0;
	return {
		debitTotal,
		creditTotal,
		balance: account.normalSide === LedgerDirection.DEBIT ? debitTotal - creditTotal : creditTotal - debitTotal,
		entryCount: computed?.entryCount ?? 0,
	};
}

/** Compares stored totals with the journal inside one snapshot. */
async function auditAccounts(currency, session) {
	// Sequential: both reads belong to one snapshot transaction and must not share the session in parallel.
	const accounts = await LedgerAccount.find(currency ? { currency } : {})
		.sort({ code: 1 })
		.session(session)
		.lean();
	const computed = await computeTotalsFromEntries(currency, session);

	let totalDebits = 0;
	let totalCredits = 0;
	const mismatches = [];
	for (const account of accounts) {
		const expected = expectedTotals(account, computed.get(account._id));
		totalDebits += expected.debitTotal;
		totalCredits += expected.creditTotal;
		const stored = {
			debitTotal: account.debitTotal,
			creditTotal: account.creditTotal,
			balance: account.balance,
			entryCount: account.entryCount,
		};
		if (Object.keys(expected).some((field) => expected[field] !== stored[field])) {
			mismatches.push({ accountId: account._id, code: account.code, stored, computed: expected });
		}
	}
	// Journal lines that point at an account which does not exist are a consistency problem too.
	const known = new Set(accounts.map((account) => account._id));
	const orphans = [...computed.keys()].filter((accountId) => !known.has(accountId));
	return { accounts, computed, mismatches, orphans, totalDebits, totalCredits };
}

/**
 * Proves that the stored account totals equal the sum of the journal entries, and that the
 * journal itself balances. Read-only.
 *
 * @param {{ currency?: string }} [query] restrict to one currency (default: all)
 * @returns {Promise<{ success: true, statusCode: 200, message: string, data: { consistent: boolean,
 *           balanced: boolean, checkedAccounts: number, totalDebits: number, totalCredits: number,
 *           mismatches: { accountId: string, code: string, stored: object, computed: object }[],
 *           orphanAccountIds: string[] } }>}
 */
async function verifyBalances(query = {}) {
	const audit = await withTransaction((session) => auditAccounts(query.currency ?? null, session));
	const balanced = audit.totalDebits === audit.totalCredits;
	return ok({
		consistent: audit.mismatches.length === 0 && audit.orphans.length === 0 && balanced,
		balanced,
		checkedAccounts: audit.accounts.length,
		totalDebits: audit.totalDebits,
		totalCredits: audit.totalCredits,
		mismatches: audit.mismatches,
		orphanAccountIds: audit.orphans,
	});
}

/**
 * Rewrites the stored totals of every account whose totals differ from the journal. The journal
 * is the source of truth; no entry is touched.
 *
 * @param {{ currency?: string }} [query] restrict to one currency (default: all)
 * @param {import('../../shared/utils/context').RequestContext} [ctx]
 * @returns {Promise<{ success: true, statusCode: 200, message: string,
 *           data: { checkedAccounts: number, repairedAccounts: { accountId: string, code: string,
 *           before: object, after: object }[] } }>}
 */
async function rebuildBalances(query = {}, ctx) {
	const data = await withTransaction(async (session) => {
		const audit = await auditAccounts(query.currency ?? null, session);
		if (audit.mismatches.length > 0) {
			await LedgerAccount.bulkWrite(
				audit.mismatches.map((mismatch) => ({
					updateOne: {
						filter: { _id: mismatch.accountId },
						update: {
							$set: {
								...mismatch.computed,
								lastPostedAt: audit.computed.get(mismatch.accountId)?.lastPostedAt ?? null,
							},
						},
					},
				})),
				{ session }
			);
		}
		return {
			checkedAccounts: audit.accounts.length,
			repairedAccounts: audit.mismatches.map((mismatch) => ({
				accountId: mismatch.accountId,
				code: mismatch.code,
				before: mismatch.stored,
				after: mismatch.computed,
			})),
		};
	}, OWN_TRANSACTION_OPTIONS).catch((error) => {
		throw asConcurrentPosting(error);
	});
	if (data.repairedAccounts.length > 0) {
		extraLogger(
			ctx?.requestId,
			{},
			{ message: 'ledger account totals rebuilt from the journal', repaired: data.repairedAccounts },
			StepStatus.LEDGER_POSTED,
			logType.warn
		);
	}
	return ok(data, data.repairedAccounts.length > 0 ? 'Account balances rebuilt' : 'Account balances are consistent');
}

/**
 * GET /core/ledger/trial-balance: every account of one currency with its totals. The sum of all
 * debits must equal the sum of all credits (`balanced`).
 *
 * @param {{ currency?: string }} [query]
 * @returns {Promise<{ success: true, statusCode: 200, message: string, data: { currency: string,
 *           totalDebits: number, totalCredits: number, balanced: boolean, accounts: object[] } }>}
 */
async function getTrialBalance(query = {}) {
	const currency = query.currency ?? DEFAULT_CURRENCY;
	// One snapshot: a posting that is committing right now is seen entirely or not at all.
	const accounts = await withTransaction((session) =>
		LedgerAccount.find({ kind: { $in: Object.values(LedgerAccountKind) }, currency })
			.sort({ code: 1 })
			.session(session)
			.lean()
	);
	let totalDebits = 0;
	let totalCredits = 0;
	for (const account of accounts) {
		totalDebits += account.debitTotal;
		totalCredits += account.creditTotal;
	}
	return ok({
		currency,
		totalDebits,
		totalCredits,
		balanced: totalDebits === totalCredits,
		accounts: accounts.map((account) => ({
			id: account._id,
			code: account.code,
			kind: account.kind,
			type: account.type,
			normalSide: account.normalSide,
			debitTotal: account.debitTotal,
			creditTotal: account.creditTotal,
			balance: account.balance,
		})),
	});
}

/* ------------------------------------------------------------------ reads for the panel */

function invalidSort(allowed) {
	return fail(HttpStatus.BAD_REQUEST, `sort must be one of: ${allowed.join(', ')}`, ErrorCodes.VALIDATION_ERROR, {
		issues: [{ path: 'sort', message: `sort must be one of: ${allowed.join(', ')}` }],
	});
}

function accountNotFound(accountId) {
	return fail(HttpStatus.NOT_FOUND, 'Ledger account not found', ErrorCodes.NOT_FOUND, {
		resource: 'LedgerAccount',
		id: accountId,
	});
}

/** A merchant-scoped caller only ever sees that merchant's own payable accounts. */
function canSeeAccount(account, ctx) {
	if (!ctx?.merchantId) return true;
	return account.ownerType === LedgerOwnerType.MERCHANT && account.ownerId === ctx.merchantId;
}

/**
 * GET /core/ledger/accounts
 * @param {{ page?: number, limit?: number, sort?: string, kind?: string, currency?: string, ownerType?: string }} query
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} page of LedgerAccount
 */
async function listAccounts(query = {}, ctx) {
	const { page: currentPage, limit } = parsePagination(query);
	const { sort } = parseSort(query.sort, ACCOUNT_SORT_FIELDS, 'code');
	if (!sort) return invalidSort(ACCOUNT_SORT_FIELDS);

	const filter = {};
	if (query.kind) filter.kind = query.kind;
	if (query.currency) filter.currency = query.currency;
	if (query.ownerType) filter.ownerType = query.ownerType;
	if (ctx?.merchantId) {
		if (filter.ownerType && filter.ownerType !== LedgerOwnerType.MERCHANT) {
			return page([], buildPagination(currentPage, limit, 0));
		}
		filter.ownerType = LedgerOwnerType.MERCHANT;
		filter.ownerId = ctx.merchantId;
	}

	const { items, pagination } = await paginate(LedgerAccount, filter, { page: currentPage, limit, sort });
	return page(items, pagination);
}

/**
 * GET /core/ledger/accounts/:accountId
 * @param {string} accountId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} LedgerAccount, or 404 NOT_FOUND (also for another merchant's account)
 */
async function getAccount(accountId, ctx) {
	const account = await LedgerAccount.findById(accountId).lean();
	if (!account || !canSeeAccount(account, ctx)) return accountNotFound(accountId);
	return ok(account);
}

/**
 * GET /core/ledger/accounts/:accountId/entries - the statement of one account: one LedgerEntry
 * per journal line that touches it, newest first.
 * @param {string} accountId
 * @param {{ page?: number, limit?: number, sort?: string, from?: Date, to?: Date }} query
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} page of LedgerEntry
 */
async function listAccountEntries(accountId, query = {}, ctx) {
	const account = await LedgerAccount.findById(accountId).lean();
	if (!account || !canSeeAccount(account, ctx)) return accountNotFound(accountId);

	const { page: currentPage, limit, skip } = parsePagination(query);
	const { sort } = parseSort(query.sort, ENTRY_SORT_FIELDS, '-postedAt');
	if (!sort) return invalidSort(ENTRY_SORT_FIELDS);

	// Served by the { 'lines.accountId': 1, postedAt: -1 } index.
	const match = { 'lines.accountId': accountId, ...dateRangeFilter(query.from, query.to, 'postedAt') };
	const [items, totals] = await Promise.all([
		LedgerTransaction.aggregate([
			{ $match: match },
			{ $sort: sort },
			{ $unwind: '$lines' },
			{ $match: { 'lines.accountId': accountId } },
			{ $skip: skip },
			{ $limit: limit },
			{
				$project: {
					_id: 0,
					transactionId: '$_id',
					type: 1,
					direction: '$lines.direction',
					amount: '$lines.amount',
					currency: 1,
					description: 1,
					paymentId: 1,
					refundId: 1,
					settlementId: 1,
					postedAt: 1,
				},
			},
		]),
		LedgerTransaction.aggregate([
			{ $match: match },
			{
				$project: {
					lines: { $size: { $filter: { input: '$lines', cond: { $eq: ['$$this.accountId', accountId] } } } },
				},
			},
			{ $group: { _id: null, total: { $sum: '$lines' } } },
		]),
	]);
	return page(items, buildPagination(currentPage, limit, totals[0]?.total ?? 0));
}

/**
 * GET /core/ledger/transactions
 * @param {{ page?: number, limit?: number, sort?: string, from?: Date, to?: Date, type?: string[],
 *           paymentId?: string, refundId?: string, settlementId?: string, gatewayCode?: string,
 *           currency?: string }} query
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} page of LedgerTransaction
 */
async function listTransactions(query = {}, ctx) {
	const { page: currentPage, limit } = parsePagination(query);
	const { sort } = parseSort(query.sort, TRANSACTION_SORT_FIELDS, '-postedAt');
	if (!sort) return invalidSort(TRANSACTION_SORT_FIELDS);

	const filter = { ...dateRangeFilter(query.from, query.to, 'postedAt') };
	if (ctx?.merchantId) filter.merchantId = ctx.merchantId;
	if (query.type?.length > 0) filter.type = { $in: query.type };
	for (const field of ['paymentId', 'refundId', 'settlementId', 'gatewayCode', 'currency']) {
		if (query[field]) filter[field] = query[field];
	}

	const { items, pagination } = await paginate(LedgerTransaction, filter, { page: currentPage, limit, sort });
	return page(items, pagination);
}

/**
 * GET /core/ledger/transactions/:transactionId
 * @param {string} transactionId
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} LedgerTransaction, or 404 NOT_FOUND (also for another merchant's)
 */
async function getTransaction(transactionId, ctx) {
	const transaction = await LedgerTransaction.findById(transactionId).lean();
	if (!transaction || (ctx?.merchantId && transaction.merchantId !== ctx.merchantId)) {
		return fail(HttpStatus.NOT_FOUND, 'Ledger transaction not found', ErrorCodes.NOT_FOUND, {
			resource: 'LedgerTransaction',
			id: transactionId,
		});
	}
	return ok(transaction);
}

Object.assign(module.exports, {
	// cross-module surface (docs/CONTRACT.md 9.4)
	postCapture,
	postRefund,
	postSettlement,
	getMerchantBalance,
	// posting engine, corrections and integrity checks
	postTransaction,
	reverseTransaction,
	verifyBalances,
	rebuildBalances,
	// panel reads
	getMerchantBalanceSummary,
	getTrialBalance,
	listAccounts,
	getAccount,
	listAccountEntries,
	listTransactions,
	getTransaction,
});
