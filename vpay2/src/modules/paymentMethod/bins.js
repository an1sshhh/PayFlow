const { parseCsv } = require('./csv.js');
const { withTransaction } = require('../../database/index.js');
const BinRange = require('../../database/models/binRange.js');
const { binRangeIssues, validateBinCsvRow } = require('../../schema/paymentMethod.js');
const { lockManager, lockKey } = require('../../shared/lock/index.js');
const { recordActivity } = require('../../shared/utils/activity.js');
const { newId } = require('../../shared/utils/ids.js');
const { containsFilter, paginate, parsePagination, parseSort } = require('../../shared/utils/pagination.js');
const { created, fail, ok, page } = require('../../shared/utils/serviceResult.js');
const { ActivityActions, ActivityResourceTypes } = require('../../types/activityActions.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { ErrorCodes } = require('../../types/errorCodes.js');

/**
 * BIN mapping (docs/CONTRACT.md 13.21): `/core/payment-methods/bins`. Data only - nothing reads it
 * at payment time (PayFlow never sees a card number). Active ranges of the same length never
 * overlap: every write checks and writes under lockKey.binRanges().
 */

const SORT_FIELDS = ['binFrom', 'createdAt'];
const UPDATABLE_FIELDS = ['country', 'bankCode', 'cardType', 'binFrom', 'binTo', 'active'];
const LOCK_WAIT_MS = 5000;
// An upload of 5000 rows checks and inserts in one go; give the lock lease room.
const UPLOAD_LOCK_TTL_MS = 60000;

/** Most data rows a CSV upload may hold. */
const MAX_CSV_ROWS = 5000;
/** Largest CSV upload, in bytes (1 MB). */
const MAX_CSV_BYTES = 1024 * 1024;
/** The CSV columns (header names, compared case-insensitively; any order). */
const CSV_COLUMNS = Object.freeze(['country', 'bank', 'type', 'bin_from', 'bin_to']);

/** @private 404 NOT_FOUND */
function binRangeNotFound(binRangeId) {
	return fail(HttpStatus.NOT_FOUND, 'BIN range not found', ErrorCodes.NOT_FOUND, {
		resource: 'BinRange',
		id: binRangeId,
	});
}

/** @private 400 VALIDATION_ERROR with `issues` */
function invalid(issues) {
	return fail(HttpStatus.BAD_REQUEST, issues[0].message, ErrorCodes.VALIDATION_ERROR, { issues });
}

/** @private 409 BIN_RANGE_OVERLAP */
function overlap(range, conflicting) {
	return fail(
		HttpStatus.CONFLICT,
		`BIN range ${range.binFrom}-${range.binTo} overlaps the active range ${conflicting.binFrom}-${conflicting.binTo}`,
		ErrorCodes.BIN_RANGE_OVERLAP,
		{ conflictingId: conflicting._id, binFrom: conflicting.binFrom, binTo: conflicting.binTo }
	);
}

/** @private the values of `fields` in a document */
function pick(doc, fields) {
	return Object.fromEntries(fields.map((field) => [field, doc?.[field] ?? null]));
}

/** @returns {object} the public resource of a stored range (without the internal binLength) */
function toBinResource(doc) {
	const source = typeof doc?.toObject === 'function' ? doc.toObject() : { ...doc };
	delete source.binLength;
	return source;
}

/**
 * The first ACTIVE range of the same length that overlaps `range`, other than `excludeId`.
 * @param {{ binFrom: string, binTo: string }} range same-length digit strings (they compare like numbers)
 * @returns {Promise<object|null>}
 */
async function findOverlap(range, excludeId = null) {
	const filter = {
		binLength: range.binFrom.length,
		active: true,
		binFrom: { $lte: range.binTo },
		binTo: { $gte: range.binFrom },
	};
	if (excludeId) filter._id = { $ne: excludeId };
	return BinRange.findOne(filter).sort({ binFrom: 1 }).lean().exec();
}

/** @private records a BIN change (platform-wide: no merchant) */
function binActivity(ctx, action, resourceId, description, extra, session) {
	return recordActivity({
		ctx,
		action,
		resourceType: ActivityResourceTypes.BIN_RANGE,
		resourceId,
		merchantId: null,
		description,
		...extra,
		session,
	});
}

/**
 * GET /core/payment-methods/bins - paginated. `search` is a case-insensitive "contains" match on
 * bankCode, cardType or binFrom (taken literally).
 * @param {object} query validated query (validateListBinRanges)
 */
async function listBinRanges(query) {
	const { sort } = parseSort(query.sort, SORT_FIELDS, '-createdAt');
	const filter = {};
	if (query.search) {
		const contains = containsFilter(query.search);
		filter.$or = [{ bankCode: contains }, { cardType: contains }, { binFrom: contains }];
	}
	if (query.country) filter.country = query.country;
	if (typeof query.active === 'boolean') filter.active = query.active;
	const { page: pageNumber, limit } = parsePagination(query);
	const { items, pagination } = await paginate(BinRange, filter, { page: pageNumber, limit, sort });
	return page(items.map(toBinResource), pagination);
}

/** GET /core/payment-methods/bins/:binRangeId */
async function getBinRange(binRangeId) {
	const range = await BinRange.findById(binRangeId).lean().exec();
	return range ? ok(toBinResource(range)) : binRangeNotFound(binRangeId);
}

/**
 * POST /core/payment-methods/bins - an active range that overlaps an active range of the same
 * length -> 409 BIN_RANGE_OVERLAP (`details.conflictingId`).
 * @param {object} input validated body (validateCreateBinRange)
 * @param {import('../../shared/utils/context').RequestContext} ctx
 */
async function createBinRange(input, ctx) {
	const actorId = ctx.actor?.id ?? null;
	const doc = {
		...input,
		active: input.active ?? true,
		binLength: input.binFrom.length,
		createdBy: actorId,
		updatedBy: actorId,
	};
	return lockManager.withLock(
		lockKey.binRanges(),
		async () => {
			if (doc.active) {
				const conflicting = await findOverlap(doc);
				if (conflicting) return overlap(doc, conflicting);
			}
			const range = await withTransaction(async (session) => {
				const [stored] = await BinRange.create([doc], { session });
				const resource = toBinResource(stored);
				await binActivity(
					ctx,
					ActivityActions.BIN_RANGE_CREATED,
					stored._id,
					`BIN range ${stored.binFrom}-${stored.binTo} (${stored.bankCode}) created`,
					{ changes: { before: null, after: resource } },
					session
				);
				return resource;
			});
			return created(range, 'BIN range created');
		},
		{ waitMs: LOCK_WAIT_MS }
	);
}

/**
 * PATCH /core/payment-methods/bins/:binRangeId - partial. The range as it would be after the
 * change must be valid (same length, binFrom <= binTo; 400 VALIDATION_ERROR on `binTo`) and, when
 * active, must not overlap another active range of the same length (409 BIN_RANGE_OVERLAP).
 * @param {string} binRangeId
 * @param {object} input validated partial body (validateUpdateBinRange)
 * @param {import('../../shared/utils/context').RequestContext} ctx
 */
async function updateBinRange(binRangeId, input, ctx) {
	return lockManager.withLock(
		lockKey.binRanges(),
		async () => {
			const before = await BinRange.findById(binRangeId).lean().exec();
			if (!before) return binRangeNotFound(binRangeId);
			const merged = { ...before, ...input };
			const issues = binRangeIssues(merged.binFrom, merged.binTo);
			if (issues.length > 0) return invalid(issues);
			if (merged.active) {
				const conflicting = await findOverlap(merged, binRangeId);
				if (conflicting) return overlap(merged, conflicting);
			}
			const set = { updatedBy: ctx.actor?.id ?? null, binLength: merged.binFrom.length };
			for (const field of UPDATABLE_FIELDS) {
				if (input[field] !== undefined) set[field] = input[field];
			}
			const changed = UPDATABLE_FIELDS.filter((field) => input[field] !== undefined && input[field] !== before[field]);
			const after = await withTransaction(async (session) => {
				const updated = await BinRange.findOneAndUpdate(
					{ _id: binRangeId },
					{ $set: set },
					{ returnDocument: 'after', runValidators: true, session }
				)
					.lean()
					.exec();
				if (!updated) return null;
				await binActivity(
					ctx,
					ActivityActions.BIN_RANGE_UPDATED,
					binRangeId,
					`BIN range ${updated.binFrom}-${updated.binTo} updated${changed.length > 0 ? ` (${changed.join(', ')})` : ''}`,
					{ changes: { before: pick(before, changed), after: pick(updated, changed) } },
					session
				);
				return updated;
			});
			return after ? ok(toBinResource(after), 'BIN range updated') : binRangeNotFound(binRangeId);
		},
		{ waitMs: LOCK_WAIT_MS }
	);
}

/**
 * DELETE /core/payment-methods/bins/:binRangeId - hard delete (BIN rows are plain data).
 * @returns {Promise<object>} ServiceResult, data = the deleted range
 */
async function deleteBinRange(binRangeId, ctx) {
	const deleted = await withTransaction(async (session) => {
		const removed = await BinRange.findOneAndDelete({ _id: binRangeId }, { session }).lean().exec();
		if (!removed) return null;
		await binActivity(
			ctx,
			ActivityActions.BIN_RANGE_DELETED,
			binRangeId,
			`BIN range ${removed.binFrom}-${removed.binTo} (${removed.bankCode}) deleted`,
			{ changes: { before: toBinResource(removed), after: null } },
			session
		);
		return removed;
	});
	return deleted ? ok(toBinResource(deleted), 'BIN range deleted') : binRangeNotFound(binRangeId);
}

/**
 * @private reads the CSV bytes into validated ranges.
 * @returns {{ ranges: object[], issues: object[] }} `ranges[i].rowNumber` = 1-based data row
 */
function readCsvRanges(buffer) {
	const fileIssue = (message) => ({ ranges: [], issues: [{ path: 'file', message }] });
	let text;
	try {
		text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
	} catch {
		return fileIssue('file must be UTF-8 text');
	}
	if (text.includes('\u0000')) return fileIssue('file must be a CSV text file');
	const { rows, error } = parseCsv(text);
	if (error) return fileIssue(`file is not valid CSV: ${error}`);
	if (rows.length === 0) return fileIssue(`file is empty: expected the header ${CSV_COLUMNS.join(',')}`);

	const header = rows[0].cells.map((cell) => cell.trim().toLowerCase());
	const missing = CSV_COLUMNS.filter((column) => !header.includes(column));
	const unknown = header.filter((column) => !CSV_COLUMNS.includes(column));
	if (missing.length > 0 || unknown.length > 0 || header.length !== CSV_COLUMNS.length) {
		return fileIssue(`file header must be ${CSV_COLUMNS.join(',')} (any order, case-insensitive)`);
	}
	const dataRows = rows.slice(1);
	if (dataRows.length === 0) return fileIssue('file has a header but no rows');
	if (dataRows.length > MAX_CSV_ROWS) return fileIssue(`file has ${dataRows.length} rows; at most ${MAX_CSV_ROWS}`);

	const ranges = [];
	const issues = [];
	dataRows.forEach(({ cells, line }, index) => {
		const rowNumber = index + 1;
		if (cells.length !== header.length) {
			issues.push({
				path: `rows.${rowNumber}`,
				message: `row ${rowNumber} (line ${line}): has ${cells.length} fields, expected ${header.length}`,
			});
			return;
		}
		const row = Object.fromEntries(header.map((column, position) => [column, cells[position]]));
		const validation = validateBinCsvRow(row, rowNumber);
		if (!validation.success) issues.push(...validation.details.issues);
		else ranges.push({ ...validation.data, rowNumber });
	});
	return { ranges, issues };
}

/**
 * @private overlaps of the uploaded ranges with each other and with the active stored ranges of
 * the same length: one issue per uploaded row that overlaps (path `rows.<n>.bin_from`).
 */
async function overlapIssues(ranges) {
	const lengths = [...new Set(ranges.map((range) => range.binFrom.length))];
	const stored = await BinRange.find({ active: true, binLength: { $in: lengths } })
		.select('binFrom binTo binLength')
		.lean()
		.exec();
	const flagged = new Map();
	const describe = (other) =>
		other.rowNumber ? `row ${other.rowNumber}` : `the active range ${other.binFrom}-${other.binTo} (${other._id})`;
	const flag = (range, other) => {
		if (!flagged.has(range.rowNumber)) {
			flagged.set(range.rowNumber, {
				path: `rows.${range.rowNumber}.bin_from`,
				message: `row ${range.rowNumber}: ${range.binFrom}-${range.binTo} overlaps ${describe(other)}`,
			});
		}
	};
	for (const length of lengths) {
		const all = [
			...stored.filter((range) => range.binLength === length),
			...ranges.filter((range) => range.binFrom.length === length),
		].sort((a, b) => (a.binFrom < b.binFrom ? -1 : a.binFrom > b.binFrom ? 1 : 0));
		// Sweep: `widest` is the range seen so far that reaches furthest; anything that starts inside
		// it overlaps it.
		let widest = null;
		for (const range of all) {
			if (widest && range.binFrom <= widest.binTo) {
				if (range.rowNumber) flag(range, widest);
				else if (widest.rowNumber) flag(widest, range);
			}
			if (!widest || range.binTo > widest.binTo) widest = range;
		}
	}
	return [...flagged.values()].sort((a, b) => a.path.localeCompare(b.path, 'en', { numeric: true }));
}

/**
 * POST /core/payment-methods/bins/upload - a CSV file (header country,bank,type,bin_from,bin_to,
 * case-insensitive, any order; at most 5000 rows and 1 MB). ALL OR NOTHING: any invalid row, or
 * any row that overlaps another row or an active stored range of the same length -> 400
 * VALIDATION_ERROR with one issue per problem (`rows.<n>.<column>`, n = 1-based data row; `file`
 * for the file as a whole) and nothing is stored. Uploaded ranges are active.
 * @param {{ buffer: Buffer }|undefined} file the uploaded file
 * @param {import('../../shared/utils/context').RequestContext} ctx
 * @returns {Promise<object>} ServiceResult 201, data `{ created, total }` (total = data rows in the file)
 */
async function uploadBinRanges(file, ctx) {
	if (!file?.buffer || file.buffer.length === 0) {
		return invalid([
			{ path: 'file', message: 'file is required: send the CSV as multipart/form-data in the field "file"' },
		]);
	}
	if (file.buffer.length > MAX_CSV_BYTES)
		return invalid([{ path: 'file', message: `file must be at most ${MAX_CSV_BYTES} bytes` }]);
	const { ranges, issues } = readCsvRanges(file.buffer);
	if (issues.length > 0) return invalid(issues);

	return lockManager.withLock(
		lockKey.binRanges(),
		async () => {
			const overlaps = await overlapIssues(ranges);
			if (overlaps.length > 0) return invalid(overlaps);
			const actorId = ctx.actor?.id ?? null;
			const docs = ranges.map(({ rowNumber: _rowNumber, ...range }) => ({
				_id: newId('binRange'),
				...range,
				binLength: range.binFrom.length,
				active: true,
				createdBy: actorId,
				updatedBy: actorId,
			}));
			await withTransaction(async (session) => {
				await BinRange.insertMany(docs, { session, ordered: true });
				await binActivity(
					ctx,
					ActivityActions.BIN_RANGES_UPLOADED,
					null,
					`${docs.length} BIN range(s) uploaded from a CSV file`,
					{ metadata: { created: docs.length, total: ranges.length } },
					session
				);
			});
			return created({ created: docs.length, total: ranges.length }, `${docs.length} BIN range(s) created`);
		},
		{ waitMs: LOCK_WAIT_MS, ttlMs: UPLOAD_LOCK_TTL_MS }
	);
}

Object.assign(module.exports, {
	MAX_CSV_ROWS,
	MAX_CSV_BYTES,
	CSV_COLUMNS,
	listBinRanges,
	getBinRange,
	createBinRange,
	updateBinRange,
	deleteBinRange,
	uploadBinRanges,
	findOverlap,
});
