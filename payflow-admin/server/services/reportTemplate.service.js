const mongoose = require('mongoose');
const ReportTemplate = require('../models/report_template');
const ApiError = require('../core/ApiError');
const catalog = require('./reportColumnCatalog');
const sectionCatalog = require('./reportSectionCatalog');
const summaryCatalog = require('./reportSummaryCatalog');

// Reports that support Report Config templates. Add a report here (with its own catalog) to extend.
const SUPPORTED_REPORT_TYPES = Object.freeze(['payment-transactions']);
const DEFAULT_REPORT_TYPE = 'payment-transactions';

const MAX_COLUMNS = 60;
const MAX_GROUP_BY = 6;
const MAX_ORDER_BY = 3;
const ORDER_DIRECTIONS = Object.freeze(['asc', 'desc']);
const MAX_LABEL_LENGTH = 60;
const KINDS = Object.freeze(['columns', 'section', 'summary']);
const MIN_WIDTH = 60;
const MAX_WIDTH = 600;
const STATUSES_SETTABLE = ['active', 'inactive'];

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

class ReportTemplateService {
  /**
   * What the Report Config screen can offer: columns for column templates, sections for section
   * templates, group-by fields and totals for summary templates.
   */
  getCatalog() {
    return { fields: catalog.listCatalog(), sections: sectionCatalog.SECTIONS, summary: summaryCatalog.listCatalog() };
  }

  /**
   * @param {string} reportType
   * @returns {string} a supported report type
   */
  assertReportType(reportType) {
    const type = reportType || DEFAULT_REPORT_TYPE;
    if (!SUPPORTED_REPORT_TYPES.includes(type)) {
      throw ApiError.badRequest(`Templates are not supported for report type '${type}'`);
    }
    return type;
  }

  /**
   * Templates for a report, ordered for display. Archived templates are never returned.
   * @param {string} reportType
   * @param {{ status?: 'active'|'inactive' }} [options]
   */
  async list(reportType, options = {}) {
    const type = this.assertReportType(reportType);
    const query = { reportType: type, status: { $ne: 'archived' } };
    if (STATUSES_SETTABLE.includes(options.status)) query.status = options.status;

    // Section templates (dashboard blocks) first, then summaries, then column templates (kind sorted
    // descending); each in its display order. Default first among the column sets.
    const rows = await ReportTemplate.find(query).sort({ kind: -1, is_default: -1, sort_order: 1, name: 1 }).lean();
    return rows.map((row) => this.hydrate(row));
  }

  /**
   * The report's default template (active), or null when it is missing.
   */
  async findDefault(reportType) {
    const type = this.assertReportType(reportType);
    const row = await ReportTemplate.findOne({ reportType: type, is_default: true, status: 'active' }).lean();
    return row ? this.hydrate(row) : null;
  }

  async findById(id) {
    if (!mongoose.Types.ObjectId.isValid(id)) return null;
    const row = await ReportTemplate.findOne({ _id: id, status: { $ne: 'archived' } }).lean();
    return row ? this.hydrate(row) : null;
  }

  /**
   * Active templates for the given codes, in the order the codes were given.
   * Unknown / inactive codes are skipped.
   * @param {string} reportType
   * @param {string[]} codes
   */
  async findActiveByCodes(reportType, codes) {
    const type = this.assertReportType(reportType);
    const wanted = [...new Set((Array.isArray(codes) ? codes : []).map((c) => String(c).trim().toLowerCase()).filter(Boolean))];
    if (!wanted.length) return [];

    const rows = await ReportTemplate.find({ reportType: type, status: 'active', code: { $in: wanted } }).lean();
    const byCode = new Map(rows.map((row) => [row.code, row]));
    return wanted.filter((code) => byCode.has(code)).map((code) => this.hydrate(byCode.get(code)));
  }

  async create(data, user = {}) {
    const type = this.assertReportType(data.reportType);
    const name = this.cleanName(data.name);
    await this.assertNameFree(type, name);

    const kind = this.cleanKind(data.kind);
    const created = await ReportTemplate.create({
      reportType: type,
      code: await this.uniqueCode(type, name),
      name,
      description: this.cleanText(data.description, 300),
      kind,
      section: kind === 'section' ? this.cleanSection(data.section) : '',
      status: this.cleanStatus(data.status),
      sort_order: this.cleanSortOrder(data.sort_order),
      columns: kind === 'columns' ? this.normalizeColumns(data.columns) : [],
      summary: kind === 'summary' ? this.normalizeSummary(data.summary) : { groupBy: [], measures: [], orderBy: [] },
      created_by: user.id,
      created_by_name: user.first_name
    });
    return this.hydrate(created.toObject());
  }

  async update(id, data, user = {}) {
    if (!mongoose.Types.ObjectId.isValid(id)) return null;
    const existing = await ReportTemplate.findOne({ _id: id, status: { $ne: 'archived' } }).lean();
    if (!existing) return null;

    if (existing.is_default && data.status !== undefined && data.status !== 'active') {
      throw ApiError.badRequest("The default template can't be deactivated");
    }

    const patch = { updated_by: user.id, updated_by_name: user.first_name };
    if (data.name !== undefined) {
      patch.name = this.cleanName(data.name);
      await this.assertNameFree(existing.reportType, patch.name, existing._id);
    }
    if (data.description !== undefined) patch.description = this.cleanText(data.description, 300);
    if (data.status !== undefined) patch.status = this.cleanStatus(data.status);
    if (data.sort_order !== undefined) patch.sort_order = this.cleanSortOrder(data.sort_order);
    // A template keeps its kind; only the part that kind owns changes (section, summary or columns).
    const kind = existing.kind || 'columns';
    if (kind === 'section') {
      if (data.section !== undefined) patch.section = this.cleanSection(data.section);
    } else if (kind === 'summary') {
      if (data.summary !== undefined) patch.summary = this.normalizeSummary(data.summary);
    } else if (data.columns !== undefined) {
      patch.columns = this.normalizeColumns(data.columns);
    }

    const updated = await ReportTemplate.findByIdAndUpdate(id, { $set: patch }, { new: true }).lean();
    return this.hydrate(updated);
  }

  /**
   * Soft delete: the template disappears from the screen and from the report filter.
   */
  async archive(id, user = {}) {
    if (!mongoose.Types.ObjectId.isValid(id)) return null;
    if (await ReportTemplate.exists({ _id: id, is_default: true, status: { $ne: 'archived' } })) {
      throw ApiError.badRequest("The default template can't be deleted");
    }
    const archived = await ReportTemplate.findOneAndUpdate(
      { _id: id, status: { $ne: 'archived' } },
      { $set: { status: 'archived', updated_by: user.id, updated_by_name: user.first_name } },
      { new: true }
    ).lean();
    return archived ? this.hydrate(archived) : null;
  }

  /**
   * Template as the client uses it: every column carries its catalog field so the grid can
   * resolve cells without a second request. Columns whose field has since left the catalog are dropped.
   */
  hydrate(row) {
    const columns = (row.columns || [])
      .map((col) => {
        const field = catalog.getField(col.key);
        if (!field) return null;
        return {
          key: col.key,
          label: col.label?.trim() || field.label,
          width: col.width || field.width,
          customLabel: col.label?.trim() || '',
          customWidth: col.width || null,
          field: catalog.describeField(field)
        };
      })
      .filter(Boolean);

    return {
      _id: row._id,
      reportType: row.reportType,
      code: row.code,
      name: row.name,
      description: row.description || '',
      kind: row.kind || 'columns',
      section: row.section || '',
      isDefault: row.is_default === true,
      status: row.status,
      sort_order: row.sort_order || 0,
      columns,
      summary: this.hydrateSummary(row.summary),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      updated_by_name: row.updated_by_name || row.created_by_name || ''
    };
  }

  /**
   * Validates and cleans the columns sent by the Report Config screen.
   * @param {Array<{key: string, label?: string, width?: number}>} columns
   */
  normalizeColumns(columns) {
    if (!Array.isArray(columns) || columns.length === 0) {
      throw ApiError.badRequest('Select at least one column');
    }
    if (columns.length > MAX_COLUMNS) {
      throw ApiError.badRequest(`A template can have at most ${MAX_COLUMNS} columns`);
    }

    const seen = new Set();
    return columns.map((col) => {
      const key = typeof col?.key === 'string' ? col.key.trim() : '';
      if (!catalog.hasField(key)) throw ApiError.badRequest(`Unknown column '${key}'`);
      if (seen.has(key)) throw ApiError.badRequest(`Column '${key}' is added more than once`);
      seen.add(key);

      const label = this.cleanText(col.label, MAX_LABEL_LENGTH);
      const widthValue = Number(col.width);
      const width = Number.isFinite(widthValue) && widthValue > 0
        ? Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(widthValue)))
        : undefined;

      return { key, label, width };
    });
  }

  /**
   * A summary as the client uses it: each item carries its catalog spec and resolved label.
   * Items whose key has since left the catalog are dropped.
   */
  hydrateSummary(summary) {
    const resolve = (items, getSpec, describe) => (Array.isArray(items) ? items : [])
      .map((item) => {
        const spec = getSpec(item?.key);
        if (!spec) return null;
        const customLabel = item.label?.trim() || '';
        return { key: spec.key, label: customLabel || spec.label, customLabel, spec: describe(spec) };
      })
      .filter(Boolean);

    const groupBy = resolve(summary?.groupBy, summaryCatalog.getDimension, summaryCatalog.describeDimension);
    const measures = resolve(summary?.measures, summaryCatalog.getMeasure, summaryCatalog.describeMeasure);
    const labels = new Map([...groupBy, ...measures].map((x) => [x.key, x.label]));
    const orderBy = (Array.isArray(summary?.orderBy) ? summary.orderBy : [])
      .filter((o) => labels.has(o?.key))
      .map((o) => ({ key: o.key, direction: o.direction === 'desc' ? 'desc' : 'asc', label: labels.get(o.key) }));
    return { groupBy, measures, orderBy };
  }

  /**
   * Validates and cleans a summary sent by the Report Config screen.
   * @param {{ groupBy: Array<{key: string, label?: string}>, measures: Array<{key: string, label?: string}>,
   *           orderBy?: Array<{key: string, direction?: 'asc'|'desc'}> }} summary
   */
  normalizeSummary(summary) {
    const groupBy = this.normalizeSummaryItems(summary?.groupBy, summaryCatalog.hasDimension, 'group-by field');
    if (groupBy.length === 0) throw ApiError.badRequest('Choose at least one field to group by');
    if (groupBy.length > MAX_GROUP_BY) throw ApiError.badRequest(`A summary can group by at most ${MAX_GROUP_BY} fields`);

    const measures = this.normalizeSummaryItems(summary?.measures, summaryCatalog.hasMeasure, 'total');
    if (measures.length === 0) throw ApiError.badRequest('Choose at least one total to show');

    // Amounts are per currency: adding AED to INR gives a meaningless number. Each amount total names
    // the group-by field(s) that make it add up (Currency, or Settlement Currency for settlements).
    const groupKeys = new Set(groupBy.map((g) => g.key));
    for (const item of measures) {
      const total = summaryCatalog.getMeasure(item.key);
      if (total.currencyBy.length > 0 && !total.currencyBy.some((key) => groupKeys.has(key))) {
        const needed = total.currencyBy.map((key) => summaryCatalog.getDimension(key)?.label || key).join(' or ');
        throw ApiError.badRequest(`Add ${needed} to the group-by fields: "${total.label}" can't be added up across currencies`);
      }
    }
    return { groupBy, measures, orderBy: this.normalizeSummaryOrder(summary?.orderBy, groupBy, measures) };
  }

  /** Sort keys: each one of the summary's own group-by fields or totals, once, asc or desc. */
  normalizeSummaryOrder(items, groupBy, measures) {
    if (items === undefined || items === null) return [];
    if (!Array.isArray(items)) throw ApiError.badRequest('Invalid order-by list');
    if (items.length > MAX_ORDER_BY) throw ApiError.badRequest(`A summary can be ordered by at most ${MAX_ORDER_BY} fields`);
    const allowed = new Set([...groupBy, ...measures].map((x) => x.key));
    const seen = new Set();
    return items.map((item) => {
      const key = typeof item?.key === 'string' ? item.key.trim() : '';
      if (!allowed.has(key)) throw ApiError.badRequest(`Order by '${key}' must be one of the group-by fields or totals`);
      if (seen.has(key)) throw ApiError.badRequest(`'${key}' is in the order-by list more than once`);
      seen.add(key);
      const direction = item?.direction === undefined ? 'asc' : item.direction;
      if (!ORDER_DIRECTIONS.includes(direction)) throw ApiError.badRequest("Order direction must be 'asc' or 'desc'");
      return { key, direction };
    });
  }

  normalizeSummaryItems(items, isKnown, what) {
    if (items !== undefined && !Array.isArray(items)) throw ApiError.badRequest(`Invalid ${what} list`);
    const seen = new Set();
    return (items || []).map((item) => {
      const key = typeof item?.key === 'string' ? item.key.trim() : '';
      if (!isKnown(key)) throw ApiError.badRequest(`Unknown ${what} '${key}'`);
      if (seen.has(key)) throw ApiError.badRequest(`The ${what} '${key}' is added more than once`);
      seen.add(key);
      return { key, label: this.cleanText(item.label, MAX_LABEL_LENGTH) };
    });
  }

  cleanKind(value) {
    if (value === undefined || value === null || value === '') return 'columns';
    if (!KINDS.includes(value)) throw ApiError.badRequest("Kind must be 'columns', 'section' or 'summary'");
    return value;
  }

  cleanSection(value) {
    const id = typeof value === 'string' ? value.trim() : '';
    if (!sectionCatalog.hasSection(id)) throw ApiError.badRequest('Choose a report section for this template');
    return id;
  }

  cleanName(value) {
    const name = this.cleanText(value, 60);
    if (!name) throw ApiError.badRequest('Template name is required');
    return name;
  }

  cleanText(value, maxLength) {
    if (value === undefined || value === null) return '';
    return String(value).replace(/\s+/g, ' ').trim().slice(0, maxLength);
  }

  cleanStatus(value) {
    if (value === undefined || value === null || value === '') return 'active';
    if (!STATUSES_SETTABLE.includes(value)) throw ApiError.badRequest("Status must be 'active' or 'inactive'");
    return value;
  }

  cleanSortOrder(value) {
    const n = Number(value);
    return Number.isFinite(n) ? Math.trunc(n) : 0;
  }

  async assertNameFree(reportType, name, ignoreId) {
    const query = {
      reportType,
      status: { $ne: 'archived' },
      name: new RegExp(`^${escapeRegex(name)}$`, 'i')
    };
    if (ignoreId) query._id = { $ne: ignoreId };
    if (await ReportTemplate.exists(query)) {
      throw ApiError.conflict(`A template named '${name}' already exists`);
    }
  }

  /**
   * URL-safe, stable id derived from the name ("Finance View" -> "finance-view"), unique per report
   * even against archived templates.
   */
  async uniqueCode(reportType, name) {
    const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'template';
    let code = base;
    for (let n = 2; await ReportTemplate.exists({ reportType, code }); n += 1) {
      code = `${base}-${n}`;
    }
    return code;
  }
}

module.exports = new ReportTemplateService();
