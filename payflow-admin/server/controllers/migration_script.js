const mongoose = require("mongoose");
const config = require("../config");
const IntegrationConfig = require("../models/integration_config");
const integrationConfigData = require("./integrationconfig"); // Import the config object

/**
 * Migrates all integration configs from integrationconfig.js into the database.
 * Call this function from a script or route to perform the migration.
 */
async function migrateIntegrationConfigToDB() {
  try {
    await mongoose.connect(config.mongoDB);
    const data = integrationConfigData;
    let count = 0;
    for (const [key, value] of Object.entries(data)) {
      await IntegrationConfig.updateOne(
        { key },
        { ...value, key },
        { upsert: true }
      );
      count++;
    }
    console.log(`Integration configs migrated: ${count}`);
    return { success: true, message: `Integration configs migrated: ${count}` };
  } catch (err) {
    console.error("Migration failed:", err);
    return { success: false, message: "Migration failed.", error: err.message };
  } finally {
    await mongoose.disconnect();
  }
}

// Export for CLI/script usage
module.exports.migrateIntegrationConfigToDB = migrateIntegrationConfigToDB;

// Optional: Express route handler for manual trigger (if needed)
module.exports.runMigration = async (req, res) => {
  try {
    const result = await migrateIntegrationConfigToDB();
    if (result.success) {
      res.json(result);
    } else {
      res.status(500).json(result);
    }
  } catch (err) {
    res.status(500).json({ success: false, message: "Migration failed.", error: err.message });
  }
};