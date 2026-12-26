/**
 * Seed Service
 * Automatically seeds / syncs report configurations on server startup.
 * No need to manually run seed-reports-config.js anymore.
 */
const ReportServerConfig = require('../../models/report-server-config');
const reportConfigs = require('../configs/report-configs');
const ReportTemplate = require('../../models/report_template');
const reportTemplateDefaults = require('../configs/report-template-defaults');
const reportTemplateService = require('../../services/reportTemplate.service');

/**
 * Sync all report config definitions into the database.
 * - Creates new configs if they don't exist
 * - Updates existing configs to match the code definition
 */
async function seedReportConfigs() {
  console.log('🌱 Auto-seeding report configurations...');
  const results = { created: 0, updated: 0 };

  for (const configDef of reportConfigs) {
    try {
      const existing = await ReportServerConfig.findOne({ reportType: configDef.reportType });

      if (existing) {
        await ReportServerConfig.updateOne(
          { reportType: configDef.reportType },
          { $set: configDef }
        );
        results.updated++;
      } else {
        await ReportServerConfig.create(configDef);
        results.created++;
      }
    } catch (err) {
      console.error(`❌ Failed to seed '${configDef.reportType}':`, err.message);
    }
  }

  if (results.created > 0 || results.updated > 0) {
    console.log(`✨ Seeded ${results.created} new + ${results.updated} updated report configs`);
  } else {
    console.log('✓ All report configs are up to date');
  }

  return results;
}

/**
 * Create the starter Report Config templates that do not exist yet.
 * Create-only: an existing template (even an archived one) is never touched, so admin edits and
 * deletions survive restarts.
 */
async function seedReportTemplates() {
  let created = 0;

  for (const def of reportTemplateDefaults) {
    try {
      if (await ReportTemplate.exists({ reportType: def.reportType, code: def.code })) continue;

      await ReportTemplate.create({
        ...def,
        kind: def.kind || 'columns',
        columns: def.kind === 'section' || def.kind === 'summary' ? [] : reportTemplateService.normalizeColumns(def.columns),
        summary: def.kind === 'summary' ? reportTemplateService.normalizeSummary(def.summary) : { groupBy: [], measures: [] },
        status: 'active',
        created_by_name: 'system'
      });
      created++;
    } catch (err) {
      console.error(`❌ Failed to seed report template '${def.code}':`, err.message);
    }
  }

  if (created > 0) console.log(`✨ Seeded ${created} starter report templates`);
  return { created };
}

module.exports = { seedReportConfigs, seedReportTemplates };
