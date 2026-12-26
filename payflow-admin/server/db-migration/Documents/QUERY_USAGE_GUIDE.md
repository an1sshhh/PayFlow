# DB Migration Query API Usage Guide

## Overview

The DB Migration module now supports powerful query filtering to process only specific records from your JSON files. You can filter records based on dates, transaction IDs, amounts, merchant IDs, and more.

## API Endpoint

```
POST /api/db-migration/run
```

## Query Examples

### 1. Basic Usage (No Query - Process All Records)

```json
{
	"filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
	"batchSize": 1000,
	"dryRun": true
}
```

### 2. Filter by Date Range

```json
{
	"filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
	"query": {
		"createdAt.$date": {
			"$between": {
				"start": "2022-09-01",
				"end": "2022-12-31"
			}
		}
	},
	"dryRun": true
}
```

### 3. Filter by Transaction IDs

```json
{
	"filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
	"query": {
		"trans_id": {
			"$in": ["KP22823166392917521046", "TXN123456", "TXN789012"]
		}
	},
	"dryRun": true
}
```

### 4. Filter by Amount Range

```json
{
	"filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
	"query": {
		"amount": {
			"$gte": 100,
			"$lte": 1000
		}
	},
	"dryRun": true
}
```

### 5. Filter by Status

```json
{
	"filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
	"query": {
		"status": {
			"$in": ["CAPTURED", "PARTIAL_REFUNDED", "REFUNDED"]
		}
	},
	"dryRun": true
}
```

### 6. Filter by Merchant ID

```json
{
	"filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
	"query": {
		"merchant.id.$oid": "6297347736c29b44bd6de9d2"
	},
	"dryRun": true
}
```

### 7. Filter by Currency

```json
{
	"filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
	"query": {
		"curr_code": "AED"
	},
	"dryRun": true
}
```

### 8. Filter by Customer Email (Contains)

```json
{
	"filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
	"query": {
		"customer_email": {
			"$contains": "payflow.test"
		}
	},
	"dryRun": true
}
```

### 9. Complex Query with Multiple Conditions (AND)

```json
{
	"filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
	"query": {
		"amount": {
			"$gte": 500
		},
		"curr_code": "AED",
		"status": {
			"$in": ["CAPTURED", "PARTIAL_REFUNDED"]
		},
		"createdAt.$date": {
			"$gte": "2022-09-01"
		}
	},
	"dryRun": true
}
```

### 10. OR Query Example

```json
{
	"filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
	"query": {
		"$or": [
			{
				"amount": {
					"$gte": 1000
				}
			},
			{
				"status": "REFUNDED"
			}
		]
	},
	"dryRun": true
}
```

## Query Parameters with Common Shortcuts

You can also use these simplified query parameters:

### Date Range Shortcuts

```json
{
	"filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
	"dateFrom": "2022-09-01",
	"dateTo": "2022-12-31",
	"dryRun": true
}
```

### Transaction IDs Shortcut

```json
{
	"filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
	"transIds": ["KP22823166392917521046", "TXN123456"],
	"dryRun": true
}
```

### Amount Range Shortcut

```json
{
	"filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
	"amountFrom": 100,
	"amountTo": 1000,
	"dryRun": true
}
```

## Supported Query Operators

### Comparison Operators

- `$eq`: Equal to
- `$ne`: Not equal to
- `$gt`: Greater than
- `$gte`: Greater than or equal to
- `$lt`: Less than
- `$lte`: Less than or equal to

### Array Operators

- `$in`: Value is in array
- `$nin`: Value is not in array

### String Operators

- `$regex`: Regular expression match
- `$contains`: String contains substring (case-insensitive)

### Date Operators

- `$between`: Date is between start and end dates

### Logical Operators

- `$and`: All conditions must be true (default behavior)
- `$or`: At least one condition must be true

### Existence Operators

- `$exists`: Field exists or doesn't exist

## Response Format

The API will return statistics about the query filtering:

```json
{
  "success": true,
  "data": {
    "migrationId": "migration_1699726932477_abc123def",
    "filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
    "config": {
      "query": { ... },
      "batchSize": 1000,
      "dryRun": true
    },
    "result": {
      "filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
      "totalRecords": 150,
      "processed": 150,
      "errors": 0,
      "duplicatesSkipped": 0,
      "successRate": "100.00%",
      "dryRun": true,
      "queryStats": {
        "originalRecords": 500,
        "filteredRecords": 150,
        "filterEfficiency": "30.00%"
      }
    }
  }
}
```

## Field Paths for Nested Objects

For MongoDB-style documents with nested objects, use dot notation:

- `merchant.id.$oid` - For MongoDB ObjectId
- `createdAt.$date` - For MongoDB Date
- `billing_details.email` - For nested email field
- `payment_method_details.type` - For payment method type
- `acquirer_info.MID` - For acquirer merchant ID

## Testing Your Queries

Always use `"dryRun": true` when testing queries to see what records would be processed without actually migrating them to the database.

## Error Handling

The API will validate your query syntax and return helpful error messages:

- Invalid operators
- Malformed date ranges
- Missing required properties for complex operators
- Field path validation

## Performance Tips

1. Use specific filters to reduce the number of records processed
2. Combine multiple conditions for more precise filtering
3. Use `$in` operator for multiple specific values
4. Date range queries are efficient for time-based filtering
5. Test with `dryRun: true` first to verify your query logic
