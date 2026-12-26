const fs = require('fs');
const path = require('path');

/**
 * Merchant Mapping Generator
 * Reads a JSON file containing merchant data and generates a merchantMapping.json file
 */
class MerchantMappingGenerator {
    constructor() {
        this.inputFilePath = '';
        this.outputFilePath = path.join(__dirname, 'merchantMapping.json');
    }

    /**
     * Set the input file path
     * @param {string} filePath - Path to the JSON file containing merchant data
     */
    setInputFile(filePath) {
        this.inputFilePath = filePath;
    }

    /**
     * Read and parse the input JSON file
     * @returns {Array} - Array of merchant objects
     */
    readInputFile() {
        try {
            if (!fs.existsSync(this.inputFilePath)) {
                throw new Error(`Input file not found: ${this.inputFilePath}`);
            }

            const fileContent = fs.readFileSync(this.inputFilePath, 'utf8');
            const data = JSON.parse(fileContent);
            
            if (!Array.isArray(data)) {
                throw new Error('Input file should contain an array of merchant objects');
            }

            return data;
        } catch (error) {
            console.error('Error reading input file:', error.message);
            throw error;
        }
    }

    /**
     * Generate merchant mapping from the input data
     * @param {Array} merchants - Array of merchant objects
     * @returns {Object} - Merchant mapping object
     */
    generateMerchantMapping(merchants) {
        const merchantMapping = {};

        merchants.forEach((merchant, index) => {
            try {
                // Extract the ObjectId from _id.$oid
                const merchantId = merchant._id && merchant._id.$oid;
                const merchantName = merchant.name;
                const merchantMid = merchant.mid;

                // Validate required fields
                if (!merchantId) {
                    console.warn(`Skipping merchant at index ${index}: Missing _id.$oid`);
                    return;
                }
                
                if (!merchantName) {
                    console.warn(`Skipping merchant ${merchantId}: Missing name`);
                    return;
                }
                
                if (!merchantMid) {
                    console.warn(`Skipping merchant ${merchantId}: Missing mid`);
                    return;
                }

                // Create the mapping entry
                merchantMapping[merchantId] = {
                    id: merchantId,
                    name: merchantName,
                    mid: merchantMid
                };

            } catch (error) {
                console.error(`Error processing merchant at index ${index}:`, error.message);
            }
        });

        return merchantMapping;
    }

    /**
     * Write the merchant mapping to output file
     * @param {Object} merchantMapping - The merchant mapping object
     */
    writeMerchantMapping(merchantMapping) {
        try {
            const outputData = {
                merchantMapping: merchantMapping
            };

            fs.writeFileSync(
                this.outputFilePath, 
                JSON.stringify(outputData, null, 4), 
                'utf8'
            );

            console.log(`✅ Merchant mapping generated successfully!`);
            console.log(`📁 Output file: ${this.outputFilePath}`);
            console.log(`📊 Total merchants processed: ${Object.keys(merchantMapping).length}`);
        } catch (error) {
            console.error('Error writing output file:', error.message);
            throw error;
        }
    }

    /**
     * Generate merchant mapping from input file
     * @param {string} inputFilePath - Path to input JSON file
     */
    async generate(inputFilePath) {
        try {
            console.log('🚀 Starting merchant mapping generation...');
            
            this.setInputFile(inputFilePath);
            
            console.log(`📖 Reading input file: ${inputFilePath}`);
            const merchants = this.readInputFile();
            
            console.log(`✨ Processing ${merchants.length} merchants...`);
            const merchantMapping = this.generateMerchantMapping(merchants);
            
            console.log(`💾 Writing output file...`);
            this.writeMerchantMapping(merchantMapping);
            
            return merchantMapping;
        } catch (error) {
            console.error('❌ Error generating merchant mapping:', error.message);
            throw error;
        }
    }

    /**
     * Display help information
     */
    static showHelp() {
        console.log(`
🔧 Merchant Mapping Generator - Usage Guide

Usage:
    node merchant_mapping.js <input-file-path>

Examples:
    node merchant_mapping.js ./merchants.json
    node merchant_mapping.js /path/to/your/merchants-data.json
    node merchant_mapping.js "28 Nov 2025/vpay_mongo_collection/merchants.json"

Input Format:
    The input file should contain an array of merchant objects with the following structure:
    [
        {
            "_id": { "$oid": "657088d0bc78330b3be01ebf" },
            "name": "Merchant Name",
            "mid": "merchant_id_string",
            // ... other fields
        }
    ]

Output:
    Creates merchantMapping.json with the structure:
    {
        "merchantMapping": {
            "657088d0bc78330b3be01ebf": {
                "id": "657088d0bc78330b3be01ebf",
                "name": "Merchant Name",
                "mid": "merchant_id_string"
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
        MerchantMappingGenerator.showHelp();
        return;
    }
    
    const inputFilePath = args[0];
    const generator = new MerchantMappingGenerator();
    
    try {
        await generator.generate(inputFilePath);
    } catch (error) {
        console.error('💥 Failed to generate merchant mapping');
        process.exit(1);
    }
}

// Export for use as module
module.exports = MerchantMappingGenerator;

// Run if called directly
if (require.main === module) {
    main();
}
