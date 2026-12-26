/**
 * Practical Query Examples for DB Migration
 * Based on the sample order data structure
 */
const QueryBuilder = require('./query-builder');

// Example queries that can be used with your sample data

console.log('='.repeat(80));
console.log('DB MIGRATION QUERY EXAMPLES');
console.log('='.repeat(80));

// 1. Filter by specific transaction ID (from your sample: KP22823166392917521046)
const query1 = QueryBuilder.create().transactionIds(['KP22823166392917521046']).build();

console.log('\n1. Filter by specific transaction ID:');
console.log(JSON.stringify(query1, null, 2));

// 2. Filter orders created in September 2022
const query2 = QueryBuilder.create().createdBetween('2022-09-01', '2022-09-30').build();

console.log('\n2. Filter orders created in September 2022:');
console.log(JSON.stringify(query2, null, 2));

// 3. Filter PARTIAL_REFUNDED orders
const query3 = QueryBuilder.create().status(['PARTIAL_REFUNDED']).build();

console.log('\n3. Filter PARTIAL_REFUNDED orders:');
console.log(JSON.stringify(query3, null, 2));

// 4. Filter by merchant ID (from your sample)
const query4 = QueryBuilder.create().merchantId('6297347736c29b44bd6de9d2').build();

console.log('\n4. Filter by merchant ID:');
console.log(JSON.stringify(query4, null, 2));

// 5. Filter by amount range (500 to 1000 AED)
const query5 = QueryBuilder.create().amountRange(500, 1000).currency('AED').build();

console.log('\n5. Filter by amount range and currency:');
console.log(JSON.stringify(query5, null, 2));

// 6. Filter by customer email domain
const query6 = QueryBuilder.create().customerEmail('payflow.test').build();

console.log('\n6. Filter by customer email domain:');
console.log(JSON.stringify(query6, null, 2));

// 7. Filter CARD payments only
const query7 = QueryBuilder.create().paymentMethodType('CARD').build();

console.log('\n7. Filter CARD payments only:');
console.log(JSON.stringify(query7, null, 2));

// 8. Complex query: High-value AED orders that are captured or partially refunded
const query8 = QueryBuilder.create()
	.currency('AED')
	.greaterThanOrEqual('amount', 500)
	.status(['CAPTURED', 'PARTIAL_REFUNDED'])
	.build();

console.log('\n8. Complex query - High-value AED orders:');
console.log(JSON.stringify(query8, null, 2));

// 9. Orders with specific acquirer
const query9 = QueryBuilder.create().contains('acquirer_name', 'MASTERCARD').build();

console.log('\n9. Orders with MASTERCARD acquirer:');
console.log(JSON.stringify(query9, null, 2));

// 10. OR condition: Either high amount OR refunded status
const query10 = QueryBuilder.create()
	.or([{ amount: { $gte: 1000 } }, { status: 'REFUNDED' }])
	.build();

console.log('\n10. OR condition - High amount OR refunded:');
console.log(JSON.stringify(query10, null, 2));

console.log('\n' + '='.repeat(80));
console.log('READY-TO-USE API PAYLOADS');
console.log('='.repeat(80));

// API payload examples for direct use
const apiPayload1 = {
	filename: 'tezpay_test_2025-11-11T17-22-12-477Z.json',
	query: query1,
	dryRun: true,
	batchSize: 1000,
};

console.log('\nAPI Payload 1 - Filter specific transaction:');
console.log(JSON.stringify(apiPayload1, null, 2));

const apiPayload2 = {
	filename: 'tezpay_test_2025-11-11T17-22-12-477Z.json',
	query: query8,
	dryRun: true,
	batchSize: 500,
};

console.log('\nAPI Payload 2 - Complex filter:');
console.log(JSON.stringify(apiPayload2, null, 2));

// Utility function to build query from common parameters
function buildQueryFromParams(params) {
	const builder = QueryBuilder.create();

	if (params.transIds) {
		builder.transactionIds(params.transIds);
	}

	if (params.dateFrom && params.dateTo) {
		builder.createdBetween(params.dateFrom, params.dateTo);
	} else if (params.dateFrom) {
		builder.dateFrom('createdAt.$date', params.dateFrom);
	} else if (params.dateTo) {
		builder.dateTo('createdAt.$date', params.dateTo);
	}

	if (params.status) {
		builder.status(params.status);
	}

	if (params.merchantId) {
		builder.merchantId(params.merchantId);
	}

	if (params.currency) {
		builder.currency(params.currency);
	}

	if (params.amountMin && params.amountMax) {
		builder.amountRange(params.amountMin, params.amountMax);
	} else if (params.amountMin) {
		builder.greaterThanOrEqual('amount', params.amountMin);
	} else if (params.amountMax) {
		builder.lessThanOrEqual('amount', params.amountMax);
	}

	if (params.customerEmail) {
		builder.customerEmail(params.customerEmail);
	}

	return builder.build();
}

// Example usage of utility function
const exampleParams = {
	transIds: ['KP22823166392917521046'],
	dateFrom: '2022-09-01',
	dateTo: '2022-12-31',
	status: ['CAPTURED', 'PARTIAL_REFUNDED'],
	currency: 'AED',
	amountMin: 100,
};

const utilityQuery = buildQueryFromParams(exampleParams);
console.log('\nUtility-built query:');
console.log(JSON.stringify(utilityQuery, null, 2));

console.log('\n' + '='.repeat(80));
console.log('Copy any of the above queries to use in your API calls!');
console.log('='.repeat(80));

// Export for use in other modules
module.exports = {
	QueryBuilder,
	buildQueryFromParams,
	exampleQueries: {
		specificTransactionId: query1,
		septemberOrders: query2,
		partialRefunded: query3,
		byMerchant: query4,
		amountAndCurrency: query5,
		emailDomain: query6,
		cardPayments: query7,
		complexHighValue: query8,
		mastercardAcquirer: query9,
		orCondition: query10,
	},
};
