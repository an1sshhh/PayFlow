#!/bin/bash

# Test the DB Migration Query API
# This script demonstrates how to use the new query functionality

API_BASE="http://localhost:3000/api/db-migration"

echo "🧪 Testing DB Migration Query API"
echo "================================="

# Test 1: Check if server is running
echo -e "\n1️⃣  Testing server connection..."
if curl -s "$API_BASE/files" > /dev/null 2>&1; then
    echo "✅ Server is running"
else
    echo "❌ Server is not running. Please start the server first:"
    echo "   cd /home/sandesh-ghone/work/payflow/payflow/payflow_new_hostpage"
    echo "   npm start"
    exit 1
fi

# Test 2: List available files
echo -e "\n2️⃣  Listing available migration files..."
curl -s -X GET "$API_BASE/files" | jq '.' || echo "Files endpoint response (raw):" && curl -s -X GET "$API_BASE/files"

# Test 3: Run migration with query (DRY RUN)
echo -e "\n3️⃣  Testing query-filtered migration (DRY RUN)..."
curl -s -X POST "$API_BASE/run" \
  -H "Content-Type: application/json" \
  -d '{
    "filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
    "query": {
      "trans_id": {
        "$in": ["KP22823166392917521046"]
      }
    },
    "dryRun": true,
    "batchSize": 1000
  }' | jq '.' || echo "Migration response (raw):" && curl -s -X POST "$API_BASE/run" \
  -H "Content-Type: application/json" \
  -d '{
    "filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
    "query": {
      "trans_id": {
        "$in": ["KP22823166392917521046"]
      }
    },
    "dryRun": true,
    "batchSize": 1000
  }'

# Test 4: Run migration with different query
echo -e "\n4️⃣  Testing status-based query (DRY RUN)..."
curl -s -X POST "$API_BASE/run" \
  -H "Content-Type: application/json" \
  -d '{
    "filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
    "query": {
      "status": "PARTIAL_REFUNDED"
    },
    "dryRun": true,
    "batchSize": 500
  }' | jq '.' || echo "Status query response (raw):" && curl -s -X POST "$API_BASE/run" \
  -H "Content-Type: application/json" \
  -d '{
    "filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
    "query": {
      "status": "PARTIAL_REFUNDED"
    },
    "dryRun": true,
    "batchSize": 500
  }'

# Test 5: Run migration with date range query
echo -e "\n5️⃣  Testing date range query (DRY RUN)..."
curl -s -X POST "$API_BASE/run" \
  -H "Content-Type: application/json" \
  -d '{
    "filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
    "query": {
      "createdAt.$date": {
        "$between": {
          "start": "2022-09-01",
          "end": "2022-09-30"
        }
      }
    },
    "dryRun": true
  }' | jq '.' || echo "Date range query response (raw):" && curl -s -X POST "$API_BASE/run" \
  -H "Content-Type: application/json" \
  -d '{
    "filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
    "query": {
      "createdAt.$date": {
        "$between": {
          "start": "2022-09-01",
          "end": "2022-09-30"
        }
      }
    },
    "dryRun": true
  }'

# Test 6: Run migration without query (all records)
echo -e "\n6️⃣  Testing migration without query - all records (DRY RUN)..."
curl -s -X POST "$API_BASE/run" \
  -H "Content-Type: application/json" \
  -d '{
    "filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
    "dryRun": true,
    "batchSize": 1000
  }' | jq '.' || echo "All records response (raw):" && curl -s -X POST "$API_BASE/run" \
  -H "Content-Type: application/json" \
  -d '{
    "filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
    "dryRun": true,
    "batchSize": 1000
  }'

echo -e "\n✅ All tests completed!"
echo -e "\n📋 What was tested:"
echo "   - Server connectivity"
echo "   - File listing endpoint"
echo "   - Query by transaction ID"
echo "   - Query by status"
echo "   - Query by date range"
echo "   - Migration without query"
echo -e "\n🎯 All tests used dryRun=true, so no actual data was migrated."
echo "🔧 To run actual migration, set dryRun=false in your API calls."
