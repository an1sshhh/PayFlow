const fs = require('fs');
const path = require('path');
const QueryEngine = require('./query/query-engine');

// Configuration - Update these paths as needed
const INPUT_FILE = '28 Nov 2025/vpay_mongo_collection/orders.json'; // Change this to your JSON file path
const OUTPUT_DIR = 'query_result';

// ==========================================
// YOUR QUERY GOES HERE - MODIFY AS NEEDED
// ==========================================
const YOUR_QUERY = {
    "query": {
		"createdAt.$date": {
			"$between": {
				"start": "2025-10-01",
				"end": "2025-10-31"
			}
		}
    }
};
// ==========================================

function createOutputDirectory() {
    if (!fs.existsSync(OUTPUT_DIR)) {
        fs.mkdirSync(OUTPUT_DIR, { recursive: true });
        console.log(`Created directory: ${OUTPUT_DIR}`);
    }
}

function generateFileName(query) {
    const timestamp = new Date().toISOString().replace(/[-:T.]/g, '').slice(0, 14);
    
    // Extract field and operator info from query for filename
    let filename = 'query_result';
    
    try {
        const queryKeys = Object.keys(query.query);
        if (queryKeys.length > 0) {
            const firstField = queryKeys[0];
            const fieldName = firstField.replace(/\.\$\w+/g, '').replace(/[.$]/g, '_');
            
            const fieldQuery = query.query[firstField];
            if (typeof fieldQuery === 'object' && fieldQuery !== null) {
                const operators = Object.keys(fieldQuery);
                if (operators.length > 0) {
                    const operator = operators[0].replace('$', '');
                    filename = `field_${fieldName}_operator_${operator}_${timestamp}`;
                }
            }
        }
    } catch (error) {
        console.log('Using default filename due to query parsing error:', error.message);
        filename = `query_result_${timestamp}`;
    }
    
    return `${filename}.json`;
}

function executeQuery() {
    try {
        console.log('Reading input file:', INPUT_FILE);
        
        // Read the JSON file
        const data = fs.readFileSync(INPUT_FILE, 'utf8');
        let jsonData;
        
        try {
            jsonData = JSON.parse(data);
        } catch (parseError) {
            console.error('Error parsing JSON file:', parseError.message);
            return;
        }
        
        // Ensure data is an array
        if (!Array.isArray(jsonData)) {
            console.error('Input data is not an array. Expected array of JSON objects.');
            return;
        }
        
        console.log(`Loaded ${jsonData.length} records from input file`);
        console.log('Applying query:', JSON.stringify(YOUR_QUERY, null, 2));
        
        // Create query engine and execute query
        const queryEngine = new QueryEngine();
        const results = queryEngine.applyFilters(jsonData, YOUR_QUERY.query);
        
        console.log(`Query returned ${results.length} matching records`);
        
        // Create output directory if it doesn't exist
        createOutputDirectory();
        
        // Generate filename and save results
        const filename = generateFileName(YOUR_QUERY);
        const outputPath = path.join(OUTPUT_DIR, filename);
        
        // Save only the filtered results as JSON array
        fs.writeFileSync(outputPath, JSON.stringify(results, null, 2), 'utf8');
        
        console.log(`Results saved to: ${outputPath}`);
        console.log('Query execution completed successfully!');
        
    } catch (error) {
        console.error('Error executing query:', error.message);
        console.error('Stack trace:', error.stack);
    }
}

// Execute the query
executeQuery();