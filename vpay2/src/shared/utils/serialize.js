/**
 * Converts stored data to its public JSON shape:
 *  - `_id` is exposed as `id`
 *  - `__v` is dropped
 *  - hydrated Mongoose documents go through their own toJSON() first (schema-level hidden fields)
 *  - Maps become plain objects, ObjectIds become strings
 * Works on lean objects, hydrated documents, arrays and nested structures. Never mutates its input.
 *
 * ApiResponse applies it to every `data` automatically. Call it yourself wherever a resource
 * leaves the system by another road: webhook payloads, activity log snapshots, job payloads.
 *
 * @param {*} value
 * @returns {*} public representation
 */
function toPublic(value) {
	if (value === null || value === undefined) return value;
	if (typeof value !== 'object') return value;
	if (value instanceof Date) return value;
	if (Buffer.isBuffer(value)) return value.toString('base64');
	if (Array.isArray(value)) return value.map(toPublic);
	if (value._bsontype === 'ObjectId' || value._bsontype === 'ObjectID') return value.toString();
	if (value instanceof Map) return toPublic(Object.fromEntries(value));
	if (value.$__ !== undefined && typeof value.toJSON === 'function') return toPublic(value.toJSON());

	const output = {};
	for (const [key, item] of Object.entries(value)) {
		if (key === '__v') continue;
		output[key === '_id' ? 'id' : key] = toPublic(item);
	}
	return output;
}

/**
 * toPublic() plus removal of the named top-level fields (for lean objects that explicitly
 * selected a `select: false` secret such as `secret` or `keyHash`).
 * @param {object} doc
 * @param {string[]} [hidden]
 */
function serialize(doc, hidden = []) {
	const output = toPublic(doc);
	if (output && typeof output === 'object' && !Array.isArray(output)) {
		for (const field of hidden) delete output[field];
	}
	return output;
}

/** @param {object[]} docs @param {string[]} [hidden] */
function serializeMany(docs, hidden = []) {
	return docs.map((doc) => serialize(doc, hidden));
}

module.exports = { toPublic, serialize, serializeMany };
