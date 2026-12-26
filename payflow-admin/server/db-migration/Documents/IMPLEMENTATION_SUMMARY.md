# DB Migration Query System - Implementation Summary

## 🎯 What You Now Have

I've successfully implemented a powerful query system for your DB migration module that allows you to filter JSON records before processing them. Here's what's been added:

### 📁 New Files Created

1. **`QueryEngine.js`** - Core query filtering engine with MongoDB-style operators
2. **`QueryBuilder.js`** - Fluent API for building queries easily
3. **`QUERY_USAGE_GUIDE.md`** - Comprehensive usage documentation
4. **`query-examples.js`** - Practical examples based on your data
5. **`test-queries.js`** - Test script that validates the implementation

### 🔧 Modified Files

1. **`MigrationRunner.js`** - Integrated query filtering into the migration process
2. **`service.js`** - Added query parameter support to `runMigrationService`
3. **`controller.js`** - Updated `runMigration` to accept query parameters
4. **`index.js`** - Added QueryEngine to exports

## 🚀 How to Use

### Basic API Call (Process All Records)

```bash
curl -X POST http://your-api/api/db-migration/run \
  -H "Content-Type: application/json" \
  -d '{
    "filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
    "dryRun": true,
    "batchSize": 1000
  }'
```

### Filter by Specific Transaction ID

```bash
curl -X POST http://your-api/api/db-migration/run \
  -H "Content-Type: application/json" \
  -d '{
    "filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
    "query": {
      "trans_id": {
        "$in": ["KP22823166392917521046"]
      }
    },
    "dryRun": true
  }'
```

### Filter by Date Range

```bash
curl -X POST http://your-api/api/db-migration/run \
  -H "Content-Type: application/json" \
  -d '{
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
  }'
```

### Filter by Multiple Transaction IDs

```bash
curl -X POST http://your-api/api/db-migration/run \
  -H "Content-Type: application/json" \
  -d '{
    "filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
    "query": {
      "trans_id": {
        "$in": ["KP22823166392917521046", "TXN123456", "TXN789012"]
      }
    },
    "dryRun": true
  }'
```

### Complex Query Example

```bash
curl -X POST http://your-api/api/db-migration/run \
  -H "Content-Type: application/json" \
  -d '{
    "filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
    "query": {
      "curr_code": "AED",
      "amount": {
        "$gte": 500,
        "$lte": 1000
      },
      "status": {
        "$in": ["CAPTURED", "PARTIAL_REFUNDED"]
      }
    },
    "dryRun": true
  }'
```

## 📊 Supported Query Types

### 1. **Date Filters**

- Between dates: `"createdAt.$date": {"$between": {"start": "2022-01-01", "end": "2022-12-31"}}`
- After date: `"createdAt.$date": {"$gte": "2022-09-01"}`
- Before date: `"createdAt.$date": {"$lte": "2022-12-31"}`

### 2. **Transaction ID Filters**

- Single ID: `"trans_id": "KP22823166392917521046"`
- Multiple IDs: `"trans_id": {"$in": ["ID1", "ID2", "ID3"]}`

### 3. **Amount Filters**

- Exact amount: `"amount": 800`
- Greater than: `"amount": {"$gt": 500}`
- Range: `"amount": {"$gte": 100, "$lte": 1000}`

### 4. **Status Filters**

- Single status: `"status": "CAPTURED"`
- Multiple statuses: `"status": {"$in": ["CAPTURED", "PARTIAL_REFUNDED"]}`

### 5. **Merchant Filters**

- By merchant ID: `"merchant.id.$oid": "6297347736c29b44bd6de9d2"`

### 6. **Currency Filters**

- By currency: `"curr_code": "AED"`

### 7. **Email Filters**

- Contains text: `"customer_email": {"$contains": "payflow.test"}`

### 8. **OR Conditions**

```json
{
	"$or": [{ "amount": { "$gte": 1000 } }, { "status": "REFUNDED" }]
}
```

## 🛠️ Query Operators

- **`$eq`**: Equal to (default behavior)
- **`$ne`**: Not equal to
- **`$gt`**: Greater than
- **`$gte`**: Greater than or equal to
- **`$lt`**: Less than
- **`$lte`**: Less than or equal to
- **`$in`**: Value in array
- **`$nin`**: Value not in array
- **`$between`**: Value between two dates/numbers
- **`$contains`**: String contains substring (case-insensitive)
- **`$regex`**: Regular expression match
- **`$exists`**: Field exists or doesn't exist
- **`$and`**: All conditions must be true (default)
- **`$or`**: At least one condition must be true

## 📈 What Happens When You Run a Query

1. **File Loading**: Your JSON file is loaded as usual
2. **Query Validation**: The query syntax is validated
3. **Filtering**: Only records matching your query are selected
4. **Statistics**: You get stats about how many records matched
5. **Processing**: Only the filtered records go through migration
6. **Response**: You get detailed information about what was processed

### Example Response

```json
{
	"success": true,
	"data": {
		"migrationId": "migration_1699726932477_abc123def",
		"filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
		"result": {
			"totalRecords": 25,
			"originalFileRecords": 500,
			"filterEfficiency": "5.00%",
			"processed": 25,
			"errors": 0,
			"successRate": "100.00%"
		}
	}
}
```

## 🧪 Testing Your Queries

Always test with `"dryRun": true` first:

```bash
# Test your query without actually migrating data
curl -X POST http://your-api/api/db-migration/run \
  -H "Content-Type: application/json" \
  -d '{
    "filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
    "query": {"trans_id": {"$in": ["KP22823166392917521046"]}},
    "dryRun": true
  }'
```

## 🎯 Real-World Examples for Your Data

Based on your sample file (`tezpay_test_2025-11-11T17-22-12-477Z.json`):

### Get Only Your Specific Transaction

```json
{
	"filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
	"query": {
		"trans_id": "KP22823166392917521046"
	},
	"dryRun": true
}
```

### Get All PARTIAL_REFUNDED Orders

```json
{
	"filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
	"query": {
		"status": "PARTIAL_REFUNDED"
	},
	"dryRun": true
}
```

### Get Orders from September 2022

```json
{
	"filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
	"query": {
		"createdAt.$date": {
			"$between": {
				"start": "2022-09-01T00:00:00.000Z",
				"end": "2022-09-30T23:59:59.999Z"
			}
		}
	},
	"dryRun": true
}
```

## ⚡ Performance Benefits

- **Reduced Processing**: Only filter-matching records are processed
- **Faster Migration**: Less data to transform and insert
- **Lower Memory Usage**: Smaller data sets in memory
- **Better Logging**: Clear statistics on what was filtered

## 🔍 Query Validation

The system automatically validates your queries and will tell you:

- If you're using unsupported operators
- If your date ranges are malformed
- If your query structure is invalid
- Performance warnings for complex queries

## 🏁 You're All Set!

Your DB migration system now supports:

- ✅ Basic field filtering (equals, not equals)
- ✅ Numeric comparisons (greater than, less than, ranges)
- ✅ Array filtering (in, not in)
- ✅ Date range filtering with MongoDB date format support
- ✅ String pattern matching (contains, regex)
- ✅ Nested object field access (merchant.id.$oid)
- ✅ Complex logical operations (AND, OR)
- ✅ Query validation and helpful error messages
- ✅ Performance statistics and filtering efficiency

Start with simple queries and `dryRun: true` to get familiar with the system!
