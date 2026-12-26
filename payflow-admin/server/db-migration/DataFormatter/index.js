const fs = require('fs');

// Read and print data from vpay_mongo_orders.json
fs.readFile('28 Nov 2025/vpay_mongo_collection/vpay_mongo_refunds.json', 'utf8', (err, data) => {
    if (err) {
        console.error('Error reading file:', err);
        return;
    }
    
    // Split by newlines and filter out empty lines
    console.log('Raw data length:', data.length);
    const lines = data.trim().split('\n').filter(line => line.trim());
    
    // Parse each line as a separate JSON object
    const jsonArray = lines.map(line => JSON.parse(line));
    
    console.log('Modified records length:', jsonArray.length);

    // Write jsonArray to another file
    fs.writeFile('28 Nov 2025/vpay_mongo_collection/refunds.json', JSON.stringify(jsonArray, null, 2), 'utf8', (err) => {
        if (err) {
            console.error('Error writing file:', err);
            return;
        }
        console.log('Data successfully written to orders.json');
    });
    
    // Generate bulk MongoDB delete query
    const transIds = [];
    
    jsonArray.forEach((record, index) => {
        if (record.trans_id) {
            // Only add unique transaction IDs
            if (!transIds.includes(record.trans_id)) {
                transIds.push(record.trans_id);
            }
        }
    });

    console.log(`Found ${transIds.length} unique transaction IDs for bulk delete`);

    // Create bulk delete query using $in operator
    const bulkDeleteQuery = {
        collection: "orders",
        operation: "deleteMany",
        filter: {
            "trans_id": {
                "$in": transIds
            }
        },
        query_string: `db.orders.deleteMany({"trans_id": {"$in": ${transIds}}})`
    };
    
    // Create the output object for bulk delete query
    const deleteOutput = {
        total_records: jsonArray.length,
        unique_transaction_ids: transIds.length,
        transaction_ids: transIds,
        timestamp: new Date().toISOString(),
        bulk_delete_query: bulkDeleteQuery
    };
    
    // Write bulk delete query to a new file
    fs.writeFile('mongo-bulk-delete-query.json', JSON.stringify(deleteOutput, null, 2), 'utf8', (err) => {
        if (err) {
            console.error('Error writing bulk delete query file:', err);
            return;
        }
        console.log('Bulk delete query successfully written to mongo-bulk-delete-query.json');
    });
    
    // Also create a simple text file with just the MongoDB command
    fs.writeFile('mongo-bulk-delete-command.txt', bulkDeleteQuery.query_string, 'utf8', (err) => {
        if (err) {
            console.error('Error writing MongoDB bulk command file:', err);
            return;
        }
        console.log('MongoDB bulk delete command successfully written to mongo-bulk-delete-command.txt');
    });
});