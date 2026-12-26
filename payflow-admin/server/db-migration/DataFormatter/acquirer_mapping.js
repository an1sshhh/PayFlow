const fs = require('fs');
const path = require('path');

/**
 * Acquirer Mapping Generator
 * Reads a JSON file containing acquirer data and generates an acquirerMapping.json file
 */
class AcquirerMappingGenerator {
    constructor() {
        this.inputFilePath = '';
        this.outputFilePath = path.join(__dirname, 'acquirerMapping.json');
    }

    /**
     * Set the input file path
     * @param {string} filePath - Path to the JSON file containing acquirer data
     */
    setInputFile(filePath) {
        this.inputFilePath = filePath;
    }

    /**
     * Read and parse the input JSON file
     * @returns {Array} - Array of acquirer objects
     */
    readInputFile() {
        try {
            if (!fs.existsSync(this.inputFilePath)) {
                throw new Error(`Input file not found: ${this.inputFilePath}`);
            }

            const fileContent = fs.readFileSync(this.inputFilePath, 'utf8');
            const data = JSON.parse(fileContent);
            
            if (!Array.isArray(data)) {
                throw new Error('Input file should contain an array of acquirer objects');
            }

            return data;
        } catch (error) {
            console.error('Error reading input file:', error.message);
            throw error;
        }
    }

    /**
     * Generate acquirer mapping from the input data
     * @param {Array} acquirers - Array of acquirer objects
     * @returns {Object} - Acquirer mapping object
     */
    generateAcquirerMapping(acquirers) {
        const acquirerMapping = {};

        acquirers.forEach((acquirer, index) => {
            try {
                // Extract the ObjectId from _id.$oid
                const acquirerId = acquirer._id && acquirer._id.$oid;
                const acquirerName = acquirer.name;
                const acquirerType = acquirer.type;

                // Validate required fields
                if (!acquirerId) {
                    console.warn(`Skipping acquirer at index ${index}: Missing _id.$oid`);
                    return;
                }
                
                if (!acquirerName) {
                    console.warn(`Skipping acquirer ${acquirerId}: Missing name`);
                    return;
                }
                
                if (!acquirerType) {
                    console.warn(`Skipping acquirer ${acquirerId}: Missing type`);
                    return;
                }

                // Create the mapping entry
                acquirerMapping[acquirerId] = {
                    id: acquirerId,
                    name: acquirerName,
                    type: acquirerType
                };

            } catch (error) {
                console.error(`Error processing acquirer at index ${index}:`, error.message);
            }
        });

        return acquirerMapping;
    }

    /**
     * Write the acquirer mapping to output file
     * @param {Object} acquirerMapping - The acquirer mapping object
     */
    writeAcquirerMapping(acquirerMapping) {
        try {
            const outputData = {
                acquirerMapping: acquirerMapping
            };

            fs.writeFileSync(
                this.outputFilePath, 
                JSON.stringify(outputData, null, 4), 
                'utf8'
            );

            console.log(`✅ Acquirer mapping generated successfully!`);
            console.log(`📁 Output file: ${this.outputFilePath}`);
            console.log(`📊 Total acquirers processed: ${Object.keys(acquirerMapping).length}`);
        } catch (error) {
            console.error('Error writing output file:', error.message);
            throw error;
        }
    }

    /**
     * Generate acquirer mapping from input file
     * @param {string} inputFilePath - Path to input JSON file
     */
    async generate(inputFilePath) {
        try {
            console.log('🚀 Starting acquirer mapping generation...');
            
            this.setInputFile(inputFilePath);
            
            console.log(`📖 Reading input file: ${inputFilePath}`);
            const acquirers = this.readInputFile();
            
            console.log(`✨ Processing ${acquirers.length} acquirers...`);
            const acquirerMapping = this.generateAcquirerMapping(acquirers);
            
            console.log(`💾 Writing output file...`);
            this.writeAcquirerMapping(acquirerMapping);
            
            return acquirerMapping;
        } catch (error) {
            console.error('❌ Error generating acquirer mapping:', error.message);
            throw error;
        }
    }

    /**
     * Display help information
     */
    static showHelp() {
        console.log(`
🔧 Acquirer Mapping Generator - Usage Guide

Usage:
    node acquirer_mapping.js <input-file-path>

Examples:
    node acquirer_mapping.js ./acquirers.json
    node acquirer_mapping.js /path/to/your/acquirers-data.json
    node acquirer_mapping.js "28 Nov 2025/vpay_mongo_collection/acquirers.json"

Input Format:
    The input file should contain an array of acquirer objects with the following structure:
    [
        {
            "_id": { "$oid": "65454d51fce668f31b0e6f8e" },
            "name": "RazorPay (nonseamless)",
            "type": "razorpay.nonseamless",
            // ... other fields
        }
    ]

Output:
    Creates acquirerMapping.json with the structure:
    {
        "acquirerMapping": {
            "65454d51fce668f31b0e6f8e": {
                "id": "65454d51fce668f31b0e6f8e",
                "name": "RazorPay (nonseamless)",
                "type": "razorpay.nonseamless"
            }
        }
    }
        `);
    }
}

// Main execution
async function main() {
    const args = process.argv.slice(2);
    
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
        AcquirerMappingGenerator.showHelp();
        return;
    }
    
    const inputFilePath = args[0];
    const generator = new AcquirerMappingGenerator();
    
    try {
        await generator.generate(inputFilePath);
    } catch (error) {
        console.error('💥 Failed to generate acquirer mapping');
        process.exit(1);
    }
}

// Export for use as module
module.exports = AcquirerMappingGenerator;

// Run if called directly
if (require.main === module) {
    main();
}
