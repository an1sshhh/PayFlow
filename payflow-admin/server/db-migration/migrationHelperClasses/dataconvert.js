const fs = require('fs');

// Read and print data from data.json
fs.readFile('/home/ankit-gaikwad/Desktop/PAYFLOW/payflow_new_hostpage/db_migration_data/orders/tezpay-dev-records_2025-11-13T10-04-01-338Z.json', 'utf8', (err, data) => {
    if (err) {
        console.error('Error reading file:', err);
        return;
    }
    
    // Parse each line as a separate JSON object
    const parsedData = JSON.parse(data);
		const jsonArray = parsedData.map(line => line.trans_id).filter(Boolean);
    
    console.log(jsonArray);
    console.log('Total records:', jsonArray.length);
    
    // Write jsonArray to another file
    fs.writeFile('output.json', JSON.stringify(jsonArray, null, 2), 'utf8', (err) => {
        if (err) {
            console.error('Error writing file:', err);
            return;
        }
        console.log('Data successfully written to output.json');
    });
});