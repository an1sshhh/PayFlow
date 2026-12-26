'use strict';

/**
 * Task 9.4 — Schema test for `mrt_card_bin` field on the Order Mongoose schema.
 * Requirements: 3.5
 */

const mongoose = require('mongoose');

// Require the model module. Jest caches the module so the schema is only
// compiled once; we extract the schema from the registered model.
let OrderModel;
let schema;

beforeAll(() => {
	// Guard against "Cannot overwrite model once compiled" when other test
	// files also register the same model in the same Jest worker.
	try {
		OrderModel = require('./order.js');
	} catch {
		OrderModel = mongoose.model('orders');
	}
	schema = OrderModel.schema;
});

describe('Order schema — mrt_card_bin field', () => {
	test('path mrt_card_bin is defined in the schema', () => {
		const path = schema.paths['mrt_card_bin'];
		expect(path).toBeDefined();
	});

	test('mrt_card_bin has type Mixed (Schema.Types.Mixed)', () => {
		const path = schema.paths['mrt_card_bin'];
		// Mongoose represents { type: Object } as a Mixed SchemaType
		expect(path).toBeInstanceOf(mongoose.Schema.Types.Mixed);
	});

	test('mrt_card_bin has no required constraint', () => {
		const path = schema.paths['mrt_card_bin'];
		// isRequired is undefined/null/false when no required validator is set
		expect(path.isRequired).toBeFalsy();
	});

	test('mrt_card_bin has no default value', () => {
		const path = schema.paths['mrt_card_bin'];
		// defaultValue is undefined when no default is configured
		expect(path.defaultValue == null).toBe(true);
	});

	test('a document without mrt_card_bin passes schema validation', async () => {
		// Build a plain object matching mandatory schema constraints and
		// validate it synchronously via the schema's validate() method.
		const doc = new OrderModel({
			trans_id: 'TESTTRANSID01',
			merchant: {
				id: new mongoose.Types.ObjectId(),
				name: 'Test Merchant',
				mid: 'MID123',
			},
		});

		// validateSync() returns undefined when there are no validation errors
		// for paths we set; mrt_card_bin being absent must not cause an error.
		const validationError = doc.validateSync(['mrt_card_bin', 'merchant']);
		expect(validationError).toBeUndefined();
	});
});
