import { Dialog, DialogRef } from '@angular/cdk/dialog';
import { Overlay } from '@angular/cdk/overlay';
import { BreakpointObserver } from '@angular/cdk/layout';
import { Component, OnInit, OnDestroy, ChangeDetectorRef, NgZone, PLATFORM_ID, TemplateRef, inject, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { isPlatformBrowser,CommonModule } from '@angular/common';
import { Subscription, map } from 'rxjs';
import { FormsModule } from '@angular/forms';
import moment from 'moment-timezone';
import { ApiService } from '../../shared/services/api.service';
import { environment } from '../../../environments/environment';
import { PfIconComponent, PfIconName } from '../../ui';
import {
  FilterList, FilterValue, PfAttentionCardComponent, PfAttentionRowComponent, PfAttentionTone, PfChangeComponent, PfFilterFieldComponent, PfFilterPillComponent, PfMetricTile, PfMetricTilesComponent, badgeText, paymentTypeText,
} from '../../ui/data';
import { PfDatePickerComponent, PfSearchBarComponent, PfSelectComponent, PfSelectOption } from '../../ui/forms';
import { PfButtonComponent, PfEmptyStateComponent, PfModalComponent } from '../../ui/layout';
import { DashboardFiguresComponent } from './component/dashboard-figures/dashboard-figures.component';
import { DashboardFigures, buildFigures } from './component/dashboard-figures/dashboard-figures.model';
import { DashboardSectionHeadComponent } from './component/dashboard-section-head/dashboard-section-head.component';
import { ScrollEdgesDirective } from './component/scroll-edges.directive';
import { DashboardTrendComponent, TrendPoint, trendStatusColor, trendStatusCounts, trendStatuses } from './component/dashboard-trend/dashboard-trend.component';

type DatePreset = 'today' | 'yesterday' | 'weekly' | 'monthly' | 'lastMonth' | 'custom';
/** Multi-value filters: values come from the API's `filterOptions` for the current scope. */
type MultiFilterKey = 'currencies' | 'statuses' | 'paymentTypes' | 'terminals';
type FilterKey = 'merchant' | 'acquirer' | MultiFilterKey;
const MULTI_FILTERS: { key: MultiFilterKey; label: string; placeholder: string }[] = [
  { key: 'currencies', label: 'Currency', placeholder: 'All currencies' },
  { key: 'statuses', label: 'Status', placeholder: 'All statuses' },
  { key: 'paymentTypes', label: 'Payment type', placeholder: 'All payment types' },
  { key: 'terminals', label: 'Terminal', placeholder: 'All terminals' },
];
/** The page says payments; the wording of the exports stays as it was. */
const inPayments = (text: string): string => text.replace(/transaction/g, 'payment');

const emptyMulti = (): Record<MultiFilterKey, PfSelectOption[]> =>
  ({ currencies: [], statuses: [], paymentTypes: [], terminals: [] });

const NO_REASON_LABEL = 'No reason recorded';

/** The two outcomes people look for come first, then the order of the funnel; unknown statuses sort after these. */
const STATUS_ORDER = ['CAPTURED', 'FAIL', 'FAILED', 'CREATED', 'INIT', 'INPROGRESS', 'PENDING', 'DROPED', 'REFUND_PENDING', 'PARTIAL_REFUNDED', 'REFUNDED'];
const FAIL_STATUSES = new Set(['FAIL', 'FAILED']);

const PRESETS: { id: DatePreset; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'weekly', label: 'Last 7 days' },
  { id: 'monthly', label: 'This month' },
  { id: 'lastMonth', label: 'Last month' },
];

/** An applied filter, shown as a removable chip. */
interface FilterChip { key: FilterKey; label: string; text: string; title: string }

/** Change vs the previous period. */
interface KpiDelta {
  text: string;
  dir: 'up' | 'down' | 'flat';
  tone: 'good' | 'bad' | 'neutral';
  title: string;
  /** The direction before rounding; `dir` calls a small move flat. */
  rose: boolean;
}

/** The counts behind a breakdown table, shown beside its column names. */
interface TableTotals { count: number; successRate: number; statusCounts: Record<string, number> }

type DashPopupId = 'currency' | 'merchant' | 'acquirer' | 'terminal' | 'failure' | 'bin' | 'payment';
const DASH_POPUP_TITLES: Record<DashPopupId, string> = {
  currency: 'Currencies',
  merchant: 'Merchants',
  acquirer: 'Acquirers',
  terminal: 'Terminals',
  failure: 'Why payments failed',
  bin: 'Card BINs',
  payment: 'Ways to pay',
};

const DASH_POPUP_SECTIONS: Record<DashPopupId, string> = {
  currency: 'sec-currency',
  merchant: 'sec-merchant',
  acquirer: 'sec-acquirer',
  terminal: 'sec-terminal',
  failure: 'sec-failure',
  bin: 'sec-bin',
  payment: 'sec-payment',
};

/** Search + "top N, then show more" state for one table. */
class TablePager<T> {
  rows: T[] = [];
  search = '';
  private shown: number;

  constructor(readonly limit: number, readonly page: number, private readonly match: (row: T, q: string) => boolean) {
    this.shown = limit;
  }

  /** New data: reset search and paging. */
  set(rows: T[]): void {
    this.rows = rows;
    this.search = '';
    this.shown = this.limit;
  }

  get filtered(): T[] {
    const q = this.search.trim().toUpperCase();
    return q ? this.rows.filter(r => this.match(r, q)) : this.rows;
  }
  /** Searching shows at least a full page of matches straight away. */
  private get visibleCount(): number {
    return this.search.trim() ? Math.max(this.shown, this.page) : this.shown;
  }
  get visible(): T[] { return this.filtered.slice(0, this.visibleCount); }
  get hidden(): number { return Math.max(this.filtered.length - this.visibleCount, 0); }
  get expanded(): boolean { return this.shown > this.limit; }
  get searchable(): boolean { return this.rows.length > this.limit; }

  onSearch(value: string): void { this.search = value; }
  more(): void { this.shown = this.visibleCount + this.page; }
  all(): void { this.shown = this.filtered.length; }
  collapse(): void { this.shown = this.limit; }
}

interface PayTypeRow {
  type: string;
  color: string;
  count: number;
  captured: number;
  failed: number;
  statusCounts: Record<string, number>;
  successRate: number;
  share: number;
  amount: string;
  currencies: { currency: string; count: number; captured: number; failed: number; statusCounts: Record<string, number>; successRate: number; capturedAmount: string }[];
}

/** What a click on a merchant or acquirer row passes on. */
interface DrillRow { id?: string; name: string }

type EntityKind = 'merchant' | 'acquirer' | 'terminal';

/** How an insight looks as one of the cards at the top. The first ones in `order` get a card. */
interface InsightCard { order: number; tone: PfAttentionTone; icon: PfIconName; title: string; value: string; sentence: string; action: string }

const ATTENTION_CARDS = 4;

/** What a card says about a merchant or acquirer. */
interface WeakRow { name?: string; code?: string; currency: string; count?: number }

interface Insight { tone: 'good' | 'bad' | 'warn' | 'info'; icon: PfIconName; title: string; detail: string; section: string;
  /** Narrows the target section's list to this insight's own row(s), so two insights in one section land on different things. */
  search?: string;
  /** Trend bucket to spotlight in the Transaction trend chart. */
  focus?: string;
  card?: InsightCard;
  /** One of the six figures says the same, so only the export repeats it. */
  inFigures?: boolean }

interface ExportTable { title: string; header: string[]; rows: (string | number)[][]; note?: string }

interface EntityRow {
  key: string;
  /** Value the dashboard filter uses (merchant id / acquirer label). */
  id?: string;
  name: string;
  count: number;
  captured: number;
  failed: number;
  pending: number;
  statusCounts: Record<string, number>;
  successRate: number;
  share: number;
  amount: string;
  currencies: { currency: string; count: number; captured: number; failed: number; pending: number; statusCounts: Record<string, number>; successRate: number; capturedAmount: string }[];
}

interface FailureRow { reason: string; where: string; currency: string; count: number; share: number; amount: string; noReason: boolean }

interface CardSchemeTile {
  name: string;
  count: number;
  captured: number;
  failed: number;
  statusCounts: Record<string, number>;
  share: number;
  successRate: number;
  types: { type: string; count: number; captured: number; failed: number; statusCounts: Record<string, number>; share: number; successRate: number }[];
}

interface CurrencyRow {
  currency: string;
  statusCounts?: Record<string, number>;
  count: number;
  amount: number;
  capturedCount: number;
  capturedAmount: number;
  failedCount: number;
  failedAmount: number;
  pendingCount: number;
  inProgressCount: number;
  cancelledCount: number;
  refundedCount: number;
  refundedAmount: number;
  refundedValue?: number;
  settledCount?: number;
  settledAmount?: number;
  successRate: number;
}

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [
    CommonModule, FormsModule, PfButtonComponent, PfChangeComponent, PfDatePickerComponent, PfEmptyStateComponent, PfFilterFieldComponent, PfFilterPillComponent, PfIconComponent,
    PfMetricTilesComponent, PfModalComponent, PfSearchBarComponent, PfSelectComponent, PfAttentionCardComponent, PfAttentionRowComponent, DashboardFiguresComponent,
    DashboardSectionHeadComponent, DashboardTrendComponent, ScrollEdgesDirective],
  templateUrl: './dashboard.component.html',
  styleUrls: ['./dashboard.component.scss'],
})
export class DashboardComponent implements OnInit, OnDestroy {
  private readonly ApiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly zone = inject(NgZone);
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly API_URL = environment.apiUrl;
  private readonly timezone = 'Asia/Kolkata';

  /** An IST calendar day as a local-midnight Date (no timezone shift when formatted locally). */
  private istDay(m: moment.Moment): Date {
    return new Date(m.year(), m.month(), m.date());
  }

  // Currency codes this app knows a symbol for; anything else falls back to
  // showing the ISO code itself (e.g. "CHF 125,000") rather than guessing.
  private readonly currencySymbols: Record<string, string> = {
    INR: '₹', USD: '$', EUR: '€', GBP: '£', AED: '\u20C3',
  };

  // ---- Centralized filter state — every section reads from this, nothing
  // maintains its own independent filter logic. ----
  selectedPreset: DatePreset = 'today';
  // Dates are *calendar days in IST*, held as local-midnight Date objects —
  // the same shape the date picker produces — and sent as "YYYY-MM-DD".
  // Built from IST so "today" is India's today wherever the browser is.
  fromDate: Date = this.istDay(moment().tz(this.timezone));
  toDate: Date = this.istDay(moment().tz(this.timezone));
  maxDate: Date = this.istDay(moment().tz(this.timezone));

  /** What the numbers on screen were loaded for — chips, exports and the
   * file name read this, not the pickers (which may hold un-applied edits). */
  applied: {
    from: Date; to: Date; preset: DatePreset; merchants: PfSelectOption[]; acquirers: PfSelectOption[];
    multi: Record<MultiFilterKey, PfSelectOption[]>;
  } = { from: this.fromDate, to: this.toDate, preset: this.selectedPreset, merchants: [], acquirers: [], multi: emptyMulti() };

  readonly multiFilters = MULTI_FILTERS;
  /**
   * The UNCONSTRAINED option list per filter — every value the range offers
   * when that filter is not itself narrowing the query.
   *
   * "Select All means no filter" has to be judged against this, not against
   * the options currently in the picker. A filtered response only echoes the
   * values that survived the filter, so after picking one status the picker
   * holds exactly one option, and re-clicking Apply looked like the user had
   * ticked everything — silently clearing the filter they had just applied.
   * Refreshed for a field only when that field sent no values, since only then
   * are the returned options unconstrained by it.
   */
  private optionUniverse: Partial<Record<FilterKey, PfSelectOption[]>> = {};

  /**
   * Every value a picker has ever been shown for a field, cumulative and
   * never shrinking. This is what the dropdowns render.
   *
   * Separate from optionUniverse on purpose: that one answers "did the user
   * tick literally everything", so it may only be trusted from an unfiltered
   * response. This one answers "what can the user choose", where forgetting a
   * value is always wrong — a response that returns fewer values (or none, or
   * no filterOptions block at all) must never empty a dropdown.
   */
  private knownOptions: Partial<Record<FilterKey, PfSelectOption[]>> = {};

  /** Picker state for the multi-value filters (applied on Apply). */
  selectedMulti: Record<MultiFilterKey, PfSelectOption[]> = emptyMulti();
  /** Options per multi filter, refreshed from each response's `filterOptions`. */
  multiOptions: Record<MultiFilterKey, PfSelectOption[]> = emptyMulti();
  selectedMerchants: PfSelectOption[] = [];
  selectedAcquirers: PfSelectOption[] = [];

  merchantOptions: PfSelectOption[] = [];
  acquirerOptions: PfSelectOption[] = [];

  /** First load only (no data yet) — sections show skeletons. */
  hasLoaded = false;
  isLoading = false;
  /** Re-fetch with data already on screen — keep it visible, dimmed, with a progress bar. */
  isRefreshing = false;
  hasError = false;
  summary: any = null;
  lastUpdated: Date | null = null;
  private summarySub?: Subscription;

  /** Section tab currently in view (scroll-spy), highlighted in the sticky bar. */
  activeSection: string | null = null;
  private scrollHost: HTMLElement | null = null;
  private scrollRaf = 0;
  /** While a tab-click smooth scroll runs, keep the clicked tab active. The lock
   * is extended by every scroll event of that scroll (up to navLockMax), so it
   * lasts as long as the smooth scroll does, however far it travels. */
  private navLockUntil = 0;
  private navLockMax = 0;
  private readonly onHostScroll = () => {
    if (Date.now() < this.navLockUntil) this.navLockUntil = Math.min(Date.now() + 200, this.navLockMax);
    if (this.scrollRaf) return;
    this.scrollRaf = requestAnimationFrame(() => { this.scrollRaf = 0; this.updateActiveSection(); });
  };

  /** Plain-language "what does this mean" for each section title. */
  readonly sectionHelp: Record<string, string> = {
    'sec-insights': 'Picked automatically from the figures of this period. Choose one to go to its section.',
    'sec-trend': 'How many payments came in over time, split into captured, failed and everything else. Point at a bar, or open the table, for every single status. One bar per hour when a single day is selected, otherwise one bar per day.',
    'sec-currency': 'One row per currency. Amounts are never added across currencies. Attempted is every payment started, captured is money actually collected.',
    'sec-merchant': 'Merchants ranked by number of payments, per currency. Open a merchant to see its currencies; its filter button narrows the whole dashboard to it.',
    'sec-acquirer': 'Acquirers (the banks/processors that handle the payment), ranked by payments. Open one to see its currencies; its filter button narrows the whole dashboard to it.',
    'sec-terminal': 'Merchants ranked by payments, each expandable to the terminals (integration keys) it runs — a merchant commonly has more than one. Open a merchant to see its terminals; its filter button narrows the whole dashboard to it.',
    'sec-payment': 'Payments by the way they were made (card, points, EMI…), with success rate and amount per currency.',
    'sec-failure': 'Why payments failed, most frequent first. Code is the processor/system code; source and step show where in the flow it failed. Failed payments with no reason stored appear as "No reason recorded", so every failure is counted.',
    'sec-scheme': 'Card networks (VISA, Mastercard…) and card types (credit, debit) for card payments that carried BIN data. Counts only, as schemes span currencies.',
    'sec-customers': 'How customers behave, counted by customer email inside the database. Only totals are shown — no email or other personal data is sent to the browser.',
    'sec-bin': 'The first digits of the card (BIN) identify the issuing bank and card product. Useful to spot one issuer declining a lot.',
  };

  /** Plain-language KPI definitions for the top strip. */
  private readonly kpiHelp: Record<string, string> = {
    'Transactions': 'Every transaction started in the selected range, in any status.',
    'Success rate': 'The captured rate is captured payments divided by all payments started. Changes compare with the previous period of the same length — if the range includes today, both are cut at the current time, so today is compared with the same time yesterday.',
    'Captured payments': 'Captured means the money was collected (status Captured). Refunded payments have their own status and are not counted here.',
    'Failed payments': 'Failed means the payment ended as Fail, Failed, Declined or Issuer decline. Dropped and cancelled ones are not counted as failed.',
  };

  /** How the figures at the top are counted, beside the status list that breaks them down. */
  readonly figuresHelp = ['Success rate', 'Captured payments', 'Failed payments'].map(k => this.kpiHelp[k]).join(' ');

  /** Section quick-nav — the page is long once every section has data. */
  readonly sections = [
    { id: 'sec-insights', label: 'Insights' },
    { id: 'sec-trend', label: 'Trend' },
    { id: 'sec-currency', label: 'Currencies' },
    { id: 'sec-merchant', label: 'Merchants' },
    { id: 'sec-acquirer', label: 'Acquirers' },
    { id: 'sec-terminal', label: 'Terminals' },
    { id: 'sec-payment', label: 'Payment types' },
    { id: 'sec-failure', label: 'Failure reasons' },
    { id: 'sec-scheme', label: 'Card schemes' },
    { id: 'sec-bin', label: 'Card BINs' },
    { id: 'sec-customers', label: 'Customers' },
  ];

  /** Fourteen sections is more than anyone scans, so related ones sit under a
   * group and the nav tabs address the groups rather than every section.
   *
   * Each label names the sections inside it — a tab reading "Terminals &
   * Methods" tells you what you will land on, where an earlier pass that named
   * the question ("Who processed it") did not. Nothing is hidden: every section
   * stays on the page with its own id, so per-section export and existing deep
   * links still resolve. */
  readonly sectionGroups: { id: string; label: string; sections: string[] }[] = [
    { id: 'grp-overview', label: 'Overview', sections: ['sec-insights', 'sec-glance', 'sec-trend'] },
    { id: 'grp-currencies', label: 'Currencies', sections: ['sec-currency'] },
    { id: 'grp-merchants', label: 'Merchants and acquirers', sections: ['sec-merchant', 'sec-acquirer'] },
    { id: 'grp-terminals', label: 'Terminals and ways to pay', sections: ['sec-terminal', 'sec-payment'] },
    { id: 'grp-status', label: 'Failures', sections: ['sec-failure'] },
    { id: 'grp-cards', label: 'Cards', sections: ['sec-scheme', 'sec-bin'] },
    { id: 'grp-customers', label: 'Customers', sections: ['sec-customers'] },
  ];

  ngOnInit(): void {
    // Dropdown options come from their own endpoint (loadFilterOptions, kicked
    // off by loadDashboard), so they never depend on the applied filters.
    this.loadDashboard();
  }

  // ---- Date presets ----
  setPreset(preset: DatePreset): void {
    this.selectedPreset = preset;
    if (preset === 'custom') { return; }

    const now = moment().tz(this.timezone);
    let from = now.clone().startOf('day');
    let to = now.clone().endOf('day');

    switch (preset) {
      case 'yesterday':
        from = now.clone().subtract(1, 'day').startOf('day');
        to = now.clone().subtract(1, 'day').endOf('day');
        break;
      case 'weekly':
        from = now.clone().subtract(6, 'days').startOf('day');
        break;
      case 'monthly':
        from = now.clone().startOf('month');
        break;
      case 'lastMonth':
        from = now.clone().subtract(1, 'month').startOf('month');
        to = now.clone().subtract(1, 'month').endOf('month');
        break;
    }

    this.fromDate = this.istDay(from);
    this.toDate = this.istDay(to);
    this.maxDate = this.istDay(now);
    this.loadDashboard();
  }

  onFromDateChange(date: Date | string): void {
    this.fromDate = date instanceof Date ? date : new Date(date);
    this.selectedPreset = 'custom';
  }

  onToDateChange(date: Date | string): void {
    this.toDate = date instanceof Date ? date : new Date(date);
    this.selectedPreset = 'custom';
  }

  onMerchantChange(event: any): void {
    this.selectedMerchants = Array.isArray(event) ? [...event] : [];
  }

  onAcquirerChange(event: any): void {
    this.selectedAcquirers = Array.isArray(event) ? [...event] : [];
  }

  onMultiChange(key: MultiFilterKey, event: any): void {
    this.selectedMulti = { ...this.selectedMulti, [key]: Array.isArray(event) ? [...event] : [] };
  }

  /** Options from the latest response. Anything currently selected stays in
   * the list even if it no longer occurs, so it can still be seen/removed. */
  /** Distinct options by id, keeping first-seen order across the lists given. */
  private mergeOptions(...lists: PfSelectOption[][]): PfSelectOption[] {
    const out: PfSelectOption[] = [];
    const seen = new Set<string>();
    for (const list of lists) {
      for (const o of (list ?? [])) {
        const k = String(o.id);
        if (!seen.has(k)) { seen.add(k); out.push(o); }
      }
    }
    return out;
  }

  /**
   * Rebuild the pickers from the response's filterOptions.
   *
   * A picker must never LOSE values: filterOptions echoes only what survived
   * the filters, so building straight from it left the merchant dropdown
   * holding just the merchant you had picked — no way to see the others or
   * switch. Each picker is therefore the union of what the response returned,
   * the field's known universe, and the current selection.
   */
  /**
   * Rebuild one picker's options: whatever the response returned, unioned with
   * everything the field has ever shown and the current selection. Records the
   * result as the field's known set, so the list can only ever grow.
   *
   * `unfiltered` says the request sent no values for this field, which is the
   * only time the returned list is a trustworthy "all values" snapshot.
   */
  private pickerOptions(
    key: FilterKey, fromApi: PfSelectOption[], selected: PfSelectOption[], unfiltered: boolean,
  ): PfSelectOption[] {
    if (unfiltered && fromApi.length) { this.optionUniverse[key] = fromApi.slice(); }
    const merged = this.mergeOptions(fromApi, this.knownOptions[key] ?? [], selected);
    this.knownOptions[key] = merged;
    return merged;
  }

  /** Latest response of /dashboard/filter-options: every value in the range,
   * independent of the filters applied. */
  private filterOptions: any = {};
  private filterOptionsLoaded = false;
  private optionsSub?: Subscription;

  private loadFilterOptions(): void {
    this.optionsSub?.unsubscribe();
    this.optionsSub = this.ApiService.post(`${this.API_URL}/base/dashboard/filter-options`, {
      fromDate: moment(this.fromDate).format('YYYY-MM-DD'),
      toDate: moment(this.toDate).format('YYYY-MM-DD'),
    }).subscribe({
      next: (res: any) => this.zone.run(() => {
        this.filterOptions = res?.data ?? {};
        this.filterOptionsLoaded = true;
        this.refreshMultiOptions();
        this.cdr.detectChanges();
      }),
      error: (err: any) => console.error('Error loading dashboard filter options:', err),
    });
  }

  /** A stored value as the rest of the panel writes it. */
  private valueName(key: MultiFilterKey, value: unknown): string {
    const raw = String(value ?? '').trim();
    if (key === 'paymentTypes') return paymentTypeText(raw);
    if (key !== 'statuses') return raw;
    // FAIL and FAILED read the same but are two values, so those keep their code beside them.
    const twin = (this.filterOptions.statuses ?? []).some((o: any) => String(o.value ?? '').trim() !== raw && badgeText(String(o.value ?? '').trim()) === badgeText(raw));
    return twin ? `${badgeText(raw)} (${raw})` : badgeText(raw);
  }

  private refreshMultiOptions(): void {
    // No filterOptions in the response is not a reason to empty the pickers:
    // fall through with an empty API list so the known values and the current
    // selection are still merged back in.
    const fo = this.filterOptions;
    const next = emptyMulti();
    this.multiFilters.forEach(({ key }) => {
      // pf-select hides *all* chips if any picked option has an empty label,
      // so a blank value must never become a blank option.
      const fromApi: PfSelectOption[] = (fo[key] ?? [])
        .map((o: any) => ({ id: o.value, itemName: this.valueName(key, o.value) || '(blank)' }));
      next[key] = this.pickerOptions(key, fromApi, this.selectedMulti[key], true);
    });
    this.multiOptions = next;

    // Acquirer options: the acquirer codes actually on the orders (the
    // acquirer master list's codes are not stored on orders, so filtering by
    // them matched nothing). Current picks stay listed so they can be removed.
    const acqApi: PfSelectOption[] = (fo.acquirers ?? [])
      .map((o: any) => {
        const code = String(o.value ?? '').trim() || '(blank)';
        // Keyed on the code; show the name beside it when there is one.
        return { id: o.value, itemName: o.name && o.name !== code ? `${o.name} (${code})` : code };
      });
    this.acquirerOptions = this.pickerOptions(
      'acquirer', acqApi, this.selectedAcquirers, true);

    const merApi: PfSelectOption[] = (fo.merchants ?? [])
      .map((o: any) => ({ id: o.value, itemName: String(o.name ?? '').trim() || '(unnamed merchant)' }));
    this.merchantOptions = this.pickerOptions(
      'merchant', merApi, this.selectedMerchants, true);
  }

  onSearch(): void {
    this.loadDashboard();
  }

  // ---- Filter panel. Picks are staged in the fields above until Apply; closing it any
  // other way puts back what was there when it opened. ----
  readonly presets = PRESETS;
  private readonly dialog = inject(Dialog);
  private readonly overlay = inject(Overlay);
  private readonly filterTemplate = viewChild.required<TemplateRef<unknown>>('filterPanelTemplate');
  private filterPanel: DialogRef<boolean> | null = null;

  openFilters(event?: Event): void {
    if (this.filterPanel) return;
    // Safari does not focus a clicked button, and focus returns here on close.
    (event?.currentTarget as HTMLElement | undefined)?.focus();
    const restore = this.stagedFilters();
    this.filterPanel = this.dialog.open<boolean>(this.filterTemplate(), {
      ariaLabelledBy: 'dash-filters-title',
      ariaModal: true,
      autoFocus: 'dialog',
      hasBackdrop: false, // the template draws its own, so that the panel can sit at the edge
      width: '100vw',
      maxWidth: '100vw',
      height: '100dvh',
      positionStrategy: this.overlay.position().global().top('0').left('0'),
    });
    this.filterPanel.closed.subscribe(done => {
      this.filterPanel = null;
      if (!done) Object.assign(this, restore);
      this.cdr.markForCheck();
    });
  }

  closeFilters(): void { this.filterPanel?.close(false); }

  applyFilters(): void {
    this.filterPanel?.close(true);
    this.onSearch();
  }

  resetFilters(): void {
    this.filterPanel?.close(true);
    this.onReset();
  }

  // ---- Filter pills: one filter at a time, on the same staged fields as the panel. ----
  private beforePill: ReturnType<DashboardComponent['stagedFilters']> | null = null;

  /** Every filter as a pill. `value` is what the figures were loaded with, not the staged pick. */
  get filterPills(): { key: FilterKey; label: string; placeholder: string; value: string; options: PfSelectOption[]; selected: PfSelectOption[] }[] {
    const value = new Map(this.filterChips.map(c => [c.key, c.text]));
    return [
      { key: 'merchant', label: 'Merchant', placeholder: 'All merchants', value: value.get('merchant') ?? '', options: this.merchantOptions, selected: this.selectedMerchants },
      { key: 'acquirer', label: 'Acquirer', placeholder: 'All acquirers', value: value.get('acquirer') ?? '', options: this.acquirerOptions, selected: this.selectedAcquirers },
      ...this.multiFilters.map(f => ({ ...f, value: value.get(f.key) ?? '', options: this.multiOptions[f.key], selected: this.selectedMulti[f.key] })),
    ];
  }

  /** Which pill is open, and the checklist in it. */
  openPill: FilterKey | null = null;
  pillField: FilterList | null = null;
  pillDraft: PfSelectOption[] = [];

  /** The checklist needs a filled id; orders can carry a blank value, which must still be sent as it is stored. */
  private listed(option: PfSelectOption): PfSelectOption {
    return option.id ? option : { ...option, id: `blank:${String(option.id)}` };
  }

  onPillPick(key: FilterKey, value: FilterValue): void {
    this.pillDraft = Array.isArray(value) ? value.map(o => ({ id: o.id, itemName: String(o.itemName) })) : [];
    const options = this.filterPills.find(f => f.key === key)?.options ?? [];
    const event = this.pillDraft.map(pick => options.find(o => this.listed(o).id === pick.id) ?? pick);
    if (key === 'merchant') this.onMerchantChange(event);
    else if (key === 'acquirer') this.onAcquirerChange(event);
    else this.onMultiChange(key, event);
  }

  pillOpened(key?: FilterKey): void {
    this.beforePill = this.stagedFilters();
    const pill = this.filterPills.find(f => f.key === key);
    if (!key || !pill) return;
    this.openPill = key;
    this.pillDraft = pill.selected.map(o => this.listed(o));
    // The options may still be loading when a pill opens, so they are read each time.
    const options = () => (this.filterPills.find(f => f.key === key)?.options ?? []).map(o => this.listed(o));
    this.pillField = { label: pill.label, key, config: { isMulti: true }, get data() { return options(); } };
  }

  pillApplied(): void {
    this.beforePill = null;
    this.onSearch();
  }

  /** Follows every close. Left without Apply, the picks go back to what they were. */
  pillClosed(): void {
    if (this.beforePill) Object.assign(this, this.beforePill);
    this.beforePill = null;
    this.openPill = null;
    this.pillField = null;
  }

  /** Copies, because pf-select changes the array it is given. */
  private stagedFilters() {
    return {
      selectedPreset: this.selectedPreset, fromDate: this.fromDate, toDate: this.toDate,
      selectedMerchants: [...this.selectedMerchants], selectedAcquirers: [...this.selectedAcquirers],
      selectedMulti: Object.fromEntries(this.multiFilters.map(({ key }) => [key, [...this.selectedMulti[key]]])) as Record<MultiFilterKey, PfSelectOption[]>,
    };
  }

  /** One chip per applied filter. Everything picked means no filter, so it gets no chip. */
  get filterChips(): FilterChip[] {
    const chip = (key: FilterKey, label: string, picks: PfSelectOption[]): FilterChip[] => {
      if (!picks.length || this.allPickedFor(key, picks)) return [];
      const more = picks.length > 1 ? ` + ${picks.length - 1} more` : '';
      return [{ key, label, text: picks[0].itemName + more, title: picks.map(o => o.itemName).join(', ') }];
    };
    return [
      ...chip('merchant', 'Merchant', this.applied.merchants),
      ...chip('acquirer', 'Acquirer', this.applied.acquirers),
      ...this.multiFilters.flatMap(({ key, label }) => chip(key, label, this.applied.multi[key])),
    ];
  }

  removeFilter(key: FilterKey): void {
    if (key === 'merchant') this.selectedMerchants = [];
    else if (key === 'acquirer') this.selectedAcquirers = [];
    else this.selectedMulti = { ...this.selectedMulti, [key]: [] };
    this.loadDashboard();
  }

  onReset(): void {
    this.selectedMerchants = [];
    this.selectedAcquirers = [];
    this.selectedMulti = emptyMulti();
    this.setPreset('today');
  }

  retry(): void {
    this.loadDashboard();
  }

  /** "Payments today", "Payments on 3 Dec 2026" */
  get pageTitle(): string {
    const { preset } = this.applied;
    if (preset === 'custom') return this.rangeLabel.includes('–') ? `Payments, ${this.rangeLabel}` : `Payments on ${this.rangeLabel}`;
    return `Payments ${preset === 'weekly' ? 'in the last 7 days' : this.periodLabel.toLowerCase()}`;
  }

  /** "26 Dec 2026, updated 18:42. Compared with 25 Dec, until 18:42." The title already has the dates of a custom period. */
  get contextLine(): string {
    const updated = this.lastUpdated && `updated ${moment(this.lastUpdated).format('HH:mm')}`;
    const line = [this.applied.preset === 'custom' ? '' : this.rangeLabel, updated].filter(Boolean).join(', ') || this.rangeLabel;
    const against = !this.isEmpty && !this.hasError && this.comparisonLabel;
    return line.charAt(0).toUpperCase() + line.slice(1) + (against ? `. Compared with ${against}.` : '');
  }

  /** What the period button says. */
  get periodLabel(): string {
    return PRESETS.find(p => p.id === this.applied.preset)?.label ?? this.rangeLabel;
  }

  /** A period from the list takes effect at once, so the choice stands when the popover closes. */
  choosePeriod(preset: DatePreset, pill: PfFilterPillComponent): void {
    this.beforePill = null;
    this.setPreset(preset);
    pill.close();
  }

  get rangeLabel(): string {
    const f = moment(this.applied.from).format('D MMM YYYY');
    const t = moment(this.applied.to).format('D MMM YYYY');
    return f === t ? f : `${f} – ${t}`;
  }

  /** Clicking a merchant/acquirer row narrows the whole dashboard to it. */
  drillMerchant(row: DrillRow): void {
    this.selectedMerchants = [this.merchantOptions.find(o => String(o.id) === row.id) ?? { id: row.id!, itemName: row.name }];
    this.loadDashboard();
    this.scrollTo('dash-top');
  }

  /** Filter button on a Merchant / Acquirer / Terminal table row (the row itself
   * expands). Terminal rows are grouped by merchant, so they drill by merchant too. */
  filterByEntity(kind: EntityKind, row: EntityRow, event: Event): void {
    event.stopPropagation();
    const target: DrillRow = { id: row.id, name: row.name };
    if (kind === 'acquirer') this.drillAcquirer(target); else this.drillMerchant(target);
  }

  drillAcquirer(row: DrillRow): void {
    this.selectedAcquirers = [this.acquirerOptions.find(o => String(o.id) === row.id) ?? { id: row.id!, itemName: row.name }];
    this.loadDashboard();
    this.scrollTo('dash-top');
  }

  /** Tabs address the six groups, not the fourteen sections. Overview always
   * renders (Trend is unconditional), so no group needs filtering out. */
  get navSections(): { id: string; label: string }[] {
    return this.sectionGroups.map(g => ({ id: g.id, label: g.label }));
  }

  /** Insights link to a SECTION ('sec-failure'); the tabs address GROUPS. Map
   * one to the other so a click-through lights the group that owns it. */
  private groupIdFor(id: string): string {
    if (id.startsWith('grp-')) { return id; }
    return this.sectionGroups.find(g => g.sections.includes(id))?.id ?? id;
  }

  goToSection(id: string, search?: string, focus?: string): void {
    if (!document.getElementById(id)) return;
    // An insight that names a specific row filters the list down to it; any
    // other jump to that section clears a filter left behind by a previous one.
    if (id === 'sec-failure') {
      this.failurePager.onSearch(search ?? '');
      this.cdr.detectChanges();
    }
    if (id === 'sec-trend') {
      this.trendFocus = focus ? { bucket: focus } : null;
      this.cdr.detectChanges();
    }
    this.activeSection = this.groupIdFor(id);
    this.cdr.detectChanges();
    this.revealActiveTab();
    // Smooth scroll fires many scroll events on the way; don't let the spy
    // re-pick a different tab mid-flight (short sections like Insights would
    // otherwise lose to the tall section right below them). A fixed timeout
    // was shorter than a long scroll, so a tab was lit mid-way and stayed wrong
    // once it landed; the lock now follows the scroll events instead.
    this.navLockUntil = Date.now() + 300;
    this.navLockMax = Date.now() + 3000;
    this.scrollTo(id);
  }

  /** Scroll-spy, standard rule: the active tab is the LAST section whose top
   * has scrolled up to the bottom edge of the sticky bar. At the very bottom
   * of the page the last section wins (it may never reach the line). Listens
   * on the layout's scroll container. Browser-only; re-armed after each load. */
  private observeSections(): void {
    if (!this.isBrowser) return;

    // Re-armed after every load, and again on the next frame: called straight
    // after detectChanges() the rows are in the DOM but the scroll container
    // has not necessarily grown past its own height yet, and a host picked on
    // that measurement would be the wrong element (or none at all).
    this.attachScrollSpy();
    requestAnimationFrame(() => this.attachScrollSpy());
  }

  private attachScrollSpy(): void {
    const host = this.findScrollHost(document.getElementById('dash-top'));
    if (host !== this.scrollHost) {
      this.scrollHost?.removeEventListener('scroll', this.onHostScroll);
      this.scrollHost = host;
      // Outside the zone: a scroll listener inside it triggers an app-wide
      // change-detection pass on every event. updateActiveSection() calls
      // detectChanges() itself, and only when the active tab changes.
      this.zone.runOutsideAngular(() => this.scrollHost?.addEventListener('scroll', this.onHostScroll, { passive: true }));
    }
    // The window listener is a permanent fallback, not an alternative: when the
    // layout scrolls the document rather than a container, it is the only
    // signal there is. Registering the same function twice is a no-op.
    this.zone.runOutsideAngular(() => window.addEventListener('scroll', this.onHostScroll, { passive: true }));
    this.updateActiveSection();
  }

  /** Nearest scrollable ancestor. Deliberately does NOT require
   * scrollHeight > clientHeight: that is a function of how much data the range
   * returned, so testing it here made the spy silently fail to bind whenever it
   * ran before the content had filled out. */
  private findScrollHost(el: HTMLElement | null): HTMLElement | null {
    let node = el?.parentElement ?? null;
    while (node) {
      const oy = getComputedStyle(node).overflowY;
      if (oy === 'auto' || oy === 'scroll') return node;
      node = node.parentElement;
    }
    return null;
  }

  private updateActiveSection(): void {
    if (Date.now() < this.navLockUntil) return;
    const host = this.scrollHost;
    // Spy on the groups, since those are what the tabs address.
    const present = this.sectionGroups.map(g => document.getElementById(g.id)).filter((el): el is HTMLElement => !!el);
    if (!present.length) return;

    // +2 so a section scrolled exactly to the line (tab click) counts as reached.
    const line = this.stickyLine() + 2;

    let active = present[0].id;
    for (const el of present) {
      if (el.getBoundingClientRect().top <= line) active = el.id;
      else break;
    }
    // At the very bottom the last group wins — a short final group may never
    // reach the line. Measured on whichever thing actually scrolls.
    const atBottom = host
      ? host.scrollTop + host.clientHeight >= host.scrollHeight - 4
      : window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
    if (atBottom) {
      active = present[present.length - 1].id;
    }

    if (active !== this.activeSection) {
      this.activeSection = active;
      this.cdr.detectChanges();
      this.revealActiveTab();
    }
  }

  /** On narrow screens the tabs scroll sideways, so bring the active one into view. */
  private revealActiveTab(): void {
    const tab = document.querySelector<HTMLElement>('.nav__tab[aria-current]');
    const nav = tab?.parentElement;
    if (tab && nav) nav.scrollLeft = tab.offsetLeft - (nav.clientWidth - tab.offsetWidth) / 2;
  }

  /** "View all" popup — one at a time. The big tables show their top rows
   * inline; the full, searchable list opens here instead of stretching the page. */
  popupId: DashPopupId | null = null;
  get popupTitle(): string { return this.popupId ? DASH_POPUP_TITLES[this.popupId] : ''; }
  get popupSection(): string { return this.popupId ? DASH_POPUP_SECTIONS[this.popupId] : ''; }

  openPopup(id: DashPopupId): void {
    this.popupId = id;
  }

  closePopup(): void {
    this.popupId = null;
  }

  ngOnDestroy(): void {
    this.filterPanel?.close();
    this.scrollHost?.removeEventListener('scroll', this.onHostScroll);
    if (this.isBrowser) window.removeEventListener('scroll', this.onHostScroll);
    if (this.scrollRaf) cancelAnimationFrame(this.scrollRaf);
    if (this.isBrowser) cancelAnimationFrame(this.scrollAnim);
    this.summarySub?.unsubscribe();
    this.optionsSub?.unsubscribe();
  }

  /** Bottom edge of the sticky bar in viewport px — the line sections scroll up to. */
  private stickyLine(): number {
    const bar = document.querySelector<HTMLElement>('.nav-bar');
    return (bar?.getBoundingClientRect().bottom ?? 0) + 12;
  }

  private scrollAnim = 0;

  /** Tab click: glide to the section, but aim at where it is *now* on every
   * frame rather than where it was at click time. Tables above the target fill
   * in and change height while the page moves, so a one-shot smooth scroll
   * ended on the wrong section and was only corrected after it had sat still
   * (the "wrong section, stuck, then jumps" effect). Following the target
   * lands on the right section in one motion. Any wheel / touch / key press
   * hands control back to the user. */
  scrollTo(id: string): void {
    // Click handlers only run in the browser, so `document` is safe here under SSR.
    const el = document.getElementById(id);
    if (!el) return;
    const host = this.scrollHost ?? this.findScrollHost(el);
    const getY = () => (host ? host.scrollTop : window.scrollY);
    const setY = (y: number) => { if (host) host.scrollTop = y; else window.scrollTo(0, y); };
    // Land just below the sticky bar's measured height (it grows when tabs wrap
    // on narrow screens), the same line the scroll-spy uses. 'dash-top' goes
    // to the very top of the scroller.
    // Measured as if the bar were already stuck: seen from the top of the page it still stands right
    // above the first section, and moves along with it.
    const top = () => host?.getBoundingClientRect().top ?? 0;
    const bar = document.querySelector<HTMLElement>('.nav-bar');
    const line = () => (id === 'dash-top' ? top() : top() + (bar?.offsetHeight ?? 0) + 12);
    const targetY = () => Math.max(getY() + el.getBoundingClientRect().top - line(), 0);

    cancelAnimationFrame(this.scrollAnim);
    const start = getY();
    const instant = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const duration = instant ? 0 : Math.min(450, 180 + Math.abs(targetY() - start) / 8);
    const t0 = performance.now();
    const deadline = t0 + duration + 1500;
    let settled = 0;
    let interrupted = false;
    const stop = () => { interrupted = true; };
    const events = ['wheel', 'touchstart', 'keydown', 'mousedown'] as const;
    const cleanup = () => events.forEach(e => window.removeEventListener(e, stop));
    events.forEach(e => window.addEventListener(e, stop, { passive: true }));

    this.navLockMax = Date.now() + duration + 2000;
    const frame = (now: number) => {
      if (interrupted) { cleanup(); return; }
      const target = targetY();
      const p = duration ? Math.min((now - t0) / duration, 1) : 1;
      const eased = 1 - Math.pow(1 - p, 3);
      setY(start + (target - start) * eased);
      // Keep the clicked tab lit for as long as this runs.
      this.navLockUntil = Math.min(Date.now() + 200, this.navLockMax);
      if (p >= 1) {
        // Arrived: stay on the target until it has held still for a few frames,
        // so content still loading above it cannot push it away.
        settled = Math.abs(target - getY()) <= 1 ? settled + 1 : 0;
        if (settled >= 6 || now > deadline) {
          cleanup();
          // Back at the top no tab was clicked, so the one last scrolled past must not stay lit.
          if (id === 'dash-top') {
            this.navLockUntil = 0;
            this.updateActiveSection();
          }
          return;
        }
      }
      this.scrollAnim = requestAnimationFrame(frame);
    };
    this.zone.runOutsideAngular(() => { this.scrollAnim = requestAnimationFrame(frame); });
  }

  // ---- Export: every section can be downloaded on its own, or all of them
  // together in one file. Raw figures (amounts in major units, rates as
  // plain numbers) so the figures stay exact. ----

  /** One table per section, keyed by the same ids as the section tabs. Each
   * table carries exactly what its dashboard section shows — same rows, same
   * columns, same formatted figures — and nothing the page doesn't display. */
  private exportTables(): Record<string, ExportTable> {
    const rate = (num: number, den: number) => this.pct(den ? (num / den) * 100 : 0);
    const n = (v: number | undefined) => (v ?? 0).toLocaleString('en-US');
    const cr = this.currencySummaryRows;
    return {
      'sec-glance': {
        title: 'At a glance',
        header: ['Metric', 'Value', 'Change vs previous period'],
        rows: [
          ...this.glance.map(g => [g.label, g.full, this.deltaLabel(g.delta)]),
          ...this.coverage.map(c => [c.label, c.value, '']),
        ],
      },
      'sec-insights': {
        title: 'Key insights',
        header: ['Insight', 'Detail'],
        rows: this.insights.map(i => [i.title, i.detail]),
      },
      'sec-trend': {
        title: `Transaction trend (per ${this.trendGranularity}, IST)`,
        note: this.trendNote(),
        header: [this.trendGranularity === 'hour' ? 'Hour' : 'Date', 'Transactions', ...trendStatuses(this.trendPoints).map(st => badgeText(st)), 'Success %'],
        rows: this.trendPoints.map(p => [p.bucket, p.count,
          ...trendStatuses(this.trendPoints).map(st => trendStatusCounts(p)[st] ?? 0), rate(p.capturedCount, p.count)]),
      },
      'sec-currency': {
        title: 'Currency summary',
        header: ['Currency', 'Transactions', 'Attempted amount', ...this.statusColumns.map(st => badgeText(st)), 'Success', 'Captured amount', 'Failed amount',
          'Refund value', 'Avg ticket'],
        rows: cr.map(c => [c.currency, c.transactions, c.attemptedVolume,
          ...this.statusColumns.map(st => this.statusOf(c, st)), c.successRate, c.capturedVolume, c.failedAmount, c.refunds, c.avgTicket]),
      },
      'sec-merchant': this.entityExport('merchant', 'Merchant summary'),
      'sec-acquirer': this.entityExport('acquirer', 'Acquirer summary'),
      'sec-terminal': this.entityExport('terminal', 'Terminal settlement breakdown'),
      'sec-payment': this.paymentExport(),
      'sec-failure': {
        title: 'Failure reasons',
        header: ['Reason', 'Where it failed', 'Currency', 'Transactions', 'Share of failures', 'Amount'],
        rows: this.failurePager.rows.map(f => [f.reason, f.where || '—', f.currency, n(f.count), this.pct(f.share), f.amount]),
      },
      'sec-customers': {
        title: 'Customer behaviour (aggregate counts, no personal data)',
        header: ['Group', 'Metric', 'Customers', 'Share %', 'Detail'],
        rows: this.customerView ? [
          ...this.customerView.kpis.map(k => ['Summary', k.label, k.value, '', k.sub]),
          ...this.customerView.outcomes.map(o => ['Where customers ended up', o.label, n(o.count), this.pct(o.pct), o.detail]),
          ...this.customerView.bands.map(b => ['Transactions per customer', b.label, n(b.count), this.pct(b.pct), '']),
          ...(this.customerView.maxPerCustomer > 1
            ? [['Transactions per customer', 'Most active customer (transactions)', n(this.customerView.maxPerCustomer), '', '']] : []),
          ...(this.customersWithoutEmail
            ? [['Not counted', 'Transactions without customer email', n(this.customersWithoutEmail), '', '']] : []),
        ] : [],
      },
      'sec-scheme': this.schemeExport(),
      'sec-bin': {
        title: 'Card BINs',
        header: ['BIN', 'Issuer / product', 'Network · type', 'Currency', 'Transactions', ...this.statusColumns.map(st => badgeText(st)), 'Success', 'Amount'],
        rows: this.binRows.map(b => [b.bin, b.issuer || '—', [b.scheme || '—', b.cardType].filter(Boolean).join(' · '),
          b.currency, n(b.count), ...this.statusColumns.map(st => n(this.statusOf(b, st))), this.pct(b.successRate), b.amount]),
      },
    };
  }

  /** The trend card's summary line: total, success rate and the peak bucket. */
  private trendNote(): string | undefined {
    const pts = this.trendPoints;
    if (!pts.length) return undefined;
    const count = pts.reduce((s, p) => s + p.count, 0);
    const captured = pts.reduce((s, p) => s + p.capturedCount, 0);
    const peak = pts.reduce((best, p) => (p.count > best.count ? p : best), pts[0]);
    return `${count.toLocaleString('en-US')} transactions · ${this.pct(count ? (captured / count) * 100 : 0)} success`
      + ` · Peak ${peak.bucket} (${peak.count.toLocaleString('en-US')})`;
  }

  /** Merchant / Acquirer / Terminal: an entity row, then its currency (or terminal) rows. */
  private entityExport(kind: EntityKind, title: string): ExportTable {
    const n = (v: number) => (v ?? 0).toLocaleString('en-US');
    const p = this.pagerFor(kind);
    const t = this.totalsFor(kind);
    const noun = this.nounFor(kind);
    return {
      title,
      note: `${n(t.entities)} ${noun}${t.entities === 1 ? '' : 's'} · ${n(t.total)} transactions · ${n(t.captured)} captured · ${this.pct(t.successRate)} overall success`,
      header: [`${noun.charAt(0).toUpperCase()}${noun.slice(1)} / ${this.subNounFor(kind)}`, 'Transactions', 'Share of all transactions',
        ...this.statusColumns.map(st => badgeText(st)), 'Success', 'Captured amount'],
      rows: p.rows.flatMap(a => [
        [a.name, n(a.count), this.pct(a.share), ...this.statusColumns.map(st => n(this.statusOf(a, st))), this.pct(a.successRate), a.amount],
        ...a.currencies.map(c => [`   ${c.currency}`, n(c.count), `${this.pct(a.count ? (c.count / a.count) * 100 : 0)} of ${a.name}`,
          ...this.statusColumns.map(st => n(this.statusOf(c, st))), this.pct(c.successRate), c.capturedAmount]),
      ]),
    };
  }

  private paymentExport(): ExportTable {
    const n = (v: number) => (v ?? 0).toLocaleString('en-US');
    const pv = this.paymentView;
    const table: ExportTable = {
      title: 'Payment type',
      header: ['Payment type / currency', 'Transactions', 'Share of all transactions', ...this.statusColumns.map(st => badgeText(st)), 'Success', 'Captured amount'],
      rows: [],
    };
    if (!pv) return table;
    table.note = `${n(pv.total)} transactions across ${pv.types.length} payment ${pv.types.length === 1 ? 'type' : 'types'} · ${this.pct(pv.successRate)} success · ${n(pv.captured)} captured`
      + (pv.capturedMix.length
        ? ` · Captured payments came from: ${pv.capturedMix.map(m => `${paymentTypeText(m.type)} ${n(m.captured)} (${this.pct(m.pct)})`).join(', ')}`
        : '');
    table.rows = [
      ...pv.types.flatMap(t => [
        [paymentTypeText(t.type), n(t.count), this.pct(t.share), ...this.statusColumns.map(st => n(this.statusOf(t, st))), this.pct(t.successRate), t.amount],
        ...t.currencies.map(c => [`   ${c.currency}`, n(c.count), `${this.pct(t.count ? (c.count / t.count) * 100 : 0)} of ${paymentTypeText(t.type)}`,
          ...this.statusColumns.map(st => n(this.statusOf(c, st))), this.pct(c.successRate), c.capturedAmount]),
      ]),
      ['All payment types', n(pv.total), '100%', ...this.statusColumns.map(st => n(this.statusOf(pv, st))), this.pct(pv.successRate), ''],
    ];
    return table;
  }

  private schemeExport(): ExportTable {
    const n = (v: number) => (v ?? 0).toLocaleString('en-US');
    const cv = this.cardView;
    const table: ExportTable = {
      title: 'Card networks & types',
      header: ['Network / card type', 'Transactions', 'Share of card transactions', ...this.statusColumns.map(st => badgeText(st)), 'Success'],
      rows: [],
    };
    if (!cv) return table;
    table.note = `${n(cv.total)} card transactions · ${this.pct(cv.successRate)} success · ${n(cv.captured)} captured`
      + (cv.types.length ? ` · ${cv.types.map(t => `${t.type} ${this.pct(t.share)}`).join(' · ')}` : '')
      + (cv.noBin ? ` · ${n(cv.noBin)} without card details (not counted)` : '');
    table.rows = [
      ...cv.schemes.flatMap(sc => [
        [sc.name, n(sc.count), this.pct(sc.share), ...this.statusColumns.map(st => n(this.statusOf(sc, st))), this.pct(sc.successRate)],
        ...sc.types.map(x => [`   ${x.type}`, n(x.count), `${this.pct(x.share)} of ${sc.name}`, ...this.statusColumns.map(st => n(this.statusOf(x, st))), this.pct(x.successRate)]),
      ]),
      ['All networks', n(cv.total), '100%', ...this.statusColumns.map(st => n(this.statusOf(cv, st))), this.pct(cv.successRate)],
    ];
    return table;
  }

  get canExport(): boolean {
    return !this.isLoading && !this.isRefreshing && !this.hasError && !!this.summary && !this.isEmpty;
  }

  // Per-section "has rows" flags, rebuilt only when a new summary arrives —
  // the template reads this on every change-detection pass.
  private exportRowsFor: any = null;
  private exportHasRows: Record<string, boolean> = {};

  /** Section export is offered only when that section has rows to export. */
  canExportSection(id: string): boolean {
    if (!this.canExport) return false;
    if (this.exportRowsFor !== this.summary) {
      this.exportRowsFor = this.summary;
      const tables = this.exportTables();
      this.exportHasRows = Object.fromEntries(Object.entries(tables).map(([k, t]) => [k, t.rows.length > 0]));
    }
    return this.exportHasRows[id] ?? false;
  }

  exportSection(id: string): void {
    const table = this.exportTables()[id];
    if (!table || !this.canExportSection(id)) return;
    const slug = table.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
    void this.downloadPdf(table.title, [table], `${slug}_${this.exportRangeSlug()}.pdf`);
  }

  /** Every section in one PDF, one table per section, in page order. */
  exportAll(): void {
    if (!this.canExport) return;
    const tables = this.exportTables();
    // Same order as the page (Insights, At a glance, Trend, …); sections with no
    // rows are left out rather than printed as empty "No data" tables.
    const order = ['sec-insights', 'sec-glance', ...this.sections.map(sec => sec.id).filter(id => id !== 'sec-insights')];
    const blocks = order.map(id => tables[id]).filter(t => t?.rows.length);
    void this.downloadPdf('Dashboard export — all sections', blocks, `dashboard_${this.exportRangeSlug()}.pdf`);
  }

  /** Header lines stating exactly what the numbers cover. */
  private exportPreamble(title: string): (string | number)[][] {
    // Only filters that are actually applied are listed — a row of "All" per
    // unused filter is noise.
    const filters: (string | number)[][] = [
      ['Merchant', this.applied.merchants.map(v => v.itemName).join(', ')],
      ['Acquirer', this.applied.acquirers.map(v => v.itemName).join(', ')],
      ...this.multiFilters.map(({ key, label }): (string | number)[] => [label, this.applied.multi[key].map(v => v.itemName).join(', ')]),
    ].filter(r => r[1]);
    return [
      [title],
      ['Date range', this.rangeLabel],
      ...(filters.length ? filters : [['Filters', 'None (all data)']]),
      ['Generated', moment().tz(this.timezone).format('D MMM YYYY HH:mm:ss') + ' IST'],
      ['Amounts', 'Major units, in each row\'s own currency (never summed across currencies)'],
      [],
    ];
  }

  private exportRangeSlug(): string {
    return `${moment(this.applied.from).format('YYYYMMDD')}-${moment(this.applied.to).format('YYYYMMDD')}`;
  }

  /** Text safe for the PDF font in use. The embedded Poppins subset draws ₹ and the dirham
   * sign itself; the built-in Helvetica fallback only has Latin-1, so there those are written
   * as ISO codes. Anything the font lacks is dropped rather than printed as garbage. */
  private pdfText(v: unknown, embedded: boolean): string {
    let out = String(v ?? '');
    if (!embedded) out = out.replace(/₹\s?/g, 'INR ').replace(/\u20C3\s?/g, 'AED ');
    const allowed = embedded
      ? /[^\u0000-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026\u20AC\u20B9\u20C3]/g
      : /[^\u0000-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D\u20AC]/g;
    return out.replace(allowed, '');
  }

  /** Embeds Poppins (Regular/Bold, with ₹ and the dirham sign added) so currency symbols
   * print as symbols. Returns false when the files can't be loaded; the PDF then falls back
   * to Helvetica with ISO codes. */
  private async registerPdfFonts(doc: any): Promise<boolean> {
    try {
      const load = async (file: string) => {
        const res = await fetch(`/assets/fonts/pdf/${file}`);
        if (!res.ok) throw new Error(file);
        const bytes = new Uint8Array(await res.arrayBuffer());
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return btoa(bin);
      };
      const [regular, bold] = await Promise.all([load('Poppins-Regular.ttf'), load('Poppins-Bold.ttf')]);
      doc.addFileToVFS('Poppins-Regular.ttf', regular);
      doc.addFileToVFS('Poppins-Bold.ttf', bold);
      doc.addFont('Poppins-Regular.ttf', 'Poppins', 'normal');
      doc.addFont('Poppins-Regular.ttf', 'Poppins', 'italic');
      doc.addFont('Poppins-Bold.ttf', 'Poppins', 'bold');
      return true;
    } catch (e) {
      console.warn('PDF fonts unavailable, using Helvetica:', e);
      return false;
    }
  }

  private async downloadPdf(
    title: string,
    tables: ExportTable[],
    fileName: string,
  ): Promise<void> {
    const { default: jsPDF } = await import('jspdf');
    const { default: autoTable } = await import('jspdf-autotable');

    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a3' });
    const margin = 10;
    const pageWidth = doc.internal.pageSize.getWidth();

    // The preamble states exactly what the numbers cover; it is drawn as a
    // borderless two-column table so long filter lists wrap instead of overflowing.
    const pageHeight = doc.internal.pageSize.getHeight();
    const embedded = await this.registerPdfFonts(doc);
    const family = embedded ? 'Poppins' : 'helvetica';
    const txt = (v: unknown) => this.pdfText(v, embedded);
    const meta = this.exportPreamble(title).slice(1).filter(r => r.length);
    doc.setFont(family, 'bold');
    doc.setFontSize(14);
    doc.text(txt(title), margin, 14);
    autoTable(doc, {
      startY: 18,
      body: meta.map(r => r.map(txt)),
      theme: 'plain',
      styles: { font: family, fontSize: 8, cellPadding: 0.6 },
      columnStyles: { 0: { fontStyle: 'bold', cellWidth: 30 }, 1: { cellWidth: pageWidth - 2 * margin - 30 } },
      margin: { left: margin, right: margin },
    });

    tables.forEach(t => {
      let y = ((doc as any).lastAutoTable?.finalY ?? 18) + 8;
      // Never strand a section title at the foot of a page, away from its table.
      if (y > pageHeight - 40) { doc.addPage(); y = 14; }
      doc.setFont(family, 'bold');
      doc.setFontSize(11);
      doc.text(txt(t.title), margin, y);
      const note = t.note ? [[{ content: txt(t.note), colSpan: t.header.length, styles: { fontStyle: 'italic' as const } }]] : [];
      autoTable(doc, {
        startY: y + 2,
        head: [t.header.map(txt)],
        body: t.rows.length
          ? [...note, ...t.rows.map(r => r.map(txt))]
          : [[{ content: 'No data', colSpan: t.header.length, styles: { halign: 'center' as const } }]],
        styles: { font: family, fontSize: 7, cellPadding: 1.2, overflow: 'linebreak' },
        headStyles: { fillColor: [89, 23, 107], textColor: 255 },
        alternateRowStyles: { fillColor: [251, 247, 252] },
        margin: { left: margin, right: margin },
        rowPageBreak: 'avoid',
      });
    });

    const pages = doc.getNumberOfPages();
    doc.setFont(family, 'normal');
    doc.setFontSize(8);
    for (let i = 1; i <= pages; i++) {
      doc.setPage(i);
      doc.text(`Page ${i} of ${pages}`, pageWidth - margin, pageHeight - 6, { align: 'right' });
    }
    doc.save(fileName);
  }

  private loadDashboard(): void {
    // Keep the current numbers on screen while refreshing; only the very
    // first load (nothing to show yet) falls back to skeletons.
    this.isLoading = !this.summary;
    this.isRefreshing = !!this.summary;
    this.hasError = false;

    // Judged before the range check below may forget the universe.
    const sendAll = this.filtersPickedInFull();
    const rangeMoved = this.forgetOptionsIfRangeMoved();
    if (rangeMoved || !this.filterOptionsLoaded) {
      this.filterOptionsLoaded = false;
      this.loadFilterOptions();
    }

    // Deep copies: pf-select pushes into the array it was bound to, so a
    // shared reference would let un-applied picks leak into the "applied"
    // snapshot (chips, exports) before Apply is clicked.
    const copy = (list: PfSelectOption[]) => (list ?? []).map(o => ({ ...o }));
    const requested = {
      from: this.fromDate, to: this.toDate, preset: this.selectedPreset,
      merchants: copy(this.selectedMerchants), acquirers: copy(this.selectedAcquirers),
      multi: {
        currencies: copy(this.selectedMulti.currencies), statuses: copy(this.selectedMulti.statuses),
        paymentTypes: copy(this.selectedMulti.paymentTypes), terminals: copy(this.selectedMulti.terminals),
      },
    };
    const body = this.summaryRequestBody(requested, sendAll);

    // Only the latest request may land: quick filter changes would otherwise
    // let a slower, older response overwrite the newer one.
    this.summarySub?.unsubscribe();
    // The auth interceptor decrypts responses through window.crypto.subtle.
    // Those promises are created by the browser rather than by the global
    // Promise zone.js patches, so the continuation resumes OUTSIDE the Angular
    // zone and no change detection is scheduled — the new numbers sat in the
    // component until an unrelated click happened to trigger a pass. Re-enter
    // the zone explicitly so applying a filter paints straight away.
    this.summarySub = this.ApiService.post(`${this.API_URL}/base/dashboard/summary`, body, undefined, 120000).subscribe({
      next: (res: any) => this.zone.run(() => this.onSummaryLoaded(res, requested)),
      error: (err: any) => this.zone.run(() => this.onSummaryFailed(err)),
    });
  }

  /** Selecting every option ("Select All") means no filter: send nothing, so
   * a long list can't hit the API's per-filter value cap. The picker keeps
   * the user's selection — clearing it made a filter vanish on Apply
   * whenever the range had only one or two values (e.g. a single acquirer
   * today), which read as the selection being dropped. */
  private allPicked(sel: PfSelectOption[], opts: PfSelectOption[]): boolean {
    return opts.length > 0 && sel.length >= opts.length && opts.every(o => sel.some(x => String(x.id) === String(o.id)));
  }

  /**
   * "Select All means no filter" is judged ONLY against a known
   * unconstrained universe (see optionUniverse).
   *
   * With no universe recorded there is nothing safe to compare against — the
   * pickers hold just the values that survived the last filter, and the
   * universe is never learned if the very first load already had filters on
   * (pick a merchant before the first Apply and no unfiltered response ever
   * happens). Falling back to the picker contents made a single selection
   * look like "everything", so the second Apply wiped it. Sending the
   * explicit values is always correct; discarding the user's filter is not.
   */
  private allPickedFor(key: FilterKey, sel: PfSelectOption[]): boolean {
    const uni = this.optionUniverse[key];
    return !!uni && this.allPicked(sel, uni);
  }

  /** Filters whose whole option list is picked, i.e. those to send as "no filter". */
  private filtersPickedInFull(): Set<FilterKey> {
    const picks: [FilterKey, PfSelectOption[]][] = [
      ['merchant', this.selectedMerchants],
      ['acquirer', this.selectedAcquirers],
      ...this.multiFilters.map(({ key }): [FilterKey, PfSelectOption[]] => [key, this.selectedMulti[key]]),
    ];
    return new Set(picks.filter(([key, sel]) => this.allPickedFor(key, sel)).map(([key]) => key));
  }

  /** The remembered values belong to a date range — a merchant that traded
   * last week need not exist this week — so forget them when the range
   * moves. Within a range the pickers only ever grow; across ranges they
   * start from what the new range actually returns. */
  private forgetOptionsIfRangeMoved(): boolean {
    const sameRange = moment(this.fromDate).isSame(this.applied.from, 'day')
      && moment(this.toDate).isSame(this.applied.to, 'day');
    if (sameRange) return false;
    this.knownOptions = {};
    this.optionUniverse = {};
    this.filterOptions = {};
    return true;
  }

  private summaryRequestBody(requested: DashboardComponent['applied'], sendAll: Set<FilterKey>) {
    const ids = (key: FilterKey, list: PfSelectOption[]) => (sendAll.has(key) ? [] : list.map(o => String(o.id)));
    return {
      merchantIds: ids('merchant', requested.merchants),
      acquirerCodes: ids('acquirer', requested.acquirers),
      fromDate: moment(requested.from).format('YYYY-MM-DD'),
      toDate: moment(requested.to).format('YYYY-MM-DD'),
      currencies: ids('currencies', requested.multi.currencies),
      statuses: ids('statuses', requested.multi.statuses),
      paymentTypes: ids('paymentTypes', requested.multi.paymentTypes),
      terminals: ids('terminals', requested.multi.terminals),
    };
  }

  private onSummaryLoaded(res: any, requested: DashboardComponent['applied']): void {
    // try/finally, because the loader must come down even if one of the
    // build steps throws. Previously a single bad row anywhere in
    // buildBarRows() skipped `isLoading = false` and the detectChanges()
    // below it, so the skeleton stayed up until an unrelated click
    // happened to trigger a change-detection pass — which then revealed
    // data that had been sitting in the component all along.
    try {
      this.summary = res?.data ?? null;
      this.applied = requested;
      this.hasLoaded = true;
      this.refreshMultiOptions();
      this.lastUpdated = this.summary?.generatedAt ? new Date(this.summary.generatedAt) : new Date();
      this.refreshPickerReferences();
      this.buildBarRows();
    } catch (e) {
      console.error('Dashboard render failed while building view rows:', e);
      this.hasError = true;
    } finally {
      this.isLoading = false;
      this.isRefreshing = false;
      this.cdr.detectChanges();
      this.observeSections();
    }
  }

  private onSummaryFailed(err: any): void {
    console.error('Error loading dashboard summary:', err);
    this.summary = null;
    this.buildBarRows();
    this.isLoading = false;
    this.isRefreshing = false;
    this.hasError = true;
    this.cdr.detectChanges();
  }

  /** Hand every picker a NEW array for [selected]. pf-select is OnPush
   * and `selected` is a plain @Input holding an array it mutates in
   * place, so on a successful Apply the reference never changed and
   * Angular had no reason to re-set the input or mark the child dirty —
   * the trigger kept whatever it had rendered, which is why the applied
   * selection could vanish from the picker. A fresh reference makes the
   * re-render unconditional. Contents are unchanged. */
  private refreshPickerReferences(): void {
    this.selectedMerchants = [...this.selectedMerchants];
    this.selectedAcquirers = [...this.selectedAcquirers];
    this.selectedMulti = this.multiFilters.reduce((acc, { key }) => {
      acc[key] = [...(this.selectedMulti[key] ?? [])];
      return acc;
    }, emptyMulti());
  }

  get isEmpty(): boolean {
    return this.hasLoaded && !this.isLoading && !this.hasError && (!this.summary || (this.summary.kpi?.total ?? 0) === 0);
  }

  // ---- Money formatting — currency ALWAYS carried alongside the value,
  // never assumed/hardcoded. Amounts from the API are in minor units. ----
  private symbolFor(currency: string): string {
    return this.currencySymbols[currency] ?? currency ?? '';
  }

  formatMoney(minorUnits: number, currency: string): string {
    const value = (minorUnits ?? 0) / 100;
    // Lakh/crore grouping (1,00,000) is only right for INR; other currencies use
    // standard thousands grouping (100,000). The ÷100 minor-unit rule matches the
    // rest of the app (Transactions page).
    const locale = (currency ?? '').toUpperCase() === 'INR' ? 'en-IN' : 'en-US';
    return `${this.symbolFor(currency)}\u00A0${value.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`.trim();
  }

  get currencies(): CurrencyRow[] {
    return this.summary?.byCurrency ?? [];
  }

  pct(value: number): string {
    return `${(value ?? 0).toFixed(0)}%`;
  }

  /** Change vs the previous period of equal length. `upIsGood` decides the tone:
   * more captured is good, more failed is bad, neutral where neither applies. */
  private kpiDelta(cur: number, prev: number, upIsGood: boolean | null): KpiDelta | undefined {
    const p = this.summary?.previousKpi;
    if (!p) { return undefined; }
    const prevLabel = `vs ${this.previousPeriodLabel(p)}`;

    if (!prev) {
      return cur ? { text: 'new', dir: 'up', tone: 'neutral', title: `${prevLabel}: 0`, rose: true } : undefined;
    }
    const change = ((cur - prev) / prev) * 100;
    const dir = this.directionOf(change, 0.5);
    const tone = this.toneOf(dir, upIsGood);

    return {
      text: `${Math.abs(change).toFixed(Math.abs(change) < 10 ? 1 : 0)}%`, dir, tone,
      title: `${prevLabel}: ${(prev ?? 0).toLocaleString('en-IN')}`,
      rose: change > 0,
    };
  }

  /** Up / down / flat, where anything within `threshold` of zero counts as flat. */
  private directionOf(change: number, threshold: number): KpiDelta['dir'] {
    if (Math.abs(change) < threshold) return 'flat';
    return change > 0 ? 'up' : 'down';
  }

  /** Whether a move is good or bad; `upIsGood === null` means it carries no judgement. */
  private toneOf(dir: KpiDelta['dir'], upIsGood: boolean | null): KpiDelta['tone'] {
    if (dir === 'flat' || upIsGood === null) return 'neutral';
    return (dir === 'up') === upIsGood ? 'good' : 'bad';
  }

  private deltaLabel(delta?: KpiDelta): string {
    if (!delta) return '';
    return delta.dir === 'flat' ? 'Flat' : delta.text;
  }

  /** Success rate moves in percentage points, not percent-of-percent. */
  private rateDelta(): KpiDelta | undefined {
    const p = this.summary?.previousKpi;
    if (!p?.total) { return undefined; }

    const rateNow = this.summary?.kpi?.successRate ?? 0;
    const ratePrev = p.successRate ?? 0;
    const ptChange = rateNow - ratePrev;
    const dir = this.directionOf(ptChange, 0.1);

    return {
      text: `${Math.abs(ptChange).toFixed(1)} pts`, dir,
      tone: this.toneOf(dir, true),
      title: `vs ${this.previousPeriodLabel(p)}: ${ratePrev.toFixed(1)}%`,
      rose: ptChange > 0,
    };
  }

  /** Payment type section. byPaymentType is one row per type+currency:
   * types are re-summed for the headline rows (counts total safely across
   * currencies), while amounts stay per currency in the expanded rows. */
  paymentView: {
    total: number;
    captured: number;
    successRate: number;
    capturedMix: { type: string; color: string; captured: number; pct: number }[];
    statusCounts: Record<string, number>;
    types: PayTypeRow[];
  } | null = null;
  expandedPayTypes = new Set<string>();

  togglePayType(type: string): void {
    const next = new Set(this.expandedPayTypes);
    if (next.has(type)) next.delete(type); else next.add(type);
    this.expandedPayTypes = next;
  }

  get allPayTypesExpanded(): boolean {
    return !!this.paymentView?.types.length && this.paymentView.types.every(t => this.expandedPayTypes.has(t.type));
  }

  toggleAllPayTypes(): void {
    this.expandedPayTypes = this.allPayTypesExpanded
      ? new Set()
      : new Set((this.paymentView?.types ?? []).map(t => t.type));
  }

  /** Merchant, Acquirer and Terminal summaries share one table: a row per
   * entity (the API rows are per entity + currency, or per terminal +
   * currency), expandable to its sub-rows. Amounts stay per currency. */
  readonly entityNoun: Record<EntityKind, string> = { merchant: 'merchant', acquirer: 'acquirer', terminal: 'merchant' };
  /** What the expandable sub-rows represent — currencies for Merchant/Acquirer,
   * terminals for the Terminal table (grouped by the merchant that runs them). */
  readonly entitySubNoun: Record<EntityKind, string> = { merchant: 'currency', acquirer: 'currency', terminal: 'terminal' };
  readonly entitySubNounPlural: Record<EntityKind, string> = { merchant: 'currencies', acquirer: 'currencies', terminal: 'terminals' };
  entityTotals: Record<EntityKind, { entities: number; total: number; captured: number; successRate: number; statusCounts: Record<string, number> }> = {
    merchant: { entities: 0, total: 0, captured: 0, successRate: 0, statusCounts: {} },
    acquirer: { entities: 0, total: 0, captured: 0, successRate: 0, statusCounts: {} },
    terminal: { entities: 0, total: 0, captured: 0, successRate: 0, statusCounts: {} },
  };
  readonly entityPagers: Record<EntityKind, TablePager<EntityRow>> = {
    merchant: this.newEntityPager(),
    acquirer: this.newEntityPager(),
    terminal: this.newEntityPager(),
  };
  /** Open rows, keyed "kind:key". */
  expandedEntities = new Set<string>();

  private newEntityPager(): TablePager<EntityRow> {
    return new TablePager<EntityRow>(6, 6,
      (r, q) => r.name.toUpperCase().includes(q) || (r.id ?? '').toUpperCase().includes(q)
        || r.currencies.some(c => c.currency.toUpperCase().includes(q)));
  }

  pagerFor(kind: EntityKind): TablePager<EntityRow> { return this.entityPagers[kind]; }
  totalsFor(kind: EntityKind) { return this.entityTotals[kind]; }
  nounFor(kind: EntityKind): string { return this.entityNoun[kind]; }
  subNounFor(kind: EntityKind): string { return this.entitySubNoun[kind]; }
  subNounPluralFor(kind: EntityKind): string { return this.entitySubNounPlural[kind]; }

  isEntityOpen(kind: EntityKind, key: string): boolean { return this.expandedEntities.has(`${kind}:${key}`); }

  // ---- Rows that open on a phone only: wider screens have a column for everything in them. ----
  readonly phone = toSignal(inject(BreakpointObserver).observe('(max-width: 767.98px)').pipe(map(state => state.matches)), { initialValue: false });
  readonly openFolds = new Set<string>();

  toggleFold(key: string): void {
    if (!this.openFolds.delete(key)) this.openFolds.add(key);
  }

  toggleEntity(kind: EntityKind, key: string): void {
    const id = `${kind}:${key}`;
    const next = new Set(this.expandedEntities);
    if (next.has(id)) next.delete(id); else next.add(id);
    this.expandedEntities = next;
  }

  allEntitiesExpanded(kind: EntityKind): boolean {
    const rows = this.pagerFor(kind).filtered;
    return rows.length > 0 && rows.every(r => this.isEntityOpen(kind, r.key));
  }

  toggleAllEntities(kind: EntityKind): void {
    const rest = [...this.expandedEntities].filter(k => !k.startsWith(`${kind}:`));
    const open = this.allEntitiesExpanded(kind) ? [] : this.pagerFor(kind).filtered.map(r => `${kind}:${r.key}`);
    this.expandedEntities = new Set([...rest, ...open]);
  }

  private buildEntityView(
    kind: EntityKind, rows: any[], keyOf: (r: any) => string, idOf: (r: any) => string | undefined, nameOf: (r: any) => string,
    /** Label for each expandable sub-row — defaults to the currency (Merchant/Acquirer);
     * Terminal passes the terminal name + currency instead. */
    subLabelOf: (r: any) => string = r => r.currency || 'N/A',
  ): void {
    const total = this.sumField(rows, 'count');
    const captured = this.sumField(rows, 'capturedCount');

    const byKey = new Map<string, any[]>();
    for (const r of rows) {
      const key = keyOf(r);
      byKey.set(key, [...(byKey.get(key) ?? []), r]);
    }
    const list: EntityRow[] = [...byKey.entries()]
      .map(([key, group]) => this.entityRow(kind, key, group, total, { idOf, nameOf, subLabelOf }))
      .sort((x, y) => y.count - x.count);

    this.entityTotals = { ...this.entityTotals, [kind]: { entities: list.length, total, captured, successRate: this.ratePct(captured, total), statusCounts: this.sumStatusCounts(rows) } };
    this.entityPagers[kind].set(list);
    this.expandedEntities = new Set([...this.expandedEntities].filter(k => !k.startsWith(`${kind}:`)));
  }

  /** Statuses present in the loaded range, in funnel order — the same set the
   * overview tiles show, reused as the columns of every breakdown table. */
  statusColumns: string[] = [];

  private buildStatusColumns(): void {
    const present = new Set<string>();
    for (const r of (this.summary?.byStatus ?? []) as { status: string }[]) present.add(String(r.status ?? 'UNKNOWN'));
    const rank = (st: string) => { const i = STATUS_ORDER.indexOf(st); return i < 0 ? STATUS_ORDER.length : i; };
    this.statusColumns = [...present].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  }

  /** Totals for the Currency and BIN tables; the others carry theirs in their own view. */
  currencyTotals: TableTotals = { count: 0, successRate: 0, statusCounts: {} };
  binTotals: TableTotals = { count: 0, successRate: 0, statusCounts: {} };

  private totalsOf(rows: any[]): TableTotals {
    const count = this.sumField(rows, 'count');
    return { count, successRate: this.ratePct(this.sumField(rows, 'capturedCount'), count), statusCounts: this.sumStatusCounts(rows) };
  }

  /** Transactions behind the failure table, every row included. */
  get failureTotal(): number { return this.sumField(this.failurePager.rows, 'count'); }

  /** Per-status counts re-summed over several breakdown rows. */
  private sumStatusCounts(rows: any[]): Record<string, number> {
    const out: Record<string, number> = {};
    for (const r of rows) for (const [st, n] of Object.entries(r.statusCounts ?? {})) out[st] = (out[st] ?? 0) + (n as number);
    return out;
  }

  /** Count for one status cell; absent means none. */
  statusOf(row: { statusCounts?: Record<string, number> }, st: string): number {
    return row.statusCounts?.[st] ?? 0;
  }

  private pendingOf(r: any): number {
    return (r.pendingCount ?? 0) + (r.inProgressCount ?? 0);
  }

  /** One entity (merchant / acquirer / terminal owner) with its per-currency sub-rows. */
  private entityRow(
    kind: EntityKind, key: string, group: any[], total: number,
    of: { idOf: (r: any) => string | undefined; nameOf: (r: any) => string; subLabelOf: (r: any) => string },
  ): EntityRow {
    const count = this.sumField(group, 'count');
    const captured = this.sumField(group, 'capturedCount');
    const failed = this.sumField(group, 'failedCount');
    const pending = group.reduce((sum, r) => sum + this.pendingOf(r), 0);
    const currencies = group.map(r => this.entitySubRow(r, of.subLabelOf)).sort((x, y) => y.count - x.count);
    return {
      key,
      id: of.idOf(group[0]),
      name: of.nameOf(group[0]),
      count, captured, failed, pending,
      statusCounts: this.sumStatusCounts(group),
      successRate: this.ratePct(captured, count),
      share: this.ratePct(count, total),
      // Amounts never add across currencies (see Payment type).
      amount: currencies.length === 1 ? currencies[0].capturedAmount : `${currencies.length} ${this.entitySubNounPlural[kind]}`,
      currencies,
    };
  }

  private entitySubRow(r: any, subLabelOf: (r: any) => string): EntityRow['currencies'][number] {
    const count = r.count ?? 0;
    const captured = r.capturedCount ?? 0;
    const failed = r.failedCount ?? 0;
    const pending = this.pendingOf(r);
    return {
      currency: subLabelOf(r),
      count, captured, failed, pending,
      statusCounts: r.statusCounts ?? {},
      successRate: this.ratePct(captured, count),
      capturedAmount: this.formatMoney(r.capturedAmount, r.currency),
    };
  }

  private buildPaymentView(): void {
    const rows: any[] = this.summary?.byPaymentType ?? [];
    const total = this.sumField(rows, 'count');
    const captured = this.sumField(rows, 'capturedCount');

    const types = [...this.groupRows(rows, r => r.type || 'Other').entries()]
      .map(([type, list]) => this.payTypeRow(type, list, total))
      .sort((x, y) => y.count - x.count);

    this.paymentView = total ? {
      total,
      captured,
      successRate: this.ratePct(captured, total),
      capturedMix: this.capturedMix(types, captured),
      statusCounts: this.sumStatusCounts(rows),
      types,
    } : null;
    this.expandedPayTypes = new Set();
  }

  private groupRows(rows: any[], keyOf: (r: any) => string): Map<string, any[]> {
    const groups = new Map<string, any[]>();
    for (const r of rows) {
      const key = keyOf(r);
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    return groups;
  }

  /** One payment type with its per-currency rows. */
  private payTypeRow(type: string, list: any[], total: number): PayTypeRow {
    const count = this.sumField(list, 'count');
    const captured = this.sumField(list, 'capturedCount');
    const failed = this.sumField(list, 'failedCount');
    const currencies = list.map(r => this.payCurrencyRow(r)).sort((x, y) => y.count - x.count);
    return {
      type, color: this.colorForMethod(type), count, captured, failed,
      statusCounts: this.sumStatusCounts(list),
      successRate: this.ratePct(captured, count),
      share: this.ratePct(count, total),
      // Amounts never add across currencies: one currency shows its amount,
      // several say so and the expanded rows carry each one.
      amount: currencies.length === 1 ? currencies[0].capturedAmount : `${currencies.length} currencies`,
      currencies,
    };
  }

  private payCurrencyRow(r: any): PayTypeRow['currencies'][number] {
    const count = r.count ?? 0;
    const captured = r.capturedCount ?? 0;
    const failed = r.failedCount ?? 0;
    return {
      currency: r.currency || 'N/A',
      count, captured, failed,
      statusCounts: r.statusCounts ?? {},
      successRate: this.ratePct(captured, count),
      capturedAmount: this.formatMoney(r.capturedAmount, r.currency),
    };
  }

  /** Each payment type's share of all captured payments, biggest first. */
  private capturedMix(types: PayTypeRow[], captured: number): { type: string; color: string; captured: number; pct: number }[] {
    return types
      .filter(t => t.captured > 0)
      .sort((x, y) => y.captured - x.captured)
      .map(t => ({ type: t.type, color: t.color, captured: t.captured, pct: this.ratePct(t.captured, captured) }));
  }

  /** Distinct entity counts from the API ("132 merchants"), used in section
   * subtitles so users know how much sits behind the top rows shown. */
  get counts(): Record<string, number> {
    return this.summary?.counts ?? {};
  }

  /** At-a-glance strip — every headline figure on ONE line, in funnel order.
   *
   * Counts only, which are safe to total across currencies (amounts never are;
   * those stay in Currency summary). The first two are in the
   * export, the rest are the status list.
   * `upIsGood` decides the delta tone: more captured is good, more failed is
   * bad, the in-flight and abandoned states are neutral. */
  get glance(): {
    label: string; value: string; full: string;
    tone?: 'good' | 'bad'; help?: string; delta?: KpiDelta;
    /** Set on the per-status items only. */
    status?: string; count?: number;
  }[] {
    const k = this.summary?.kpi ?? {};
    const p = this.summary?.previousKpi;

    const item = (
      label: string, cur: number, prev: number, upIsGood: boolean | null,
      extra?: { tone?: 'good' | 'bad'; status?: string; count?: number },
    ) => ({
      label, value: this.compactCount(cur), full: (cur ?? 0).toLocaleString('en-IN'),
      delta: this.kpiDelta(cur ?? 0, prev ?? 0, upIsGood),
      ...extra,
    });

    const rateNow = k.successRate ?? 0;

    // One tile per status exactly as stored on the orders (CAPTURED, FAIL,
    // INPROGRESS ...), counted across currencies — no grouped or catch-all
    // "Other" tile, so every label and count can be checked against the DB.
    const perStatus = new Map<string, number>();
    for (const r of (this.summary?.byStatus ?? []) as { status: string; count: number }[]) {
      const st = String(r.status ?? 'UNKNOWN');
      perStatus.set(st, (perStatus.get(st) ?? 0) + (r.count ?? 0));
    }
    const rank = (st: string) => { const i = STATUS_ORDER.indexOf(st); return i < 0 ? STATUS_ORDER.length : i; };
    const statusTiles = [...perStatus.entries()]
      .sort((x, y) => rank(x[0]) - rank(y[0]) || y[1] - x[1])
      .map(([st, count]) => st === 'CAPTURED'
        ? item(st, count, p?.captured, true, { tone: 'good', status: st, count })
        : item(st, count, 0, null, { tone: FAIL_STATUSES.has(st) ? 'bad' : undefined, status: st, count }));

    return this.withKpiHelp([
      item('Transactions', k.total, p?.total, null),
      {
        label: 'Success rate', value: this.pct(rateNow), full: `${rateNow.toFixed(2)}%`,
        tone: 'good' as const, delta: this.rateDelta(),
      },
      ...statusTiles,
    ]);
  }

  /** The six cells at the top. Rebuilt per response, so that the charts are not redrawn on every check. */
  figures: DashboardFigures | null = null;

  private buildFigures(): void {
    this.figures = this.summary && buildFigures({
      kpi: this.summary.kpi ?? {},
      previous: this.summary.previousKpi,
      before: this.beforeWords(this.summary.previousKpi),
      points: this.trendPoints,
      granularity: this.trendGranularity,
      reasons: this.failurePager.rows,
      methods: this.paymentView?.types ?? [],
      currencies: [...this.currencies].sort((a, b) => b.count - a.count).map(c => ({
        currency: c.currency || 'N/A',
        captured: this.formatMoney(c.capturedAmount, c.currency),
        attempted: this.formatMoney(c.amount, c.currency),
        rate: this.ratePct(c.capturedAmount ?? 0, c.amount ?? 0),
      })),
    });
  }

  /** The previous period inside a sentence: "yesterday", "the day before", "the 7 days before". */
  private beforeWords(p?: { fromDate: string; toDate: string; partial?: boolean }): string {
    if (!p) return '';
    const day = (at: string) => moment(at).tz(this.timezone).startOf('day');
    const days = Math.round(day(p.toDate).diff(day(p.fromDate), 'days', true)) + 1;
    if (days > 1) return `the ${days} days before`;
    return p.partial ? 'yesterday' : 'the day before';
  }

  /** "+2.4%", "-0.7 pts", "No change", "new" */
  signedDelta(d: KpiDelta): string {
    if (d.text === 'new') return d.text;
    // The previous figure stands beside it, so even a small move is shown, down to 0.1.
    if (!/[1-9]/.test(d.text)) return 'No change';
    return (d.rose ? '+' : '\u2212') + d.text;
  }

  /** Every status as a share of all transactions, in funnel order. Only CAPTURED is compared with
   * the previous period: `glance` has no previous count for the others. */
  get statusRows(): { status: string; label: string; count: number; share: number; color: string; bad: boolean; delta?: KpiDelta }[] {
    const total = this.summary?.kpi?.total ?? 0;
    return this.glance.filter(g => g.status).map(g => ({
      status: g.status!, label: badgeText(g.status), count: g.count ?? 0, share: this.ratePct(g.count ?? 0, total),
      color: trendStatusColor(g.status!), bad: g.tone === 'bad', delta: g.status === 'CAPTURED' ? g.delta : undefined,
    }));
  }

  get comparisonLabel(): string {
    const p = this.summary?.previousKpi;
    return p?.total ? this.previousPeriodLabel(p) : '';
  }

  /** The insights with a card, and those that neither a card nor a figure at the top shows. Set with `insights`. */
  attention: (Insight & { card: InsightCard })[] = [];
  notable: Insight[] = [];
  /** The same four strips while the first answer is on its way. */
  readonly loadingCards: Pick<InsightCard, 'title' | 'tone' | 'icon'>[] = [
    { title: 'Top failure', tone: 'warning', icon: 'warning' },
    { title: 'Weakest acquirer', tone: 'light', icon: 'bank' },
    { title: 'Customers to win back', tone: 'strong', icon: 'user' },
    { title: 'No reason recorded', tone: 'neutral', icon: 'scheduler' },
  ];

  private splitInsights(): void {
    this.attention = this.insights.filter((i): i is Insight & { card: InsightCard } => !!i.card)
      .sort((a, b) => a.card.order - b.card.order).slice(0, ATTENTION_CARDS);
    this.notable = this.insights.filter(i => !i.inFigures && !this.attention.some(a => a === i));
  }

  /** "132 merchants, ranked by payments. Open a row for its currencies." */
  entityHint(kind: EntityKind): string {
    const count = this.counts[`${kind}s`];
    if (this.isLoading || !count) return '';
    return `${count.toLocaleString('en-US')} ${kind}${count === 1 ? '' : 's'}, ranked by payments. Open a row for its ${this.subNounPluralFor(kind)}.`;
  }

  /** "6 ways to pay" */
  get paymentHint(): string {
    const n = this.isLoading ? 0 : this.paymentView?.types.length;
    return n ? `${n} ${n === 1 ? 'way' : 'ways'} to pay, ranked by payments` : '';
  }

  readonly inPayments = inPayments;
  readonly statusLabel = badgeText;
  readonly payTypeLabel = paymentTypeText;
  isFailStatus(st: string): boolean { return FAIL_STATUSES.has(st); }

  private withKpiHelp<T extends { label: string }>(items: T[]): (T & { help?: string })[] {
    return items.map(i => ({ ...i, help: this.kpiHelp[i.label] }));
  }

  /** "21 Sep, until 18:10" / "9 Sep – 15 Sep, until 18:10" / "30 Aug – 4 Sep".
   * When the range includes today the API cuts both periods at the current
   * time of day, so the label says so — the comparison is like-for-like. */
  previousPeriodLabel(p: any): string {
    const from = moment(p.fromDate).tz(this.timezone);
    const to = moment(p.toDate).tz(this.timezone);
    const days = from.isSame(to, 'day') ? from.format('D MMM') : `${from.format('D MMM')} – ${to.format('D MMM')}`;
    return p.partial ? `${days}, until ${to.format('HH:mm')}` : days;
  }

  /** Words for the comparison in sentences ("the same time yesterday", …). */
  private comparisonPhrase(p: any): string {
    if (!p?.partial) return 'the previous period';
    const one = moment(p.fromDate).tz(this.timezone).isSame(moment(p.toDate).tz(this.timezone), 'day');
    return one ? `the same time yesterday (until ${moment(p.toDate).tz(this.timezone).format('HH:mm')})`
      : `the same point in the previous period (${this.previousPeriodLabel(p)})`;
  }

  /** 1,284 / 12.9K / 4.2M — full value stays in the tooltip. */
  private compactCount(n: number): string {
    const v = n ?? 0;
    if (v >= 10_000_000) return `${(v / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
    if (v >= 100_000) return `${(v / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
    return v.toLocaleString('en-IN');
  }

  /** How much the selected range covers — distinct entities behind the lists. */
  get coverage(): { label: string; value: string }[] {
    const c = this.counts;
    const n = (v: number) => (v ?? 0).toLocaleString('en-IN');
    return [
      { label: 'Currencies', value: n(this.currencies.length) },
      { label: 'Merchants', value: n(c['merchants']) },
      { label: 'Acquirers', value: n(c['acquirers']) },
      { label: 'Terminals', value: n(c['terminals']) },
      { label: 'Payment types', value: n(c['paymentTypes']) },
      { label: 'Card BINs', value: n(c['cardBins']) },
    ];
  }

  /** "3 currencies", "1 currency", "8 card BINs". */
  coverageNoun(c: { label: string; value: string }): string {
    if (c.label === 'Payment types') return c.value === '1' ? 'way to pay' : 'ways to pay';
    const noun = c.label.charAt(0).toLowerCase() + c.label.slice(1);
    return c.value === '1' ? noun.replace(/ies$/, 'y').replace(/s$/, '') : noun;
  }

  // ---- Currency summary table — ALL currencies visible at once as rows in
  // one compact table (never blended into a single figure), replacing what
  // used to be a repeated block of 4 cards per currency plus a separate
  // "Currency Overview" tile grid showing overlapping numbers.
  currencySummaryRows: ReturnType<DashboardComponent['computeCurrencySummaryRows']> = [];
  currencySearch = '';
  readonly PAYMENT_LIMIT = 6;
  readonly CURRENCY_LIMIT = 6;
  readonly CURRENCY_PAGE = 6;
  currencyShown = 6;

  get filteredCurrencyRows() {
    const q = this.currencySearch.trim().toUpperCase();
    return q ? this.currencySummaryRows.filter(c => c.currency.toUpperCase().includes(q)) : this.currencySummaryRows;
  }

  private get currencyVisibleCount(): number {
    return this.currencySearch.trim() ? Math.max(this.currencyShown, this.CURRENCY_PAGE) : this.currencyShown;
  }

  get visibleCurrencyRows() {
    return this.filteredCurrencyRows.slice(0, this.currencyVisibleCount);
  }

  get currencyHiddenCount(): number {
    return Math.max(this.filteredCurrencyRows.length - this.currencyVisibleCount, 0);
  }

  onCurrencySearch(value: string): void { this.currencySearch = value; }
  showMoreCurrencies(): void { this.currencyShown = this.currencyVisibleCount + this.CURRENCY_PAGE; }
  showAllCurrencies(): void { this.currencyShown = this.filteredCurrencyRows.length; }
  collapseCurrencies(): void { this.currencyShown = this.CURRENCY_LIMIT; }

  computeCurrencySummaryRows(): {
    currency: string;
    transactions: string;
    attemptedVolume: string;
    captured: string;
    capturedVolume: string;
    successRate: string;
    rate: number;
    successGood: boolean;
    failed: string;
    failedAmount: string;
    statusCounts: Record<string, number>;
    refundCount: string;
    refunds: string;
    avgTicket: string;
  }[] {
    const n = (v: number | undefined) => (v ?? 0).toLocaleString('en-IN');
    return this.currencies.map(c => {
      const rate = c.count ? (c.capturedCount / c.count) * 100 : 0;
      return {
        currency: c.currency,
        transactions: n(c.count),
        attemptedVolume: this.formatMoney(c.amount, c.currency),
        captured: n(c.capturedCount),
        capturedVolume: this.formatMoney(c.capturedAmount, c.currency),
        successRate: this.pct(rate),
        rate,
        successGood: rate >= 70,
        failed: n(c.failedCount),
        failedAmount: this.formatMoney(c.failedAmount, c.currency),
        statusCounts: c.statusCounts ?? {},
        refundCount: n(c.refundedCount),
        // Actual refunded value (covers partial refunds); older API builds only send refundedAmount.
        refunds: this.formatMoney(c.refundedValue ?? c.refundedAmount, c.currency),
        avgTicket: this.formatMoney(c.capturedCount ? c.capturedAmount / c.capturedCount : 0, c.currency),
      };
    });
  }

  // Bar-list rows are built once per API response, not via getters: the
  // bar-list's "Show all" state resets whenever its `rows` input changes
  // reference, so a getter returning a fresh array on every change-detection
  // pass would collapse the list immediately after each click.
  trendPoints: TrendPoint[] = [];
  trendGranularity: 'hour' | 'day' = 'day';

  private buildBarRows(): void {
    this.failurePager.set(this.failureReasonRows());
    this.buildCardView();
    this.currencySummaryRows = this.computeCurrencySummaryRows();
    this.currencyTotals = this.totalsOf(this.currencies);
    this.binTotals = this.totalsOf(this.summary?.byCardBin ?? []);
    this.currencySearch = '';
    this.currencyShown = this.CURRENCY_LIMIT;
    this.buildStatusColumns();
    this.buildTrend();
    this.buildPaymentView();
    this.buildFigures();
    this.buildEntityViews();
    this.buildNewSections();
    this.buildInsights();
  }

  private buildTrend(): void {
    const trend = this.summary?.trend;
    this.trendPoints = this.fillTrendGaps(trend?.points ?? [], trend?.granularity);
    this.trendGranularity = trend?.granularity === 'hour' ? 'hour' : 'day';
  }

  private buildEntityViews(): void {
    const merchantId = (r: any) => (r.merchantId ? String(r.merchantId) : undefined);
    this.buildEntityView('merchant', this.summary?.byMerchant ?? [],
      r => String(r.merchantId ?? r.name ?? 'N/A'), merchantId, r => r.name || 'N/A');
    this.buildEntityView('acquirer', this.summary?.byAcquirer ?? [],
      r => String(r.label ?? r.name ?? 'N/A'), r => r.label || undefined, r => r.name || r.code || 'N/A');
    // Terminal rows are grouped by the merchant that runs them (a merchant
    // commonly has more than one terminal); the sub-rows are terminal+currency.
    this.buildEntityView('terminal', this.summary?.byTerminal ?? [],
      r => String(r.merchantId ?? r.merchantName ?? 'N/A'), merchantId, r => r.merchantName || 'N/A',
      r => `${r.name || 'Default'} · ${r.currency || 'N/A'}`);
  }

  /* ---- Payment-method colours: FIXED per method name ----
     A method's colour is a property of the method, not of the data around it.
     Earlier versions derived it from position — first-seen order, then sorted
     order — and both moved: adding a method, or changing the range so one
     dropped out, re-coloured everything after it. These are constants, so CARD
     is this purple in every range and in every section. Green and amber are left out: they mean
     success and failure.

     Keys are normalised (upper-case, whitespace collapsed), so "Points + CARD",
     "POINTS + CARD" and "points  +  card" are one entry. The palest tones are for
     the catch-alls, and the fallback ramp excludes them so an unrecognised
     method is never mistaken for "unspecified". */
  private readonly METHOD_COLORS: Record<string, string> = {
    // Cards
    'CARD': '--pf-chart-1',
    'CARDS': '--pf-chart-1',
    'CREDIT_CARD': '--pf-chart-1',
    'CREDIT': '--pf-chart-1',
    'DEBIT_CARD': '--pf-chart-3',
    'DEBIT': '--pf-chart-3',
    // Loyalty
    'POINTS': '--pf-chart-4',
    'POINTS + CARD': '--pf-chart-previous',
    'POINT_TO_POINT': '--pf-chart-4',
    // Instalments and alternatives
    'EMI': '--pf-chart-5',
    'UPI': '--pf-chart-2',
    'NETBANKING': '--pf-mauve',
    'WALLET': '--pf-slate',
    'APPLEPAY': '--pf-chart-6',
    'CASH': '--pf-slate-light',
    // Catch-alls are the palest: these are absences, not methods
    'OTHER': '--pf-line-strong',
    'UNKNOWN': '--pf-line',
    'UNSPECIFIED': '--pf-line',
    'DROPPED': '--pf-line',
    'N/A': '--pf-line',
  };

  /** For method names not in the table. The colour comes from the name itself, so an
   * unlisted method is still stable forever rather than stable per response. */
  private readonly METHOD_FALLBACK_RAMP = ['--pf-line-heavy', '--pf-chart-6', '--pf-slate', '--pf-mauve', '--pf-slate-light'];

  private methodKey(type: string): string {
    return String(type ?? '').trim().replace(/\s+/g, ' ').toUpperCase() || 'OTHER';
  }

  /** Pure function of the method name — no state, safe to call during render. */
  private colorForMethod(type: string): string {
    const key = this.methodKey(type);
    const fixed = this.METHOD_COLORS[key];
    if (fixed) { return `var(${fixed})`; }

    // FNV-1a: same name always lands on the same hue.
    let h = 2166136261;
    for (let i = 0; i < key.length; i++) {
      h ^= key.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return `var(${this.METHOD_FALLBACK_RAMP[(h >>> 0) % this.METHOD_FALLBACK_RAMP.length]})`;
  }

  // ---- New sections built from data not shown anywhere else on the page ----
  customersWithoutEmail = 0;
  /** Customer section view model. Outcome segments partition the customers:
   * each is counted once, by the best thing that happened to them. */
  customerView: {
    total: number;
    kpis: { label: string; value: string; sub: string; tone?: 'good' | 'bad' }[];
    tiles: PfMetricTile[];
    outcomes: { label: string; detail: string; count: number; pct: number; color: string }[];
    bands: { label: string; count: number; pct: number }[];
    maxPerCustomer: number;
  } | null = null;
  readonly failurePager = new TablePager<FailureRow>(6, 6,
    (r, q) => [r.reason, r.where, r.currency].some(v => v.toUpperCase().includes(q)));

  private buildNewSections(): void {
    // Customer behaviour (aggregate counts only)
    const cu = this.summary?.customers ?? {};
    this.customersWithoutEmail = cu.withoutEmail ?? 0;
    this.customerView = this.buildCustomerView(cu);
  }

  private buildCustomerView(cu: any): DashboardComponent['customerView'] {
    const total = cu.customers ?? 0;
    if (!total) return null;
    const share = (v: number) => this.ratePct(v, total);
    const paying = cu.payingCustomers ?? 0;
    const recovered = cu.failedThenPaid ?? 0;
    const lost = cu.onlyFailed ?? 0;
    const kpis = this.customerKpis(cu, total);
    return {
      total,
      kpis,
      tiles: kpis.map(k => ({ id: k.label, label: k.label, value: k.value, note: inPayments(k.sub) })),
      outcomes: [
        { label: 'Paid first time', detail: 'Captured, never failed', count: paying - recovered, color: 'var(--pf-chart-1)' },
        { label: 'Paid after a failed attempt', detail: 'Failed at least once, then captured', count: recovered, color: 'var(--pf-chart-2)' },
        { label: 'Only failed attempts', detail: 'Tried but never paid — likely lost', count: lost, color: 'var(--pf-chart-failed)' },
        { label: 'No final result', detail: 'Only created, pending or cancelled', count: Math.max(0, total - paying - lost), color: 'var(--pf-line-strong)' },
      ].map(o => ({ ...o, pct: share(o.count) })),
      bands: [
        { label: '1 transaction', count: cu.band1 ?? 0 },
        { label: '2–3 transactions', count: cu.band2to3 ?? 0 },
        { label: '4–9 transactions', count: cu.band4to9 ?? 0 },
        { label: '10+ transactions', count: cu.band10plus ?? 0 },
      ].map(b => ({ ...b, pct: share(b.count) })),
      maxPerCustomer: cu.maxPerCustomer ?? 0,
    };
  }

  private customerKpis(cu: any, total: number): NonNullable<DashboardComponent['customerView']>['kpis'] {
    const n = (v: number) => (v ?? 0).toLocaleString('en-IN');
    const pctOf = (v: number, of: number) => this.pct(of ? (v / of) * 100 : 0);
    const paying = cu.payingCustomers ?? 0;
    const recovered = cu.failedThenPaid ?? 0;
    const lost = cu.onlyFailed ?? 0;
    const hitFailure = cu.withFailure ?? 0;
    const recoveryTone = recovered >= lost ? 'good' : 'bad';
    return [
      { label: 'Unique customers', value: n(total),
        sub: `${(cu.transactions / total).toFixed(1)} transactions each on average` },
      { label: 'Paid successfully', value: pctOf(paying, total), tone: 'good',
        sub: `${n(paying)} customers had at least one captured payment` },
      { label: 'Came back', value: pctOf(cu.repeat, total),
        sub: `${n(cu.repeat)} customers made more than one transaction` },
      hitFailure
        ? { label: 'Recovered after a failure', value: pctOf(recovered, hitFailure), tone: recoveryTone,
            sub: `${n(recovered)} of ${n(hitFailure)} customers who hit a failure still paid` }
        : { label: 'Recovered after a failure', value: '—', tone: undefined,
            sub: 'No customer hit a failure' },
    ];
  }

  // ---- Key insights: plain-language highlights computed from the data
  // already loaded — what a user should look at first. Each has an icon and
  // wording that carries the meaning (never colour alone) and links to the
  // section that holds the detail. ----
  insights: Insight[] = [];
  /** Set by the Busiest hour/day insight so the chart spotlights that bucket. */
  trendFocus: { bucket: string } | null = null;

  private buildInsights(): void {
    const sm = this.summary;
    this.insights = !sm?.kpi?.total ? [] : [
      ...this.comparisonInsights(sm),
      ...this.failureInsights(sm),
      ...this.weakestInsights(sm),
      ...this.peakInsights(sm),
      ...this.customerInsights(sm),
    ];
    this.splitInsights();
  }

  private formatCount(v: number): string {
    return (v ?? 0).toLocaleString('en-IN');
  }

  /** 1. Success rate and volume vs the previous period. */
  private comparisonInsights(sm: any): Insight[] {
    const k = sm.kpi;
    const p = sm.previousKpi;
    if (!p) return [];
    if (!p.total) {
      return [{ tone: 'info', icon: 'info', title: 'No previous-period data',
        detail: 'Nothing was recorded in the period before this one, so there is no comparison.', section: 'sec-glance' }];
    }
    const phrase = this.comparisonPhrase(p);
    const out: Insight[] = [];

    const diff = (k.successRate ?? 0) - (p.successRate ?? 0);
    if (Math.abs(diff) >= 1) {
      const up = diff > 0;
      out.push({
        tone: up ? 'good' : 'bad',
        icon: up ? 'arrow-up' : 'arrow-down',
        title: `Success rate ${up ? 'up' : 'down'} ${Math.abs(diff).toFixed(1)} pts`,
        detail: `${this.pct(k.successRate)} now vs ${this.pct(p.successRate)} at ${phrase}.`,
        section: 'sec-glance', inFigures: true,
      });
    }

    const volChange = ((k.total - p.total) / p.total) * 100;
    if (Math.abs(volChange) >= 10) {
      out.push({
        tone: 'info', icon: 'trend',
        title: `Volume ${volChange > 0 ? 'up' : 'down'} ${Math.abs(volChange).toFixed(0)}%`,
        detail: `${this.formatCount(k.total)} transactions vs ${this.formatCount(p.total)} at ${phrase}.`,
        section: 'sec-glance', inFigures: true,
      });
    }
    return out;
  }

  /** 2. Most common failure reason, and failures that carry no reason at all. */
  private failureInsights(sm: any): Insight[] {
    return [this.topFailureInsight(sm.byFailureReason ?? []), this.unexplainedFailureInsight(sm)]
      .filter((i): i is Insight => !!i);
  }

  private topFailureInsight(reasons: any[]): Insight | null {
    if (!reasons.length) return null;
    const byMsg = new Map<string, number>();
    for (const r of reasons) {
      const msg = r.message || 'Unknown';
      byMsg.set(msg, (byMsg.get(msg) ?? 0) + (r.count ?? 0));
    }
    const [msg, cnt] = [...byMsg.entries()].sort((a, b) => b[1] - a[1])[0];
    const share = this.ratePct(cnt, this.sumField(reasons, 'count'));
    return {
      tone: 'bad', icon: 'error',
      title: 'Most common failure',
      detail: `"${msg}" — ${this.formatCount(cnt)} transactions (${this.pct(share)} of all recorded failure reasons).`,
      section: 'sec-failure',
      search: msg,
      card: { order: 1, tone: 'warning', icon: 'warning', title: 'Top failure', value: this.counted(cnt, 'payment'), action: 'See failure',
        sentence: `${msg.replace(/[.\s]+$/, '')}. That is ${this.pct(share)} of all recorded reasons.` },
    };
  }

  private unexplainedFailureInsight(sm: any): Insight | null {
    const unexplained = this.sumField(sm.failedWithoutReason ?? [], 'count');
    if (unexplained <= 0) return null;
    return {
      tone: 'warn', icon: 'help',
      title: `${this.formatCount(unexplained)} failures have no reason recorded`,
      detail: `${this.pct(this.ratePct(unexplained, sm.kpi.failed))} of failed transactions carry no failure reason — listed as "No reason recorded" under Failure reasons.`,
      section: 'sec-failure',
      search: NO_REASON_LABEL,
      card: { order: 4, tone: 'neutral', icon: 'scheduler', title: 'No reason recorded', value: this.counted(unexplained, 'failure'), action: 'See failures',
        sentence: `${this.pct(this.ratePct(unexplained, sm.kpi.failed))} of failed payments came without a reason.` },
    };
  }

  /** 3. Weakest merchant / acquirer with meaningful volume (ignore tiny samples). */
  private weakestInsights(sm: any): Insight[] {
    const minVolume = Math.max(20, Math.round(sm.kpi.total * 0.01));
    const weakest = (rows: any[]) => rows
      .filter(r => (r.count ?? 0) >= minVolume)
      .sort((a, b) => (a.successRate ?? 0) - (b.successRate ?? 0) || b.count - a.count)[0];
    const out: Insight[] = [];

    const wm = weakest(sm.byMerchant ?? []);
    if (wm && wm.successRate < 70) {
      out.push({
        tone: 'warn', icon: 'merchant',
        title: 'Lowest-performing merchant',
        detail: `${wm.name || 'N/A'} (${wm.currency}) — ${this.pct(wm.successRate)} success on ${this.formatCount(wm.count)} transactions, ${this.formatCount(wm.failedCount)} failed.`,
        section: 'sec-merchant',
        card: { order: 5, tone: 'light', icon: 'merchant', title: 'Weakest merchant', value: `${this.pct(wm.successRate)} captured`, action: 'See merchants',
          sentence: this.weakestSentence(wm, 'merchant', sm.byMerchant, minVolume) },
      });
    }
    const wa = weakest(sm.byAcquirer ?? []);
    if (wa && wa.successRate < 70) {
      out.push({
        tone: 'warn', icon: 'bank',
        title: 'Lowest-performing acquirer',
        detail: `${wa.name || wa.code || 'N/A'} (${wa.currency}) — ${this.pct(wa.successRate)} success on ${this.formatCount(wa.count)} transactions.`,
        section: 'sec-acquirer',
        card: { order: 2, tone: 'light', icon: 'bank', title: 'Weakest acquirer', value: `${this.pct(wa.successRate)} captured`, action: 'See acquirers',
          sentence: this.weakestSentence(wa, 'acquirer', sm.byAcquirer, minVolume) },
      });
    }
    return out;
  }

  /** The rate is per currency, and small samples are left out: that is what "larger" stands for. */
  private weakestSentence(row: WeakRow, noun: string, rows: WeakRow[], minVolume: number): string {
    const alone = rows.filter(r => (r.count ?? 0) >= minVolume).length === 1;
    return `${row.name || row.code || 'N/A'} (${row.currency}), on ${this.formatCount(row.count ?? 0)} payments. `
      + (alone ? `No other ${noun} has enough payments to compare.` : 'Lowest of the larger ones.');
  }

  /** "52 payments", "1 failure" */
  private counted(n: number, noun: string): string {
    return `${this.formatCount(n)} ${noun}${n === 1 ? '' : 's'}`;
  }

  /** 4. Busiest hour / day. */
  private peakInsights(sm: any): Insight[] {
    const points: TrendPoint[] = sm.trend?.points ?? [];
    if (points.length <= 1) return [];
    const hourly = sm.trend?.granularity === 'hour';
    const peak = points.reduce((best, pt) => (pt.count > best.count ? pt : best), points[0]);
    return [{
      tone: 'info', icon: 'scheduler',
      title: `Busiest ${hourly ? 'hour' : 'day'}: ${this.peakLabel(peak.bucket, hourly)}`,
      detail: `${this.formatCount(peak.count)} transactions, ${this.pct(this.ratePct(peak.capturedCount, peak.count))} success.`,
      section: 'sec-trend', focus: peak.bucket, inFigures: true,
    }];
  }

  private peakLabel(bucket: string, hourly: boolean): string {
    if (!hourly) return moment(bucket, 'YYYY-MM-DD').format('D MMM');
    const nextHour = String((Number(bucket.slice(11, 13)) + 1) % 24).padStart(2, '0');
    return `${bucket.slice(11, 16)}–${nextHour}:00`;
  }

  private customerInsights(sm: any): Insight[] {
    const cu = sm.customers ?? {};
    if (!cu.onlyFailed) return [];
    return [{
      tone: 'bad', icon: 'user',
      title: `${this.formatCount(cu.onlyFailed)} customers only had failed attempts`,
      detail: `They tried to pay but never succeeded in this period (${this.pct(this.ratePct(cu.onlyFailed, cu.withFailure))} of customers who hit a failure).`,
      section: 'sec-customers',
      card: { order: 3, tone: 'strong', icon: 'user', title: 'Customers to win back', value: this.counted(cu.onlyFailed, 'customer'), action: 'See customers',
        sentence: `They tried but never paid: ${this.pct(this.ratePct(cu.onlyFailed, cu.withFailure))} of the customers with a failure.` },
    }];
  }

  /** The API only returns buckets that had transactions; a chart with evenly
   * spaced bars would then silently skip quiet hours/days. Fill every bucket
   * in the loaded range (up to now, for ranges that include today) with zeros. */
  private fillTrendGaps(points: TrendPoint[], granularity: string | undefined): TrendPoint[] {
    const f = this.summary?.filters;
    if (!f?.fromDate || !f?.toDate) return points;
    const hourly = granularity === 'hour';
    const unit = hourly ? 'hour' : 'day';
    const fmt = hourly ? 'YYYY-MM-DD HH:00' : 'YYYY-MM-DD';
    const nowIst = moment().tz(this.timezone);
    const start = moment(f.fromDate).tz(this.timezone).startOf(unit);
    const endRaw = moment(f.toDate).tz(this.timezone);
    const end = (endRaw.isAfter(nowIst) ? nowIst : endRaw).startOf(unit);
    const byBucket = new Map(points.map(p => [p.bucket, p]));
    const out: TrendPoint[] = [];
    // Hard stop keeps a pathological range from building a huge array.
    for (let m = start.clone(); !m.isAfter(end) && out.length < 1500; m.add(1, unit)) {
      const key = m.format(fmt);
      out.push(byBucket.get(key) ?? { bucket: key, count: 0, capturedCount: 0, failedCount: 0 });
    }
    // Keep anything the fill didn't cover (e.g. a clock-skewed future bucket).
    points.forEach(p => { if (!out.some(o => o.bucket === p.bucket)) out.push(p); });
    return out.sort((a, b) => a.bucket.localeCompare(b.bucket));
  }

  /** Card scheme × card type — counts only, since one scheme spans many currencies. */
  // ---- Cards section view model ----
  cardView: {
    total: number;
    captured: number;
    failed: number;
    successRate: number;
    noBin: number;
    statusCounts: Record<string, number>;
    schemes: CardSchemeTile[];
    types: { type: string; count: number; share: number; successRate: number }[];
  } | null = null;
  /** Networks whose card-type rows are shown in the Cards table. */
  expandedSchemes = new Set<string>();

  get allSchemesExpanded(): boolean {
    return !!this.cardView?.schemes.length && this.cardView.schemes.every(s => this.expandedSchemes.has(s.name));
  }

  toggleScheme(name: string): void {
    const next = new Set(this.expandedSchemes);
    if (next.has(name)) next.delete(name); else next.add(name);
    this.expandedSchemes = next;
  }

  toggleAllSchemes(): void {
    this.expandedSchemes = this.allSchemesExpanded
      ? new Set()
      : new Set((this.cardView?.schemes ?? []).map(s => s.name));
  }

  binRows: {
    bin: string; issuer: string; scheme: string; cardType: string; currency: string;
    count: number; captured: number; failed: number; statusCounts: Record<string, number>; successRate: number; amount: string;
  }[] = [];
  binSearch = '';
  /** BINs in the table below, counted once however many network / type / currency rows each has. */
  get distinctBinCount(): number { return new Set(this.binRows.map(r => r.bin)).size; }
  readonly BIN_LIMIT = 6;
  readonly BIN_PAGE = 6;
  binShown = 6;

  get filteredBinRows() {
    const q = this.binSearch.trim().toUpperCase();
    return q
      ? this.binRows.filter(r => [r.bin, r.issuer, r.scheme, r.cardType, r.currency].some(v => v.toUpperCase().includes(q)))
      : this.binRows;
  }
  private get binVisibleCount(): number {
    return this.binSearch.trim() ? Math.max(this.binShown, this.BIN_PAGE) : this.binShown;
  }
  get visibleBinRows() { return this.filteredBinRows.slice(0, this.binVisibleCount); }
  get binHiddenCount(): number { return Math.max(this.filteredBinRows.length - this.binVisibleCount, 0); }
  onBinSearch(value: string): void { this.binSearch = value; }
  showMoreBins(): void { this.binShown = this.binVisibleCount + this.BIN_PAGE; }
  showAllBins(): void { this.binShown = this.filteredBinRows.length; }
  collapseBins(): void { this.binShown = this.BIN_LIMIT; }

  private sumField(rows: any[], field: string): number {
    return rows.reduce((sum, r) => sum + (r[field] ?? 0), 0);
  }

  private ratePct(part: number, whole: number): number {
    return whole ? (part / whole) * 100 : 0;
  }

  /** One tile per scheme, each with its card-type split; both sorted by volume. */
  private foldSchemes(rows: any[], total: number): CardSchemeTile[] {
    const schemes = new Map<string, CardSchemeTile>();
    for (const r of rows) {
      const name = r.scheme || 'Unknown';
      const t: CardSchemeTile = schemes.get(name) ?? { name, count: 0, captured: 0, failed: 0, statusCounts: {}, share: 0, successRate: 0, types: [] };
      t.count += r.count ?? 0;
      t.captured += r.capturedCount ?? 0;
      t.failed += r.failedCount ?? 0;
      for (const [st, n] of Object.entries(r.statusCounts ?? {})) t.statusCounts[st] = (t.statusCounts[st] ?? 0) + (n as number);
      t.types.push({
        type: r.cardType || 'Unspecified', count: r.count ?? 0, captured: r.capturedCount ?? 0, failed: r.failedCount ?? 0, statusCounts: r.statusCounts ?? {},
        share: 0, successRate: this.ratePct(r.capturedCount ?? 0, r.count ?? 0),
      });
      schemes.set(name, t);
    }
    return [...schemes.values()]
      .map(t => ({
        ...t,
        share: this.ratePct(t.count, total),
        successRate: this.ratePct(t.captured, t.count),
        types: t.types
          .map(x => ({ ...x, share: this.ratePct(x.count, t.count) }))
          .sort((x, y) => y.count - x.count),
      }))
      .sort((x, y) => y.count - x.count);
  }

  /** Card-type totals across all schemes, sorted by volume. */
  private foldCardTypes(rows: any[], total: number): { type: string; count: number; share: number; successRate: number }[] {
    const types = new Map<string, { count: number; captured: number }>();
    for (const r of rows) {
      const type = r.cardType || 'Unspecified';
      const ty = types.get(type) ?? { count: 0, captured: 0 };
      ty.count += r.count ?? 0;
      ty.captured += r.capturedCount ?? 0;
      types.set(type, ty);
    }
    return [...types.entries()]
      .map(([type, v]) => ({ type, count: v.count, share: this.ratePct(v.count, total), successRate: this.ratePct(v.captured, v.count) }))
      .sort((x, y) => y.count - x.count);
  }

  /** Scheme tiles (each with its card-type split), card-type totals and the
   * BIN table rows. byCardScheme is one row per scheme+type pair, so schemes
   * and types are both folded out of it here. */
  private buildCardView(): void {
    const rows: any[] = this.summary?.byCardScheme ?? [];
    const total = this.sumField(rows, 'count');
    const captured = this.sumField(rows, 'capturedCount');
    const failed = this.sumField(rows, 'failedCount');

    this.cardView = total ? {
      total,
      captured,
      failed,
      successRate: this.ratePct(captured, total),
      noBin: this.counts['noBinData'] ?? 0,
      statusCounts: this.sumStatusCounts(rows),
      schemes: this.foldSchemes(rows, total),
      types: this.foldCardTypes(rows, total),
    } : null;

    this.binRows = (this.summary?.byCardBin ?? []).map((r: any) => ({
      bin: r.bin != null ? String(r.bin) : 'N/A',
      issuer: r.description || '',
      scheme: r.scheme || '',
      cardType: [r.cardType, r.type].filter(Boolean).join(' · '),
      currency: r.currency || 'N/A',
      count: r.count ?? 0,
      captured: r.capturedCount ?? 0,
      failed: r.failedCount ?? 0,
      statusCounts: r.statusCounts ?? {},
      successRate: r.successRate ?? 0,
      amount: this.formatMoney(r.amount, r.currency),
    }));
    this.binSearch = '';
    this.binShown = this.BIN_LIMIT;
  }

  /** Every transaction with a recorded failure reason, plus failed ones that
   * have none ("No reason recorded"), so the section accounts for every
   * failure instead of silently dropping the unexplained ones. Share is of
   * everything listed here. */
  /** "Code 51 · issuer · authorise" — where in the flow a failure happened. */
  private failureWhere(r: any): string {
    if (r.noReason) return '';
    const code = r.code ? `Code ${r.code}` : null;
    return [code, r.source, r.step].filter(Boolean).join(' · ');
  }

  private failureReasonRows(): FailureRow[] {
    const rows = this.summary?.byFailureReason ?? [];
    const noReason: any[] = this.summary?.failedWithoutReason ?? [];
    const all = [
      ...rows.map((r: any) => ({ ...r, noReason: false })),
      ...noReason.map((r: any) => ({ ...r, message: NO_REASON_LABEL, noReason: true })),
    ].sort((a, b) => (b.count ?? 0) - (a.count ?? 0));
    const total = all.reduce((sum: number, r: any) => sum + (r.count ?? 0), 0);
    return all.map((r: any) => ({
      reason: r.message || 'Unknown',
      where: this.failureWhere(r),
      currency: r.currency || 'N/A',
      count: r.count ?? 0,
      share: total ? ((r.count ?? 0) / total) * 100 : 0,
      amount: this.formatMoney(r.amount, r.currency),
      noReason: r.noReason,
    }));
  }
}
