# 📊 Database Migration System - User Guide

A simple and powerful system for migrating data to your database using JSON files. This guide explains how to use the system in easy-to-understand terms.

## 🎯 What Does This System Do?

This system helps you upload data files and run migrations (data updates/inserts) to your database in a controlled and safe way. Think of it like importing data from Excel, but for databases.

## 🗂️ How the System is Organized

The system works with **folders** to organize different types of migrations:

- **`orders`** folder: For migrating order-related data
- **`refunds`** folder: For migrating refund-related data

Each folder can contain multiple JSON files that you want to process.

## 🔐 Authentication Required

All APIs require authentication headers:

- **Migration ID**: `sandesh-db-role`
- **Password**: `Admin@123`

These must be sent as headers with every request:

```http
x-migration-id: sandesh-db-role
x-migration-password: Admin@123
```

## 📋 Available APIs

### 1. 📤 Upload File API

**Purpose**: Upload a JSON file to a specific folder for later migration.

**Endpoint**: `POST /db-migrations?folderName={folder}`

**How to use**:

- Choose which folder to upload to (`orders` or `refunds`)
- Select your JSON file
- Upload it using the API

**Example**:

```bash
# Upload file to orders folder
curl --location 'http://localhost:8000/db-migrations?folderName=orders' \
--header 'x-migration-id: sandesh-db-role' \
--header 'x-migration-password: Admin@123' \
--header 'Accept: application/json' \
--form 'migrationFile=@"/home/ankit-gaikwad/Desktop/PayFlow DB migration (2)/data_files_tez/tezpay-dev-records.json"' \
--form 'description="Test migration upload"'

# Upload file to refunds folder
curl --location 'http://localhost:8000/db-migrations?folderName=refunds' \
--header 'x-migration-id: sandesh-db-role' \
--header 'x-migration-password: Admin@123' \
--header 'Accept: application/json' \
--form 'migrationFile=@"/home/sandesh-ghone/work/payflow/payflow/PayFlow DB Migration/data_files/tezpay_test.json"' \
--form 'description="Test migration upload"'
```

**What happens**:

- File gets uploaded with a timestamp in the filename
- File is stored in the specified folder
- You get a success message with file details

---

### 2. 📁 List Files API

**Purpose**: See all uploaded files in a specific folder.

**Endpoint**: `GET /db-migrations/files?folderName={folder}`

**Example**:

```bash
# List all files in orders folder
curl --location 'http://localhost:8000/db-migrations/files?folderName=orders' \
--header 'x-migration-id: sandesh-db-role' \
--header 'x-migration-password: Admin@123' \
--header 'Accept: application/json'

# List all files in refunds folder
curl --location 'http://localhost:8000/db-migrations/files?folderName=refunds' \
--header 'x-migration-id: sandesh-db-role' \
--header 'x-migration-password: Admin@123' \
--header 'Accept: application/json'
```

**Response**: You'll get a list of all files with their names and details.

---

### 3. 📥 Download File API

**Purpose**: Download a previously uploaded file.

**Endpoint**: `POST /db-migrations/download?folderName={folder}`

**Example**:

```bash
# Download a specific file from orders folder
curl --location 'http://localhost:8000/db-migrations/download?folderName=orders' \
--header 'x-migration-id: sandesh-db-role' \
--header 'x-migration-password: Admin@123' \
--header 'Accept: application/json' \
--header 'Content-Type: application/json' \
--data '{
    "filename": "tezpay_test_2025-11-11T09-49-07-771Z.json"
}'
```

---

### 4. 🚀 Run Migration API (Orders)

**Purpose**: Process uploaded order files and migrate data to the database.

**Endpoint**: `POST /db-migrations/run?folderName=orders`

**Required Parameters for Orders**:

- `filename`: Name of the uploaded file
- `merchantMapping`: Mapping configuration for merchants
- `acquirerMapping`: Mapping configuration for acquirers
- `batchSize`: How many records to process at once (recommended: 1000)

**Optional Parameters**:

- `dryRun`: Set to `true` to test without actually updating the database
- `query`: Filter which records to process (see filtering section below)

**Example**:

```bash
# Run orders migration
curl --location 'http://localhost:8000/db-migrations/run?folderName=orders' \
--header 'x-migration-id: sandesh-db-role' \
--header 'x-migration-password: Admin@123' \
--header 'Content-Type: application/json' \
--data '{
    "filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
    "merchantMapping": {
        "6699f6874c4fc56fc79aef4c": {
            "id": "690341e6f014ca6bbfa31b98",
            "name": "Hrishikesh Yoga Studio",
            "mid": "1bce719ead145471b56a"
        }
    },
    "acquirerMapping": {
        "6784bfabf7de43076b3a97fd": {
            "id": "662a6447196bd574bfb0eb88",
            "name": "theMAP nonseamless",
            "type": "POST_FORM_3DS"
        }
    },
    "batchSize": 10,
    "dryRun": false
}'
```

---

### 5. 💰 Run Migration API (Refunds)

**Purpose**: Process uploaded refund files and migrate data to the database.

**Endpoint**: `POST /db-migrations/refund?folderName=refunds`

**Required Parameters for Refunds**:

- `filename`: Name of the uploaded file
- `batchSize`: How many records to process at once (recommended: 1000)

**Optional Parameters**:

- `dryRun`: Set to `true` to test without actually updating the database

**Example**:

```bash
# Run refunds migration
curl --location 'http://localhost:8000/db-migrations/refund?folderName=refunds' \
--header 'x-migration-id: sandesh-db-role' \
--header 'x-migration-password: Admin@123' \
--header 'Content-Type: application/json' \
--data '{
    "filename": "refund_2025-11-11T07-24-06-653Z.json",
    "batchSize": 1,
    "dryRun": false
}'
```

## 🔍 Advanced Filtering (Optional)

You can filter which records to process using the `query` parameter. This is useful when you want to process only specific records from a large file.

### Filter by Transaction IDs

```json
{
  "filename": "orders-data_2025-11-13T10-30-45-123Z.json",
  "query": {
    "trans_id": {
      "$in": ["TXN123456", "TXN789012", "TXN345678"]
    }
  },
  "merchantMapping": {...},
  "acquirerMapping": {...},
  "batchSize": 1000,
  "dryRun": true
}
```

### Filter by Date Range

```json
{
  "filename": "orders-data_2025-11-13T10-30-45-123Z.json",
  "query": {
    "createdAt.$date": {
      "$between": {
        "start": "2025-01-01",
        "end": "2025-12-31"
      }
    }
  },
  "merchantMapping": {...},
  "acquirerMapping": {...},
  "batchSize": 1000,
  "dryRun": true
}
```

### Filter by Amount Range

```json
{
  "filename": "orders-data_2025-11-13T10-30-45-123Z.json",
  "query": {
    "amount": {
      "$gte": 100,
      "$lte": 1000
    }
  },
  "merchantMapping": {...},
  "acquirerMapping": {...},
  "batchSize": 1000,
  "dryRun": true
}
```

## 🛡️ Safety Features

### 1. Dry Run Mode

Always test your migration first by setting `"dryRun": true`. This will:

- Show you what would be processed
- Not make any actual database changes
- Give you a preview of the results

### 2. Batch Processing

The system processes records in batches to avoid overwhelming the database:

- Recommended batch size: 1000 records
- Adjust based on your system's capacity

### 3. Detailed Logging

All migration activities are logged for audit purposes:

- What was processed
- When it was processed
- Who ran the migration
- Any errors that occurred

## 📝 Complete Workflow Example

Here's a complete example of how to use the system:

### Step 1: Upload your file

```bash
curl --location 'http://localhost:8000/db-migrations?folderName=orders' \
--header 'x-migration-id: sandesh-db-role' \
--header 'x-migration-password: Admin@123' \
--header 'Accept: application/json' \
--form 'migrationFile=@"/home/ankit-gaikwad/Desktop/PayFlow DB migration (2)/data_files_tez/tezpay-dev-records.json"' \
--form 'description="Test migration upload"'
```

### Step 2: List files to confirm upload

```bash
curl --location 'http://localhost:8000/db-migrations/files?folderName=orders' \
--header 'x-migration-id: sandesh-db-role' \
--header 'x-migration-password: Admin@123' \
--header 'Accept: application/json'
```

### Step 3: Test migration with dry run

```bash
curl --location 'http://localhost:8000/db-migrations/run?folderName=orders' \
--header 'x-migration-id: sandesh-db-role' \
--header 'x-migration-password: Admin@123' \
--header 'Content-Type: application/json' \
--data '{
    "filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
    "merchantMapping": {
        "6699f6874c4fc56fc79aef4c": {
            "id": "690341e6f014ca6bbfa31b98",
            "name": "Hrishikesh Yoga Studio",
            "mid": "1bce719ead145471b56a"
        }
    },
    "acquirerMapping": {
        "6784bfabf7de43076b3a97fd": {
            "id": "662a6447196bd574bfb0eb88",
            "name": "theMAP nonseamless",
            "type": "POST_FORM_3DS"
        }
    },
    "batchSize": 10,
    "dryRun": true
}'
```

### Step 4: Run actual migration

```bash
curl --location 'http://localhost:8000/db-migrations/run?folderName=orders' \
--header 'x-migration-id: sandesh-db-role' \
--header 'x-migration-password: Admin@123' \
--header 'Content-Type: application/json' \
--data '{
    "filename": "tezpay_test_2025-11-11T17-22-12-477Z.json",
    "merchantMapping": {
        "6699f6874c4fc56fc79aef4c": {
            "id": "690341e6f014ca6bbfa31b98",
            "name": "Hrishikesh Yoga Studio",
            "mid": "1bce719ead145471b56a"
        }
    },
    "acquirerMapping": {
        "6784bfabf7de43076b3a97fd": {
            "id": "662a6447196bd574bfb0eb88",
            "name": "theMAP nonseamless",
            "type": "POST_FORM_3DS"
        }
    },
    "batchSize": 10,
    "dryRun": false
}'
```

## ⚠️ Important Notes

1. **Always use dry run first**: Never run a migration without testing it first
2. **File size limit**: Maximum file size is 10MB
3. **Supported formats**: Only JSON and CSV files are allowed
4. **Folder names**: Currently only `orders` and `refunds` folders are supported
5. **Batch size**: Start with smaller batch sizes (500-1000) and increase if needed
6. **Authentication**: Never share the migration credentials
7. **File naming**: Files are automatically timestamped when uploaded

## 🆘 Troubleshooting

### Common Issues:

**"No file uploaded"**

- Make sure you're using `-F "migrationFile=@/path/to/file"` in curl
- Check that the file path is correct

**"Invalid migration credentials"**

- Verify the headers are correct: `x-migration-id` and `x-migration-password`
- Make sure there are no extra spaces in the header values

**"File not found"**

- Use the exact filename returned from the list files API
- Remember that uploaded files get timestamps added to their names

**"Migration failed"**

- Check the error message in the response
- Verify your JSON file format is correct
- Make sure required mappings are provided for orders

## 📞 Support

If you need help or encounter issues:

1. Check the log files in the `logs/` directory
2. Verify your file format matches the expected structure
3. Test with a small subset of data first
4. Contact the development team with specific error messages

---

_This system is designed to be safe, reliable, and easy to use. Always test with dry runs before processing production data!_
