const mongoose = require('mongoose');

const { idDefault } = require('../shared/utils/ids.js');

/**
 * Conventions shared by every model in src/database/models:
 *  - `_id` is a prefixed string id (src/shared/utils/ids.js); references are plain string ids.
 *  - `createdAt` / `updatedAt` on every collection unless the model says otherwise.
 *  - Status / enum-like fields are plain Strings whose values come from src/types (app-defined
 *    strings, not Mongoose enums).
 *  - Monetary fields are integer minor units (moneyField).
 *  - JSON output renames `_id` to `id` and drops `__v` and the model's hidden fields.
 */

function publicTransform(ret, hidden) {
	const output = { ...ret };
	if ('_id' in output) {
		output.id = output._id;
		delete output._id;
	}
	delete output.__v;
	for (const field of hidden) delete output[field];
	return output;
}

/**
 * Schema options for a top-level collection.
 * @param {string} collection collection name
 * @param {{ hidden?: string[], timestamps?: boolean | object }} [options]
 */
function baseOptions(collection, options = {}) {
	const hidden = options.hidden ?? [];
	return {
		collection,
		timestamps: options.timestamps ?? true,
		versionKey: false,
		minimize: false,
		toJSON: { transform: (_doc, ret) => publicTransform(ret, hidden) },
	};
}

/** Options for embedded sub-schemas: no own _id. */
const SUB = Object.freeze({ _id: false, versionKey: false, minimize: false });

/** AES-256-GCM box of the secret fields (src/shared/utils/secretBox.js), all base64. */
const secretBoxSchema = new mongoose.Schema(
	{
		v: { type: Number, required: true }, // master key / format version
		iv: { type: String, required: true },
		tag: { type: String, required: true },
		data: { type: String, required: true },
	},
	SUB
);

/** `_id` definition with a prefixed-id default: `_id: idField('payment')`. */
function idField(kind) {
	return { type: String, default: idDefault(kind) };
}

/** Integer minor-units money field. */
function moneyField(extra = {}) {
	return {
		type: Number,
		validate: {
			validator: (value) => value === null || value === undefined || Number.isSafeInteger(value),
			message: '{PATH} must be an integer number of minor units',
		},
		...extra,
	};
}

/**
 * Idempotent model registration (safe when Jest re-evaluates a module or nodemon reloads).
 * @param {string} name model name, e.g. 'Payment'
 * @param {mongoose.Schema} schema
 * @param {string} collection collection name, e.g. 'payments'
 * @returns {mongoose.Model}
 */
function defineModel(name, schema, collection) {
	return mongoose.models[name] ?? mongoose.model(name, schema, collection);
}

/**
 * `acquirerAccount` of payments, attempts and refunds: which of the merchant's acquirer accounts
 * the transaction was made with - the acquirer entry's id and its non-secret fingerprint
 * (src/modules/payment/merchantAccount.js). null = made before merchants had their own accounts.
 */
function acquirerAccountField() {
	const schema = new mongoose.Schema(
		{
			credentialId: { type: String, default: null }, // MerchantGatewayCredential._id
			fingerprint: { type: String, default: null }, // accountFingerprint(gatewayCode, publicValues)
		},
		SUB
	);
	return { type: schema, default: null };
}

module.exports = {
	baseOptions,
	SUB,
	secretBoxSchema,
	idField,
	moneyField,
	acquirerAccountField,
	defineModel,
	Schema: mongoose.Schema,
};
