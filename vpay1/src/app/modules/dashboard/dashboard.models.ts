import type { IconName } from '../../shared/components';
import {
  CircuitState,
  Currency,
  DashboardFailureStat,
  DashboardGatewayStat,
  DashboardMethodStat,
  DashboardOverview,
  DashboardTimeseriesPoint,
  HealthStatus,
  PaymentMethod,
} from '../../shared/models';

/** What one dashboard load covers. Built from the filters when the user applies them. */
export interface DashboardRequest {
  /** API window: ISO start of the first IST day (inclusive). */
  from: string;
  /** API window: ISO start of the IST day after the last one, capped at now (exclusive). */
  to: string;
  /** Picker values ('YYYY-MM-DD', IST calendar days) the window was built from. */
  fromDay: string;
  toDay: string;
  currency: Currency;
  /** Staff merchant filter; null = every merchant (or the merchant user's own merchant). */
  merchantId: string | null;
  merchantName: string | null;
  /** The period of the same length just before this one (the comparison of the deltas). */
  previous: DashboardPeriod;
}

export interface DashboardPeriod {
  from: string;
  to: string;
  /** True when the range includes today: both periods are cut at the current time of day. */
  partial: boolean;
}

/** One endpoint's data, or why it could not be loaded. */
export interface Section<T> {
  data: T | null;
  error: string | null;
}

export interface DashboardData {
  overview: Section<DashboardOverview>;
  previous: Section<DashboardOverview>;
  timeseries: Section<DashboardTimeseriesPoint[]>;
  gateways: Section<DashboardGatewayStat[]>;
  methods: Section<DashboardMethodStat[]>;
  failures: Section<DashboardFailureStat[]>;
  /** The overview once per currency (INR, USD, AED) for the Currency summary. */
  perCurrency: Section<DashboardOverview[]>;
}

/** Change vs the previous period of equal length. */
export interface KpiDelta {
  text: string;
  dir: 'up' | 'down' | 'flat';
  tone: 'good' | 'bad' | 'neutral';
  title: string;
}

export interface GlanceTile {
  label: string;
  /** Compact value (12.9K) shown in the tile. */
  value: string;
  /** Full value, shown in the tooltip. */
  full: string;
  tone: 'good' | 'warning' | null;
  help: string | null;
  delta: KpiDelta | null;
}

export interface CoverageItem {
  label: string;
  value: string;
}

export type DashboardSectionId =
  | 'sec-glance'
  | 'sec-insights'
  | 'sec-trend'
  | 'sec-currency'
  | 'sec-acquirer'
  | 'sec-payment'
  | 'sec-failure';

export type DashboardGroupId =
  | 'grp-overview'
  | 'grp-currencies'
  | 'grp-acquirers'
  | 'grp-methods'
  | 'grp-failures'
  | 'grp-cards'
  | 'grp-customers';

export interface Insight {
  tone: 'good' | 'bad' | 'warn' | 'info';
  icon: IconName;
  title: string;
  detail: string;
  section: DashboardSectionId;
  /** Pre-fills the target section's search (Failure Funnel). */
  search?: string;
  /** Trend bucket to spotlight (Busiest hour / day). */
  focus?: string;
}

export type TrendGranularity = 'hour' | 'day';

/** One column of the Transaction trend (counts only). */
export interface TrendPoint {
  /** Stable key: the bucket start (hour) or the IST day 'YYYY-MM-DD' (day). */
  key: string;
  /** Axis label: '14:30' or '16 Dec'. */
  label: string;
  /** Tooltip / table label: '14:30–15:30' or '16 Dec 2026'. */
  fullLabel: string;
  count: number;
  captured: number;
  failed: number;
  /** count - captured - failed (pending, authorized, cancelled). */
  other: number;
}

export interface TrendView {
  granularity: TrendGranularity;
  points: TrendPoint[];
}

export interface CurrencyRow {
  currency: Currency;
  total: number;
  captured: number;
  authorized: number;
  pending: number;
  failed: number;
  cancelled: number;
  /** 0-1 */
  successRate: number;
  capturedAmount: number;
  refundedAmount: number;
  averageTicket: number;
  netAmount: number;
  fees: number;
}

export interface AcquirerRow {
  code: string;
  name: string;
  currency: Currency;
  payments: number;
  /** 0-1 share of all transactions in the table. */
  share: number;
  captured: number;
  failed: number;
  /** 0-1 */
  successRate: number;
  capturedAmount: number;
  healthStatus: HealthStatus;
  circuitState: CircuitState;
  avgLatencyMs: number;
}

/** One acquirer's figures in one currency (expanded sub-row). */
export interface AcquirerCurrencyRow {
  currency: Currency;
  payments: number;
  /** 0-1 share of this acquirer's transactions across currencies. */
  share: number;
  captured: number;
  failed: number;
  successRate: number;
  capturedAmount: number;
}

export interface AcquirerTotals {
  entities: number;
  total: number;
  captured: number;
  /** 0-1, transactions-weighted. */
  successRate: number;
}

/** A row of the Acquirer summary table: an acquirer, one of its currencies, or a status line. */
export interface AcquirerTableRow {
  key: string;
  kind: 'acquirer' | 'currency' | 'loading' | 'error';
  code: string;
  name: string;
  label: string;
  currency: Currency;
  payments: number | null;
  share: number | null;
  shareText: string;
  captured: number | null;
  failed: number | null;
  successRate: number | null;
  capturedAmount: number | null;
  healthStatus: HealthStatus | null;
  circuitState: CircuitState | null;
  avgLatencyMs: number | null;
  expanded: boolean;
}

export interface PaymentTypeRow {
  key: string;
  method: PaymentMethod | null;
  label: string;
  /** CSS custom property of the method colour, e.g. '--chart_color_1'. */
  color: string;
  currency: Currency;
  payments: number;
  share: number;
  captured: number;
  /** 0-1, or null when unknown (the footer without an overview). */
  successRate: number | null;
  capturedAmount: number | null;
  total: boolean;
}

export interface CapturedMixItem {
  method: PaymentMethod;
  label: string;
  color: string;
  captured: number;
  share: number;
}

export interface PaymentView {
  total: number;
  captured: number;
  successRate: number | null;
  capturedMix: CapturedMixItem[];
  types: PaymentTypeRow[];
  footer: PaymentTypeRow;
}

export interface FailureRow {
  key: string;
  code: string;
  reason: string;
  count: number;
  /** 0-1 share of failures. */
  share: number;
  noReason: boolean;
}

/** Everything the page renders, built once per response. */
export interface DashboardView {
  /** Every endpoint failed. */
  allFailed: boolean;
  /** The overview loaded and counted no transaction. */
  empty: boolean;
  glance: GlanceTile[];
  coverage: CoverageItem[];
  insights: Insight[];
  trend: TrendView | null;
  currencyRows: CurrencyRow[];
  acquirers: AcquirerRow[];
  acquirerTotals: AcquirerTotals;
  payment: PaymentView | null;
  failures: FailureRow[];
  errors: {
    glance: string | null;
    trend: string | null;
    currency: string | null;
    acquirer: string | null;
    payment: string | null;
    failure: string | null;
  };
}

// ── Breakdown sections (planned `base/dashboard/summary`) ───────────────────
//
// Merchant summary, Terminal settlement breakdown, Card networks & types, Card BINs and
// Customer behaviour come from one planned endpoint. The other sections keep using the
// `/core/dashboard/*` endpoints of CONTRACT 13.14.

/** Sections fed by the planned summary endpoint. */
export type SummarySectionId =
  | 'sec-merchant'
  | 'sec-terminal'
  | 'sec-scheme'
  | 'sec-bin'
  | 'sec-customers';

/** Any section of the page (nav, deep links). */
export type AnySectionId = DashboardSectionId | SummarySectionId;

/** The multi-value filters that narrow the breakdown sections. */
export interface DashboardSummaryFilters {
  acquirerCodes: string[];
  statuses: string[];
  paymentTypes: string[];
  terminals: string[];
}

/** Body of the planned `POST base/dashboard/summary` (and `filter-options`). */
export interface DashboardSummaryRequest {
  fromDate: string;
  toDate: string;
  merchantIds: string[];
  acquirerCodes: string[];
  currencies: string[];
  statuses: string[];
  paymentTypes: string[];
  terminals: string[];
}

/** Per-status counts of a breakdown row ({ CAPTURED: 12, FAILED: 3 }). */
export type StatusCounts = Record<string, number>;

/** One merchant (or terminal) in one currency, as the summary returns it. */
export interface SummaryEntityStat {
  /** Merchant id (terminals: the merchant that runs it). */
  merchantId: string | null;
  /** Merchant name (terminals: the merchant's name). */
  name: string;
  /** Terminals only: the terminal (integration key) name. */
  terminal: string | null;
  currency: string;
  count: number;
  captured: number;
  failed: number;
  pending: number;
  /** Minor units. */
  capturedAmount: number;
  statusCounts: StatusCounts;
}

export interface SummaryCardSchemeStat {
  scheme: string;
  cardType: string;
  count: number;
  captured: number;
  failed: number;
  statusCounts: StatusCounts;
}

export interface SummaryCardBinStat {
  bin: string;
  issuer: string;
  scheme: string;
  cardType: string;
  currency: string;
  count: number;
  captured: number;
  failed: number;
  statusCounts: StatusCounts;
  /** Minor units. */
  amount: number;
}

export interface SummaryCustomerStats {
  customers: number;
  transactions: number;
  payingCustomers: number;
  failedThenPaid: number;
  onlyFailed: number;
  withFailure: number;
  repeat: number;
  band1: number;
  band2to3: number;
  band4to9: number;
  band10plus: number;
  maxPerCustomer: number;
  withoutEmail: number;
}

/** The planned summary, narrowed from free-form JSON. */
export interface DashboardSummary {
  byMerchant: SummaryEntityStat[];
  byTerminal: SummaryEntityStat[];
  byCardScheme: SummaryCardSchemeStat[];
  byCardBin: SummaryCardBinStat[];
  customers: SummaryCustomerStats | null;
  /** Statuses present in the range, funnel order (the status columns). */
  statuses: string[];
  counts: { merchants: number; terminals: number; cardBins: number; noBinData: number };
}

/** Option lists of the multi-value filters (planned `base/dashboard/filter-options`). */
export interface DashboardFilterOptions {
  terminals: string[];
}

export type SummaryState = 'idle' | 'loading' | 'ready' | 'pending' | 'error';

export type EntityKind = 'merchant' | 'terminal';

/** One currency (merchant) or terminal + currency (terminal) under an entity. */
export interface EntitySubRow {
  label: string;
  currency: string;
  count: number;
  captured: number;
  failed: number;
  pending: number;
  statusCounts: StatusCounts;
  /** 0-1 */
  successRate: number;
  /** 0-1 share of the entity's transactions. */
  share: number;
  capturedAmount: number;
}

/** A merchant (Merchant summary) or the merchant running terminals (Terminal breakdown). */
export interface EntityRow {
  key: string;
  /** Merchant id: the row's filter button narrows the dashboard to it. */
  merchantId: string | null;
  name: string;
  count: number;
  captured: number;
  failed: number;
  pending: number;
  statusCounts: StatusCounts;
  successRate: number;
  /** 0-1 share of every transaction in the table. */
  share: number;
  /** Captured amount when the entity has one currency, else '<n> currencies'. */
  amountText: string;
  subRows: EntitySubRow[];
}

export interface EntityTotals {
  entities: number;
  total: number;
  captured: number;
  successRate: number;
}

/** A line of an entity table: the entity, or one of its sub-rows when expanded. */
export interface EntityTableRow {
  key: string;
  kind: 'entity' | 'sub';
  entityKey: string;
  merchantId: string | null;
  label: string;
  count: number;
  share: number;
  shareText: string;
  statusCounts: StatusCounts;
  successRate: number;
  amountText: string;
  subCount: number;
  expanded: boolean;
}

export interface CardTypeRow {
  type: string;
  count: number;
  captured: number;
  failed: number;
  statusCounts: StatusCounts;
  /** 0-1 share of the network's card transactions. */
  share: number;
  successRate: number;
}

export interface CardSchemeRow {
  name: string;
  count: number;
  captured: number;
  failed: number;
  statusCounts: StatusCounts;
  /** 0-1 share of all card transactions. */
  share: number;
  successRate: number;
  types: CardTypeRow[];
}

export interface CardView {
  total: number;
  captured: number;
  failed: number;
  successRate: number;
  noBin: number;
  statusCounts: StatusCounts;
  schemes: CardSchemeRow[];
  /** Card types across every network. */
  types: { type: string; count: number; share: number; successRate: number }[];
}

/** A line of the card networks table: network, card type, or the 'All networks' total. */
export interface CardTableRow {
  key: string;
  kind: 'scheme' | 'type' | 'total';
  scheme: string;
  label: string;
  count: number;
  share: number;
  shareText: string;
  statusCounts: StatusCounts;
  successRate: number;
  typeCount: number;
  expanded: boolean;
}

export interface BinRow {
  key: string;
  bin: string;
  issuer: string;
  scheme: string;
  cardType: string;
  currency: string;
  count: number;
  captured: number;
  failed: number;
  statusCounts: StatusCounts;
  successRate: number;
  amountText: string;
}

export interface CustomerKpi {
  label: string;
  value: string;
  sub: string;
  icon: IconName;
  tone: 'good' | 'bad' | null;
}

export interface CustomerOutcome {
  label: string;
  detail: string;
  count: number;
  /** 0-1 */
  share: number;
  /** CSS custom property of the segment colour. */
  color: string;
}

export interface CustomerBand {
  label: string;
  count: number;
  share: number;
}

export interface CustomerView {
  total: number;
  kpis: CustomerKpi[];
  outcomes: CustomerOutcome[];
  bands: CustomerBand[];
  maxPerCustomer: number;
}

/** Everything the breakdown sections render, built once per summary response. */
export interface SummaryView {
  statuses: string[];
  merchants: EntityRow[];
  merchantTotals: EntityTotals;
  terminals: EntityRow[];
  terminalTotals: EntityTotals;
  cards: CardView | null;
  bins: BinRow[];
  distinctBins: number;
  customers: CustomerView | null;
  customersWithoutEmail: number;
  counts: DashboardSummary['counts'];
}
