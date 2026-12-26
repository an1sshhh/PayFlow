const mongoose = require('mongoose');
const Schema = mongoose.Schema;

/**
 * Report Config template: a named set of columns for a report (today only the
 * Payment Transaction Report). Kept in its own collection - not inside ReportServerConfig -
 * because seed.service.js overwrites ReportServerConfig documents on every server start.
 *
 * `columns[].key` must exist in services/reportColumnCatalog.js, `section` in services/reportSectionCatalog.js
 * and `summary` keys in services/reportSummaryCatalog.js (all validated by the service).
 */
const columnSchema = new Schema({
  key: { type: String, required: true, trim: true },
  label: { type: String, trim: true, maxlength: 60, default: '' }, // blank = catalog default label
  width: { type: Number, min: 60, max: 600 }                       // px, blank = catalog default width
}, { _id: false });

// One group-by field or total of a summary template (keys in services/reportSummaryCatalog.js).
const summaryItemSchema = new Schema({
  key: { type: String, required: true, trim: true },
  label: { type: String, trim: true, maxlength: 60, default: '' } // blank = catalog default label
}, { _id: false });

// One sort key of a summary: a key from the template's own groupBy or measures.
const summaryOrderSchema = new Schema({
  key: { type: String, required: true, trim: true },
  direction: { type: String, enum: ['asc', 'desc'], default: 'asc' }
}, { _id: false });

const summarySchema = new Schema({
  groupBy: { type: [summaryItemSchema], default: [] },  // in column order: one row per unique combination
  measures: { type: [summaryItemSchema], default: [] }, // totals shown after the group-by columns
  orderBy: { type: [summaryOrderSchema], default: [] }  // sort keys in priority order; empty = group-by A-Z
}, { _id: false });

const reportTemplateSchema = new Schema({
  reportType: { type: String, required: true, default: 'payment-transactions', trim: true },
  code: { type: String, required: true, trim: true, lowercase: true }, // stable slug, set on create
  name: { type: String, required: true, trim: true, maxlength: 60 },
  description: { type: String, default: '', trim: true, maxlength: 300 },
  // 'columns': a named set of columns shown as a table (and as an Excel sheet).
  // 'section': one report section (see services/reportSectionCatalog.js) rendered from the report's filters.
  // 'summary': the matching orders grouped by the chosen fields, with totals per group (see `summary`).
  kind: { type: String, enum: ['columns', 'section', 'summary'], default: 'columns' },
  section: { type: String, default: '', trim: true },
  // The report's default view (shown when no template is selected). Set only by the seed; it cannot be
  // deleted or deactivated, but its columns, labels and name can be edited.
  is_default: { type: Boolean, default: false },
  status: { type: String, enum: ['active', 'inactive', 'archived'], default: 'active' },
  sort_order: { type: Number, default: 0 },
  columns: { type: [columnSchema], default: [] },
  summary: { type: summarySchema, default: () => ({}) },
  created_by: { type: String },
  created_by_name: { type: String },
  updated_by: { type: String },
  updated_by_name: { type: String }
}, {
  timestamps: true,
  collection: 'report_templates'
});

reportTemplateSchema.index({ reportType: 1, code: 1 }, { unique: true });
reportTemplateSchema.index({ reportType: 1, status: 1, sort_order: 1 });

module.exports = mongoose.model('report_template', reportTemplateSchema);
