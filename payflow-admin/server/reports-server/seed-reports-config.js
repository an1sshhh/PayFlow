/**
 * Seed Reports Configuration
 * Can still be run manually:  node server/reports-server/seed-reports-config.js
 * But it also runs automatically on server startup via seed.service.js
 */
const mongoose = require('mongoose');
require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const config = require('../config');
const ReportServerConfig = require('../models/report-server-config');
const reportConfigs = require('./configs/report-configs');

// Connect to MongoDB
mongoose.connect(config.mongoDB, {
  useNewUrlParser: true,
  useUnifiedTopology: true
});

async function seed() {
  try {
    console.log('🌱 Seeding report configurations...');

    for (const configDef of reportConfigs) {
      const existing = await ReportServerConfig.findOne({ reportType: configDef.reportType });

      if (existing) {
        console.log(`✓ Report config for '${configDef.reportType}' already exists. Updating...`);
        await ReportServerConfig.updateOne(
          { reportType: configDef.reportType },
          configDef
        );
      } else {
        console.log(`✓ Creating report config for '${configDef.reportType}'...`);
        await ReportServerConfig.create(configDef);
      }
    }

    console.log('\n✨ Seeding completed successfully!\n');
    console.log('Report configurations:');
    reportConfigs.forEach(c => {
      console.log(`  - ${c.reportName} (${c.reportType})`);
    });

    process.exit(0);
  } catch (error) {
    console.error('❌ Seeding failed:', error);
    process.exit(1);
  }
}

seed();
