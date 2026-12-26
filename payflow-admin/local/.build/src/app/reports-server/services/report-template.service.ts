import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { ApiService } from '../../shared/services/api.service';
import type { ReportSectionsData } from '../report-sections/report-sections.util';

/** Report types that support Report Config templates. */
export const PAYMENT_TRANSACTIONS_REPORT = 'payment-transactions';

export type ReportFieldType = 'text' | 'amount' | 'number' | 'datetime' | 'badge';
export type ReportFieldMask = 'email' | 'mobile' | 'name' | null;
export type ReportTemplateStatus = 'active' | 'inactive';
export type ReportTemplateKind = 'columns' | 'section' | 'summary';

/** Report section ids a section template can show (server/services/reportSectionCatalog.js). */
export type ReportSectionId =
  | 'insights' | 'trend' | 'heatmap' | 'currency' | 'terminal' | 'acquirer' | 'payment'
  | 'failure' | 'journey' | 'ticket' | 'scheme' | 'bin' | 'customers';

export interface ReportSectionSpec {
  id: ReportSectionId;
  label: string;
  group: string;
  description: string;
}

/** A field a summary can group by (server/services/reportSummaryCatalog.js). */
export interface SummaryDimensionSpec {
  key: string;
  label: string;
  group: string;
  description: string;
  width: number;
}

/** count: integer; number: decimal; amount: major units (needs a currency group-by); percent; datetime: text. */
export type SummaryMeasureType = 'count' | 'number' | 'amount' | 'percent' | 'datetime';

/** A total a summary can show per group. */
export interface SummaryMeasureSpec {
  key: string;
  label: string;
  /** Heading in the picker (Volume, Captured, Amount, Settlement Amount ...). */
  group: string;
  type: SummaryMeasureType;
  description: string;
  /** Group-by fields of which at least one is needed for this amount to add up (empty = none needed). */
  currencyBy: string[];
}

export interface SummaryCatalog {
  dimensions: SummaryDimensionSpec[];
  measures: SummaryMeasureSpec[];
  defaultMeasures: string[];
}

export interface ReportCatalog {
  fields: ReportFieldSpec[];
  sections: ReportSectionSpec[];
  summary: SummaryCatalog;
}

/** One group-by field or total of a saved summary template. */
export interface ReportSummaryItem<TSpec> {
  key: string;
  /** Heading shown: the custom label, else the catalog's. */
  label: string;
  customLabel: string;
  spec: TSpec;
}

export type SummaryOrderDirection = 'asc' | 'desc';

/** One sort key of a summary: one of its own group-by fields or totals. */
export interface ReportSummaryOrder {
  key: string;
  direction: SummaryOrderDirection;
  /** Heading of the group-by field / total it sorts on (set by the server). */
  label?: string;
}

export interface ReportTemplateSummary {
  groupBy: ReportSummaryItem<SummaryDimensionSpec>[];
  measures: ReportSummaryItem<SummaryMeasureSpec>[];
  orderBy?: ReportSummaryOrder[];
}

export interface ReportSummaryItemInput {
  key: string;
  label?: string;
}

export interface ReportSummaryInput {
  groupBy: ReportSummaryItemInput[];
  measures: ReportSummaryItemInput[];
  orderBy: { key: string; direction: SummaryOrderDirection }[];
}

/** Column descriptor of a summary result (shared by screen and exports). */
export interface SummaryResultColumn {
  key: string;
  label: string;
  type: 'text' | SummaryMeasureType;
  width: number;
}

/** One summary template run over the report's filters (POST /reports/templates/summaries). */
export interface ReportSummaryResult {
  code: string;
  name: string;
  columns: SummaryResultColumn[];
  rows: Record<string, string | number | null>[];
  truncated: boolean;
  rowLimit: number;
}

/** One Orders-collection field a template may show (see server/services/reportColumnCatalog.js). */
export interface ReportFieldSpec {
  key: string;
  label: string;
  group: string;
  sources: string[];
  type: ReportFieldType;
  mask: ReportFieldMask;
  fallback: string;
  dashZero: boolean;
  width: number;
}

export interface ReportTemplateColumn {
  key: string;
  /** Heading shown: the custom label, else the field's default. */
  label: string;
  /** Width in px: the custom width, else the field's default. */
  width: number;
  customLabel: string;
  customWidth: number | null;
  field: ReportFieldSpec;
}

export interface ReportTemplate {
  _id: string;
  reportType: string;
  code: string;
  name: string;
  description: string;
  kind: ReportTemplateKind;
  /** Set for section templates. */
  section: ReportSectionId | '';
  /** The report's Default template: shown when nothing is selected; can't be deleted or deactivated. */
  isDefault: boolean;
  status: ReportTemplateStatus;
  sort_order: number;
  columns: ReportTemplateColumn[];
  /** Set for summary templates. */
  summary: ReportTemplateSummary;
  updatedAt?: string;
  updated_by_name?: string;
}

export interface ReportTemplateColumnInput {
  key: string;
  label?: string;
  width?: number | null;
}

export interface ReportTemplateInput {
  name: string;
  description: string;
  kind: ReportTemplateKind;
  section: ReportSectionId | '';
  status: ReportTemplateStatus;
  sort_order: number;
  columns: ReportTemplateColumnInput[];
  summary?: ReportSummaryInput;
}

@Injectable({ providedIn: 'root' })
export class ReportTemplateService {
  private readonly api = inject(ApiService);
  private readonly base = '/reports/templates';

  list(reportType: string = PAYMENT_TRANSACTIONS_REPORT, status?: ReportTemplateStatus): Observable<ReportTemplate[]> {
    const query = `reportType=${encodeURIComponent(reportType)}${status ? `&status=${status}` : ''}`;
    return this.api.get<ReportTemplate[]>(`${this.base}?${query}`).pipe(map(res => res.data ?? []));
  }

  /** Column specs for any signed-in user (the report's default view); the full catalog needs Report Config access. */
  fields(): Observable<ReportFieldSpec[]> {
    return this.api.get<ReportFieldSpec[]>(`${this.base}/fields`).pipe(map(res => res.data ?? []));
  }

  catalog(): Observable<ReportCatalog> {
    return this.api.get<ReportCatalog>(`${this.base}/catalog`).pipe(map(res => res.data ?? { fields: [], sections: [], summary: { dimensions: [], measures: [], defaultMeasures: [] } }));
  }

  /** Dashboard-section data over the orders matching `filters` (the Transactions page filter shape). */
  sections(filters: Record<string, unknown>, sections: ReportSectionId[]): Observable<ReportSectionsData> {
    return this.api.post<ReportSectionsData>(`${this.base}/sections`, { filters, sections }, undefined, 120000).pipe(map(res => res.data));
  }

  /** Group-by summaries (rows + totals) over the orders matching `filters`, for the given summary template codes. */
  summaries(filters: Record<string, unknown>, templates: string[]): Observable<ReportSummaryResult[]> {
    return this.api.post<ReportSummaryResult[]>(`${this.base}/summaries`, { filters, templates }, undefined, 120000).pipe(map(res => res.data ?? []));
  }

  create(reportType: string, input: ReportTemplateInput): Observable<ReportTemplate> {
    return this.api.post<ReportTemplate>(`${this.base}/create`, { reportType, ...input }).pipe(map(res => res.data));
  }

  update(id: string, input: ReportTemplateInput): Observable<ReportTemplate> {
    return this.api.put<ReportTemplate>(`${this.base}/update/${id}`, input).pipe(map(res => res.data));
  }

  remove(id: string): Observable<void> {
    return this.api.delete<unknown>(`${this.base}/delete/${id}`).pipe(map(() => undefined));
  }
}
