import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';

import { PAYMENT_METHOD_OPTIONS, PAYMENT_STATUSES, SelectOption } from '../../shared/models';
import { ApiRequestOptions, ApiService } from '../../shared/services';
import { formatMoney, humanize } from '../../shared/utils';
import { ExportCell, ExportTable } from './dashboard-export.util';
import { count, pct, ratioOf } from './dashboard-format.util';
import {
  BinRow,
  CardSchemeRow,
  CardTableRow,
  CardView,
  CustomerView,
  DashboardFilterOptions,
  DashboardRequest,
  DashboardSummary,
  DashboardSummaryFilters,
  DashboardSummaryRequest,
  EntityKind,
  EntityRow,
  EntitySubRow,
  EntityTableRow,
  EntityTotals,
  StatusCounts,
  SummaryCardBinStat,
  SummaryCardSchemeStat,
  SummaryCustomerStats,
  SummaryEntityStat,
  SummarySectionId,
  SummaryView,
} from './dashboard.models';

/** Funnel order of the status columns; statuses not listed sort after these. */
const STATUS_ORDER: readonly string[] = PAYMENT_STATUSES;
const FAILED_STATUSES = new Set(['FAILED']);
const PENDING_STATUSES = new Set(['CREATED', 'PENDING']);

export const EMPTY_SUMMARY_FILTERS: DashboardSummaryFilters = {
  acquirerCodes: [],
  statuses: [],
  paymentTypes: [],
  terminals: [],
};

/** Plain-language help of the breakdown sections. */
export const SUMMARY_HELP: Readonly<Record<SummarySectionId, string>> = {
  'sec-merchant':
    'Merchants ranked by number of transactions, per currency. Click a merchant to see its currencies; its filter button narrows the whole dashboard to it.',
  'sec-terminal':
    'Merchants ranked by transactions, each expandable to the terminals (integration keys) it runs — a merchant commonly has more than one. Click a merchant to see its terminals; the filter button narrows the whole dashboard to it.',
  'sec-scheme':
    'Card networks and card types (credit, debit) for card transactions that carried BIN data. Counts only, as networks span currencies.',
  'sec-bin':
    'The first digits of the card (BIN) identify the issuing bank and card product. Useful to spot one issuer declining a lot.',
  'sec-customers':
    'How customers behave, counted by customer email. Only totals are shown — no email or other personal data reaches the browser.',
};

export const SUMMARY_TITLES: Readonly<Record<SummarySectionId, string>> = {
  'sec-merchant': 'Merchant summary',
  'sec-terminal': 'Terminal settlement breakdown',
  'sec-scheme': 'Card networks & types',
  'sec-bin': 'Card BINs',
  'sec-customers': 'Customer behaviour',
};

/** Breakdown sections in page order (appended to "Export all"). */
export const SUMMARY_EXPORT_ORDER: readonly SummarySectionId[] = [
  'sec-merchant',
  'sec-terminal',
  'sec-scheme',
  'sec-bin',
  'sec-customers',
];

/**
 * The dashboard's breakdown sections (Merchant summary, Terminal settlement breakdown, Card
 * networks & types, Card BINs, Customer behaviour) and the multi-value filters that narrow them.
 * Their data comes from a planned endpoint (`base/dashboard/summary`); until the API serves it
 * the sections show the "Not connected yet" banner and the rest of the dashboard is unaffected.
 */
@Injectable({ providedIn: 'root' })
export class DashboardSummaryService {
  private readonly api = inject(ApiService);

  // ── Calls (planned) ─────────────────────────────────────────────────────

  load(request: DashboardRequest, filters: DashboardSummaryFilters): Observable<DashboardSummary> {
    return this.api
      .post<unknown>('base/dashboard/summary', this.requestBody(request, filters), this.options())
      .pipe(map((response) => toSummary(response.data)));
  }

  /** Every terminal of the range, whatever the filters (the Terminal picker). */
  filterOptions(request: DashboardRequest): Observable<DashboardFilterOptions> {
    return this.api
      .post<unknown>(
        'base/dashboard/filter-options',
        { fromDate: request.fromDay, toDate: request.toDay },
        this.options(),
      )
      .pipe(map((response) => toFilterOptions(response.data)));
  }

  requestBody(
    request: DashboardRequest,
    filters: DashboardSummaryFilters,
  ): DashboardSummaryRequest {
    return {
      fromDate: request.fromDay,
      toDate: request.toDay,
      merchantIds: request.merchantId ? [request.merchantId] : [],
      currencies: [request.currency],
      acquirerCodes: [...filters.acquirerCodes],
      statuses: [...filters.statuses],
      paymentTypes: [...filters.paymentTypes],
      terminals: [...filters.terminals],
    };
  }

  private options(): ApiRequestOptions {
    return { skipErrorToast: true, skipMerchantScope: true };
  }

  // ── Filter options ──────────────────────────────────────────────────────

  statusOptions(): SelectOption<string>[] {
    return PAYMENT_STATUSES.map((status) => ({ value: status, label: humanize(status) }));
  }

  paymentTypeOptions(): SelectOption<string>[] {
    return PAYMENT_METHOD_OPTIONS.map((option) => ({ value: option.value, label: option.label }));
  }

  terminalOptions(
    options: DashboardFilterOptions,
    selected: readonly string[],
  ): SelectOption<string>[] {
    const values = [...new Set([...options.terminals, ...selected])];
    return values.map((value) => ({ value, label: value || '(blank)' }));
  }

  /** The filters as typed values (the multi-selects hold string | number). */
  filtersOf(value: {
    acquirerCodes: readonly (string | number)[];
    statuses: readonly (string | number)[];
    paymentTypes: readonly (string | number)[];
    terminals: readonly (string | number)[];
  }): DashboardSummaryFilters {
    const strings = (list: readonly (string | number)[]): string[] => list.map(String);
    return {
      acquirerCodes: strings(value.acquirerCodes),
      statuses: strings(value.statuses),
      paymentTypes: strings(value.paymentTypes),
      terminals: strings(value.terminals),
    };
  }

  activeFilterCount(filters: DashboardSummaryFilters): number {
    return (
      filters.acquirerCodes.length +
      filters.statuses.length +
      filters.paymentTypes.length +
      filters.terminals.length
    );
  }

  // ── View ────────────────────────────────────────────────────────────────

  buildView(summary: DashboardSummary): SummaryView {
    const statuses = this.statusColumns(summary);
    const merchants = this.entityRows('merchant', summary.byMerchant);
    const terminals = this.entityRows('terminal', summary.byTerminal);
    const bins = this.binRows(summary.byCardBin);
    return {
      statuses,
      merchants,
      merchantTotals: this.entityTotals(merchants),
      terminals,
      terminalTotals: this.entityTotals(terminals),
      cards: this.cardView(summary.byCardScheme, summary.counts.noBinData),
      bins,
      distinctBins: new Set(bins.map((row) => row.bin)).size,
      customers: summary.customers ? this.customerView(summary.customers) : null,
      customersWithoutEmail: summary.customers?.withoutEmail ?? 0,
      counts: summary.counts,
    };
  }

  /** Statuses present in the range, funnel order (one column each in every breakdown table). */
  statusColumns(summary: DashboardSummary): string[] {
    const present = new Set(summary.statuses);
    const collect = (rows: readonly { statusCounts: StatusCounts }[]): void =>
      rows.forEach((row) => Object.keys(row.statusCounts).forEach((status) => present.add(status)));
    if (!present.size) {
      collect(summary.byMerchant);
      collect(summary.byTerminal);
      collect(summary.byCardScheme);
      collect(summary.byCardBin);
    }
    const rank = (status: string): number => {
      const index = STATUS_ORDER.indexOf(status);
      return index < 0 ? STATUS_ORDER.length : index;
    };
    return [...present].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  }

  /** Merchants (or the merchants running terminals) ranked by transactions. */
  entityRows(kind: EntityKind, stats: readonly SummaryEntityStat[]): EntityRow[] {
    const total = stats.reduce((sum, stat) => sum + stat.count, 0);
    const groups = new Map<string, SummaryEntityStat[]>();
    for (const stat of stats) {
      const key = stat.merchantId ?? stat.name ?? 'N/A';
      groups.set(key, [...(groups.get(key) ?? []), stat]);
    }
    return [...groups.entries()]
      .map(([key, group]) => {
        const entityCount = group.reduce((sum, stat) => sum + stat.count, 0);
        const captured = group.reduce((sum, stat) => sum + stat.captured, 0);
        const subRows: EntitySubRow[] = group
          .map((stat) => ({
            label:
              kind === 'terminal'
                ? `${stat.terminal || 'Default'} · ${stat.currency || 'N/A'}`
                : stat.currency || 'N/A',
            currency: stat.currency,
            count: stat.count,
            captured: stat.captured,
            failed: stat.failed,
            pending: stat.pending,
            statusCounts: stat.statusCounts,
            successRate: ratioOf(stat.captured, stat.count),
            share: ratioOf(stat.count, entityCount),
            capturedAmount: stat.capturedAmount,
          }))
          .sort((a, b) => b.count - a.count);
        const currencies = new Set(group.map((stat) => stat.currency));
        const only = subRows[0];
        return {
          key,
          merchantId: group[0].merchantId,
          name: group[0].name || 'N/A',
          count: entityCount,
          captured,
          failed: group.reduce((sum, stat) => sum + stat.failed, 0),
          pending: group.reduce((sum, stat) => sum + stat.pending, 0),
          statusCounts: sumStatusCounts(group),
          successRate: ratioOf(captured, entityCount),
          share: ratioOf(entityCount, total),
          amountText:
            currencies.size === 1 && only
              ? this.money(
                  group.reduce((sum, stat) => sum + stat.capturedAmount, 0),
                  only.currency,
                )
              : `${currencies.size} currencies`,
          subRows,
        };
      })
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }

  entityTotals(rows: readonly EntityRow[]): EntityTotals {
    const total = rows.reduce((sum, row) => sum + row.count, 0);
    const captured = rows.reduce((sum, row) => sum + row.captured, 0);
    return { entities: rows.length, total, captured, successRate: ratioOf(captured, total) };
  }

  /** Table lines: each entity, followed by its sub-rows when expanded. */
  entityTableRows(rows: readonly EntityRow[], expanded: ReadonlySet<string>): EntityTableRow[] {
    const out: EntityTableRow[] = [];
    for (const row of rows) {
      const open = expanded.has(row.key);
      out.push({
        key: row.key,
        kind: 'entity',
        entityKey: row.key,
        merchantId: row.merchantId,
        label: row.name,
        count: row.count,
        share: row.share,
        shareText: pct(row.share),
        statusCounts: row.statusCounts,
        successRate: row.successRate,
        amountText: row.amountText,
        subCount: row.subRows.length,
        expanded: open,
      });
      if (!open) {
        continue;
      }
      row.subRows.forEach((sub, index) =>
        out.push({
          key: `${row.key}:${index}`,
          kind: 'sub',
          entityKey: row.key,
          merchantId: row.merchantId,
          label: sub.label,
          count: sub.count,
          share: sub.share,
          shareText: `${pct(sub.share)} of ${row.name}`,
          statusCounts: sub.statusCounts,
          successRate: sub.successRate,
          amountText: this.money(sub.capturedAmount, sub.currency),
          subCount: 0,
          expanded: false,
        }),
      );
    }
    return out;
  }

  /** '2 currencies' / '1 terminal'. */
  subCountLabel(kind: EntityKind, subCount: number): string {
    if (kind === 'terminal') {
      return `${subCount} ${subCount === 1 ? 'terminal' : 'terminals'}`;
    }
    return `${subCount} ${subCount === 1 ? 'currency' : 'currencies'}`;
  }

  /** One row per network with its card-type split, both sorted by volume. */
  cardView(stats: readonly SummaryCardSchemeStat[], noBin: number): CardView | null {
    const total = stats.reduce((sum, stat) => sum + stat.count, 0);
    if (!total) {
      return null;
    }
    const captured = stats.reduce((sum, stat) => sum + stat.captured, 0);
    const schemes = new Map<string, SummaryCardSchemeStat[]>();
    for (const stat of stats) {
      const name = stat.scheme || 'Unknown';
      schemes.set(name, [...(schemes.get(name) ?? []), stat]);
    }
    const schemeRows: CardSchemeRow[] = [...schemes.entries()]
      .map(([name, group]) => {
        const schemeCount = group.reduce((sum, stat) => sum + stat.count, 0);
        const schemeCaptured = group.reduce((sum, stat) => sum + stat.captured, 0);
        return {
          name,
          count: schemeCount,
          captured: schemeCaptured,
          failed: group.reduce((sum, stat) => sum + stat.failed, 0),
          statusCounts: sumStatusCounts(group),
          share: ratioOf(schemeCount, total),
          successRate: ratioOf(schemeCaptured, schemeCount),
          types: group
            .map((stat) => ({
              type: stat.cardType || 'Unspecified',
              count: stat.count,
              captured: stat.captured,
              failed: stat.failed,
              statusCounts: stat.statusCounts,
              share: ratioOf(stat.count, schemeCount),
              successRate: ratioOf(stat.captured, stat.count),
            }))
            .sort((a, b) => b.count - a.count),
        };
      })
      .sort((a, b) => b.count - a.count);
    const types = new Map<string, { count: number; captured: number }>();
    for (const stat of stats) {
      const type = stat.cardType || 'Unspecified';
      const current = types.get(type) ?? { count: 0, captured: 0 };
      types.set(type, {
        count: current.count + stat.count,
        captured: current.captured + stat.captured,
      });
    }
    return {
      total,
      captured,
      failed: stats.reduce((sum, stat) => sum + stat.failed, 0),
      successRate: ratioOf(captured, total),
      noBin,
      statusCounts: sumStatusCounts(stats),
      schemes: schemeRows,
      types: [...types.entries()]
        .map(([type, value]) => ({
          type,
          count: value.count,
          share: ratioOf(value.count, total),
          successRate: ratioOf(value.captured, value.count),
        }))
        .sort((a, b) => b.count - a.count),
    };
  }

  /** Networks, their card types when expanded, and the 'All networks' total last. */
  cardTableRows(view: CardView, expanded: ReadonlySet<string>): CardTableRow[] {
    const rows: CardTableRow[] = [];
    for (const scheme of view.schemes) {
      const open = expanded.has(scheme.name);
      rows.push({
        key: scheme.name,
        kind: 'scheme',
        scheme: scheme.name,
        label: scheme.name,
        count: scheme.count,
        share: scheme.share,
        shareText: pct(scheme.share),
        statusCounts: scheme.statusCounts,
        successRate: scheme.successRate,
        typeCount: scheme.types.length,
        expanded: open,
      });
      if (open) {
        scheme.types.forEach((type) =>
          rows.push({
            key: `${scheme.name}:${type.type}`,
            kind: 'type',
            scheme: scheme.name,
            label: type.type,
            count: type.count,
            share: type.share,
            shareText: `${pct(type.share)} of ${scheme.name}`,
            statusCounts: type.statusCounts,
            successRate: type.successRate,
            typeCount: 0,
            expanded: false,
          }),
        );
      }
    }
    rows.push({
      key: '__all__',
      kind: 'total',
      scheme: '',
      label: 'All networks',
      count: view.total,
      share: 1,
      shareText: '100%',
      statusCounts: view.statusCounts,
      successRate: view.successRate,
      typeCount: 0,
      expanded: false,
    });
    return rows;
  }

  binRows(stats: readonly SummaryCardBinStat[]): BinRow[] {
    return stats
      .map((stat, index) => ({
        key: `${stat.bin}:${stat.currency}:${stat.cardType}:${stat.issuer}:${index}`,
        bin: stat.bin || 'N/A',
        issuer: stat.issuer,
        scheme: stat.scheme,
        cardType: stat.cardType,
        currency: stat.currency || 'N/A',
        count: stat.count,
        captured: stat.captured,
        failed: stat.failed,
        statusCounts: stat.statusCounts,
        successRate: ratioOf(stat.captured, stat.count),
        amountText: this.money(stat.amount, stat.currency),
      }))
      .sort((a, b) => b.count - a.count);
  }

  /** Outcome segments partition the customers: each is counted once, by their best result. */
  customerView(stats: SummaryCustomerStats): CustomerView | null {
    const total = stats.customers;
    if (!total) {
      return null;
    }
    const share = (value: number): number => ratioOf(value, total);
    const paying = stats.payingCustomers;
    const recovered = stats.failedThenPaid;
    const lost = stats.onlyFailed;
    const hitFailure = stats.withFailure;
    return {
      total,
      kpis: [
        {
          label: 'Unique customers',
          value: count(total),
          icon: 'users',
          tone: null,
          sub: `${(stats.transactions / total).toFixed(1)} transactions each on average`,
        },
        {
          label: 'Paid successfully',
          value: pct(share(paying)),
          icon: 'check-circle',
          tone: 'good',
          sub: `${count(paying)} customers had at least one captured payment`,
        },
        {
          label: 'Came back',
          value: pct(share(stats.repeat)),
          icon: 'refresh',
          tone: null,
          sub: `${count(stats.repeat)} customers made more than one transaction`,
        },
        hitFailure
          ? {
              label: 'Recovered after a failure',
              value: pct(ratioOf(recovered, hitFailure)),
              icon: 'shield',
              tone: recovered >= lost ? 'good' : 'bad',
              sub: `${count(recovered)} of ${count(hitFailure)} customers who hit a failure still paid`,
            }
          : {
              label: 'Recovered after a failure',
              value: '—',
              icon: 'shield',
              tone: null,
              sub: 'No customer hit a failure',
            },
      ],
      outcomes: [
        {
          label: 'Paid first time',
          detail: 'Captured, never failed',
          count: Math.max(paying - recovered, 0),
          color: '--chart_color_2',
        },
        {
          label: 'Paid after a failure',
          detail: 'Failed at least once, then captured',
          count: recovered,
          color: '--chart_color_5',
        },
        {
          label: 'Only failed',
          detail: 'Tried but never paid — likely lost',
          count: lost,
          color: '--chart_color_3',
        },
        {
          label: 'No final result',
          detail: 'Only created, pending or cancelled',
          count: Math.max(total - paying - lost, 0),
          color: '--color_neutral',
        },
      ].map((outcome) => ({ ...outcome, share: share(outcome.count) })),
      bands: [
        { label: '1 transaction', count: stats.band1 },
        { label: '2–3 transactions', count: stats.band2to3 },
        { label: '4–9 transactions', count: stats.band4to9 },
        { label: '10+ transactions', count: stats.band10plus },
      ].map((band) => ({ ...band, share: share(band.count) })),
      maxPerCustomer: stats.maxPerCustomer,
    };
  }

  // ── Export ──────────────────────────────────────────────────────────────

  exportTables(view: SummaryView): Record<SummarySectionId, ExportTable> {
    const statusHeader = view.statuses.map((status) => humanize(status));
    const statusCells = (counts: StatusCounts): ExportCell[] =>
      view.statuses.map((status) => count(counts[status] ?? 0));
    const entityTable = (title: string, noun: string, rows: readonly EntityRow[]): ExportTable => ({
      title,
      header: [noun, 'Transactions', 'Share', ...statusHeader, 'Success', 'Captured amount'],
      rows: rows.flatMap((row) => [
        [
          row.name,
          count(row.count),
          pct(row.share),
          ...statusCells(row.statusCounts),
          pct(row.successRate),
          row.amountText,
        ],
        ...row.subRows.map((sub) => [
          `   ${sub.label}`,
          count(sub.count),
          `${pct(sub.share)} of ${row.name}`,
          ...statusCells(sub.statusCounts),
          pct(sub.successRate),
          this.money(sub.capturedAmount, sub.currency),
        ]),
      ]),
    });
    const cards = view.cards;
    const customers = view.customers;
    return {
      'sec-merchant': entityTable(
        SUMMARY_TITLES['sec-merchant'],
        'Merchant / currency',
        view.merchants,
      ),
      'sec-terminal': entityTable(
        SUMMARY_TITLES['sec-terminal'],
        'Merchant / terminal',
        view.terminals,
      ),
      'sec-scheme': {
        title: SUMMARY_TITLES['sec-scheme'],
        note: cards
          ? `${count(cards.total)} card transactions · ${pct(cards.successRate)} success`
          : undefined,
        header: ['Network / card type', 'Transactions', 'Share', ...statusHeader, 'Success'],
        rows: cards
          ? this.cardTableRows(cards, new Set(cards.schemes.map((scheme) => scheme.name))).map(
              (row) => [
                row.kind === 'type' ? `   ${row.label}` : row.label,
                count(row.count),
                row.shareText,
                ...statusCells(row.statusCounts),
                pct(row.successRate),
              ],
            )
          : [],
      },
      'sec-bin': {
        title: SUMMARY_TITLES['sec-bin'],
        header: [
          'BIN',
          'Issuer / product',
          'Network · type',
          'Currency',
          'Transactions',
          ...statusHeader,
          'Success',
          'Amount',
        ],
        rows: view.bins.map((row) => [
          row.bin,
          row.issuer || '—',
          [row.scheme || '—', row.cardType].filter(Boolean).join(' · '),
          row.currency,
          count(row.count),
          ...statusCells(row.statusCounts),
          pct(row.successRate),
          row.amountText,
        ]),
      },
      'sec-customers': {
        title: SUMMARY_TITLES['sec-customers'],
        header: ['Group', 'Metric', 'Value', 'Share', 'Detail'],
        rows: customers
          ? [
              ...customers.kpis.map((kpi) => ['Summary', kpi.label, kpi.value, '', kpi.sub]),
              ...customers.outcomes.map((outcome) => [
                'Where customers ended up',
                outcome.label,
                count(outcome.count),
                pct(outcome.share),
                outcome.detail,
              ]),
              ...customers.bands.map((band) => [
                'Transactions per customer',
                band.label,
                count(band.count),
                pct(band.share),
                '',
              ]),
              ...(customers.maxPerCustomer > 1
                ? [
                    [
                      'Transactions per customer',
                      'Most active customer (transactions)',
                      count(customers.maxPerCustomer),
                      '',
                      '',
                    ],
                  ]
                : []),
              ...(view.customersWithoutEmail
                ? [
                    [
                      'Not counted',
                      'Transactions without customer email',
                      count(view.customersWithoutEmail),
                      '',
                      '',
                    ],
                  ]
                : []),
            ]
          : [],
      },
    };
  }

  /** Status column label ('PARTIALLY_REFUNDED' -> 'Partially refunded' would hide the code). */
  statusLabel(status: string): string {
    return status.length > 12 ? humanize(status) : status;
  }

  isFailedStatus(status: string): boolean {
    return FAILED_STATUSES.has(status);
  }

  isPendingStatus(status: string): boolean {
    return PENDING_STATUSES.has(status);
  }

  private money(minor: number, currency: string): string {
    return currency ? formatMoney(minor, currency) : count(minor);
  }
}

// ── Narrowing helpers for the planned endpoints (free-form JSON) ────────────

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
}

function num(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function statusCounts(value: unknown): StatusCounts {
  const out: StatusCounts = {};
  for (const [status, n] of Object.entries(asRecord(value))) {
    out[status] = num(n);
  }
  return out;
}

function sumStatusCounts(rows: readonly { statusCounts: StatusCounts }[]): StatusCounts {
  const out: StatusCounts = {};
  for (const row of rows) {
    for (const [status, n] of Object.entries(row.statusCounts)) {
      out[status] = (out[status] ?? 0) + n;
    }
  }
  return out;
}

function entityStat(entry: unknown, terminal: boolean): SummaryEntityStat {
  const r = asRecord(entry);
  return {
    merchantId: str(r['merchantId']) || null,
    name: terminal ? str(r['merchantName']) || str(r['name']) : str(r['name']),
    terminal: terminal ? str(r['name']) || str(r['terminal']) || null : null,
    currency: str(r['currency']),
    count: num(r['count']),
    captured: num(r['capturedCount']),
    failed: num(r['failedCount']),
    pending: num(r['pendingCount']) + num(r['inProgressCount']),
    capturedAmount: num(r['capturedAmount']),
    statusCounts: statusCounts(r['statusCounts']),
  };
}

/** The planned summary response (`{ data: { byMerchant, byTerminal, ... } }`). */
export function toSummary(data: unknown): DashboardSummary {
  const root = asRecord(data);
  const counts = asRecord(root['counts']);
  const customers = root['customers'];
  const c = asRecord(customers);
  return {
    byMerchant: list(root['byMerchant']).map((entry) => entityStat(entry, false)),
    byTerminal: list(root['byTerminal']).map((entry) => entityStat(entry, true)),
    byCardScheme: list(root['byCardScheme']).map((entry) => {
      const r = asRecord(entry);
      return {
        scheme: str(r['scheme']),
        cardType: str(r['cardType']),
        count: num(r['count']),
        captured: num(r['capturedCount']),
        failed: num(r['failedCount']),
        statusCounts: statusCounts(r['statusCounts']),
      };
    }),
    byCardBin: list(root['byCardBin']).map((entry) => {
      const r = asRecord(entry);
      return {
        bin: str(r['bin']),
        issuer: str(r['description']) || str(r['issuer']),
        scheme: str(r['scheme']),
        cardType: [str(r['cardType']), str(r['type'])].filter(Boolean).join(' · '),
        currency: str(r['currency']),
        count: num(r['count']),
        captured: num(r['capturedCount']),
        failed: num(r['failedCount']),
        statusCounts: statusCounts(r['statusCounts']),
        amount: num(r['amount']),
      };
    }),
    customers:
      typeof customers === 'object' && customers !== null
        ? {
            customers: num(c['customers']),
            transactions: num(c['transactions']),
            payingCustomers: num(c['payingCustomers']),
            failedThenPaid: num(c['failedThenPaid']),
            onlyFailed: num(c['onlyFailed']),
            withFailure: num(c['withFailure']),
            repeat: num(c['repeat']),
            band1: num(c['band1']),
            band2to3: num(c['band2to3']),
            band4to9: num(c['band4to9']),
            band10plus: num(c['band10plus']),
            maxPerCustomer: num(c['maxPerCustomer']),
            withoutEmail: num(c['withoutEmail']),
          }
        : null,
    statuses: list(root['byStatus'])
      .map((entry) => str(asRecord(entry)['status']))
      .filter(Boolean),
    counts: {
      merchants: num(counts['merchants']),
      terminals: num(counts['terminals']),
      cardBins: num(counts['cardBins']),
      noBinData: num(counts['noBinData']),
    },
  };
}

/** `{ data: { terminals: [{ value }] } }`. */
export function toFilterOptions(data: unknown): DashboardFilterOptions {
  const root = asRecord(data);
  return {
    terminals: list(root['terminals'])
      .map((entry) => (typeof entry === 'string' ? entry : str(asRecord(entry)['value'])))
      .filter((value, index, all) => all.indexOf(value) === index),
  };
}
