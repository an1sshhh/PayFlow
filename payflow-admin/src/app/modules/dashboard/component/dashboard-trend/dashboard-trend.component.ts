import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, computed, effect, inject, input, linkedSignal, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { badgeText } from '../../../../ui/data';
import { PfButtonComponent, PfEmptyStateComponent } from '../../../../ui/layout';

export interface TrendPoint {
  /** "2026-09-22" (daily) or "2026-09-22 14:00" (hourly), already in IST. */
  bucket: string;
  count: number;
  capturedCount: number;
  failedCount: number;
  /** Transactions per raw status value (absent statuses are omitted). */
  statusCounts?: Record<string, number>;
}

/** Stack order (bottom to top) and colour per status, as design tokens. Captured is the purple base and
 * failures are amber on top, so the two never touch when anything lies between them. Statuses not
 * listed come after these, in a spare colour. */
const STATUS_STACK: [string, string][] = [
  ['CAPTURED', '--pf-chart-1'],
  ['AUTHORIZED', '--pf-chart-3'], ['SENT_FOR_CAPTURE', '--pf-chart-6'], ['INPROGRESS', '--pf-chart-2'],
  ['PENDING', '--pf-chart-4'],
  ['CREATED', '--pf-slate-light'], ['INIT', '--pf-slate-light'], ['INITIATED', '--pf-slate-light'],
  ['REFUND_PENDING', '--pf-chart-previous'], ['SENT_FOR_REFUND', '--pf-chart-previous'], ['PARTIAL_REFUNDED', '--pf-chart-5'], ['REFUNDED', '--pf-slate'],
  ['CANCELLED', '--pf-line-strong'], ['CANCEL', '--pf-line-strong'], ['CUSTOMER_CANCELLED', '--pf-line-strong'],
  ['DROPPED', '--pf-amber-line'], ['DROPED', '--pf-amber-line'], ['ABANDONED', '--pf-amber-line'],
  ['SESSION_EXPIRED', '--pf-amber-line'], ['TIMEOUT', '--pf-amber-line'],
  ['UNKNOWN', '--pf-line'],
  ['DECLINED', '--pf-amber-mark'], ['ISSUER_DECLINE', '--pf-amber-mark'], ['FAILED', '--pf-amber-mark'], ['FAIL', '--pf-amber-mark'],
];
const SPARE_COLORS = ['--pf-slate', '--pf-line-heavy', '--pf-line-strong'];
const STATUS_COLOR = new Map(STATUS_STACK);
const STATUS_RANK = new Map(STATUS_STACK.map(([st], i) => [st, i]));

/** Colour for a status; unknown values get a stable spare colour. */
export function trendStatusColor(status: string): string {
  const known = STATUS_COLOR.get(status);
  if (known) return `var(${known})`;
  let h = 0;
  for (const ch of status) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `var(${SPARE_COLORS[h % SPARE_COLORS.length]})`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Short bucket name for an axis: "14:00" or "22 Sep". */
export function trendBucketLabel(bucket: string, granularity: 'hour' | 'day'): string {
  if (granularity === 'hour') return bucket.slice(11, 16);
  const [, m, d] = bucket.split('-');
  return `${Number(d)} ${MONTHS[Number(m) - 1] ?? ''}`;
}

/** Full bucket name: "14:00–15:00" or "22 Sep 2026". */
export function trendBucketRange(bucket: string, granularity: 'hour' | 'day'): string {
  if (granularity === 'hour') {
    const hour = Number(bucket.slice(11, 13));
    return `${bucket.slice(11, 16)}–${String((hour + 1) % 24).padStart(2, '0')}:00`;
  }
  return `${trendBucketLabel(bucket, granularity)} ${bucket.slice(0, 4)}`;
}

/** Counts per status for a point; falls back to captured / other / FAIL when the API sent no breakdown. */
export function trendStatusCounts(p: TrendPoint): Record<string, number> {
  if (p.statusCounts && Object.keys(p.statusCounts).length) return p.statusCounts;
  const other = Math.max(p.count - p.capturedCount - p.failedCount, 0);
  return Object.fromEntries(Object.entries({ CAPTURED: p.capturedCount, UNKNOWN: other, FAIL: p.failedCount }).filter(([, v]) => v > 0));
}

/** Every status present across the points, in stack order. */
export function trendStatuses(points: TrendPoint[]): string[] {
  const present = new Set<string>();
  for (const p of points) for (const [st, n] of Object.entries(trendStatusCounts(p))) if (n > 0) present.add(st);
  const rank = (st: string) => STATUS_RANK.get(st) ?? STATUS_STACK.length;
  return [...present].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/** What the columns are stacked from, bottom to top, counted like the figures above the chart. */
const OUTCOMES: { key: string; label: string; color: string; of: (p: TrendPoint) => number }[] = [
  { key: 'captured', label: 'Captured', color: 'var(--pf-chart-captured)', of: p => p.capturedCount },
  { key: 'other', label: 'Other', color: 'var(--pf-chart-other)', of: p => Math.max(p.count - p.capturedCount - p.failedCount, 0) },
  { key: 'failed', label: 'Failed', color: 'var(--pf-chart-failed)', of: p => p.failedCount },
];

interface Segment { key: string; y: number; h: number; color: string; }
interface Column {
  point: TrendPoint;
  label: string;
  x: number;
  slotX: number;
  segments: Segment[];
  /** Non-zero statuses in stack order, for the tooltip. */
  statuses: { status: string; label: string; count: number }[];
  counts: Record<string, number>;
  successPct: number;
}

/**
 * Transactions over time as stacked columns: captured, failed and the rest. The tooltip and the
 * table view split them into every status. Counts only, so buckets are safe to total across currencies.
 */
@Component({
  selector: 'app-dashboard-trend',
  standalone: true,
  imports: [DecimalPipe, PfButtonComponent, PfEmptyStateComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './dashboard-trend.component.html',
  styleUrl: './dashboard-trend.component.scss',
})
export class DashboardTrendComponent {
  readonly points = input<TrendPoint[]>([]);
  readonly granularity = input<'hour' | 'day'>('day');
  readonly loading = input<boolean>(false);
  /** A bucket to spotlight (e.g. from the Busiest hour insight). A fresh object each time re-applies it. */
  readonly focus = input<{ bucket: string } | null>(null);

  /** One table column per status present in the data. */
  readonly series = computed(() => trendStatuses(this.points()).map(st => ({ key: st, label: badgeText(st) })));
  readonly legend = computed(() => OUTCOMES.filter(o => this.points().some(p => o.of(p) > 0)));

  // Chart geometry in real pixels: the viewBox tracks the container width
  // (ResizeObserver) so bar widths and 4px corners never stretch.
  readonly width = signal(800);
  readonly height = 240;
  readonly pad = { top: 12, right: 44, bottom: 4, left: 0 };
  readonly plotW = computed(() => Math.max(this.width() - this.pad.left - this.pad.right, 50));
  readonly plotH = this.height - this.pad.top - this.pad.bottom;
  private readonly gap = 2;

  constructor() {
    const host = inject(ElementRef<HTMLElement>);
    const destroyRef = inject(DestroyRef);
    // Browser-only (SSR has no ResizeObserver).
    afterNextRender(() => {
      const observer = new ResizeObserver(entries => {
        const w = Math.round(entries[0]?.contentRect.width ?? 0);
        if (w && w !== this.width()) this.width.set(w);
      });
      observer.observe(host.nativeElement);
      destroyRef.onDestroy(() => observer.disconnect());
    });
  }

  readonly showTable = linkedSignal({ source: this.points, computation: () => false });
  readonly hoverIndex = signal<number | null>(null);

  private readonly applyFocus = effect(() => {
    const f = this.focus();
    const i = f ? this.points().findIndex(p => p.bucket === f.bucket) : -1;
    if (i >= 0) {
      this.showTable.set(false);
      this.hoverIndex.set(i);
    }
  }, { allowSignalWrites: true });

  /** Clean round y-axis max and 4 ticks (0 / 250 / 500 / 750 / 1,000). */
  readonly yTicks = computed(() => {
    const max = Math.max(0, ...this.points().map(p => p.count));
    if (!max) return [0];
    const rawStep = max / 4;
    const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
    // Counts are whole numbers — never a 0.25-transaction tick.
    const step = Math.max(1, [1, 2, 2.5, 5, 10].map(m => m * mag)
      .filter(s => Number.isInteger(s)).find(s => s >= rawStep) ?? Math.ceil(rawStep));
    // Stop at the first tick at/above the data (≤ 4 steps), not always 4 —
    // otherwise a max of 240 would draw an axis up to 400.
    const n = Math.max(1, Math.ceil(max / step));
    return Array.from({ length: n + 1 }, (_, i) => i * step);
  });

  readonly yMax = computed(() => this.yTicks()[this.yTicks().length - 1] || 1);

  yFor(value: number): number {
    return this.pad.top + this.plotH - (value / this.yMax()) * this.plotH;
  }

  readonly columns = computed<Column[]>(() => {
    const pts = this.points();
    if (!pts.length) return [];
    const slot = this.plotW() / pts.length;
    const barW = this.barWidth();
    const order = this.series().map(s => s.key);
    return pts.map((p, i) => {
      const counts = trendStatusCounts(p);
      const statuses = order.filter(st => (counts[st] ?? 0) > 0)
        .map(st => ({ status: st, label: badgeText(st), count: counts[st] }));
      let base = 0;
      const segments: Segment[] = [];
      OUTCOMES.map(o => ({ ...o, count: o.of(p) })).filter(o => o.count > 0).forEach(({ key, count: v, color }, idx) => {
        const y0 = this.yFor(base);
        const y1 = this.yFor(base + v);
        // 2px surface gap between stacked segments (not below the first one).
        const h = Math.max(y0 - y1 - (idx > 0 ? this.gap : 0), 0.5);
        segments.push({ key, y: y1, h, color });
        base += v;
      });
      return {
        point: p,
        label: this.formatBucket(p.bucket),
        x: this.pad.left + i * slot + (slot - barW) / 2,
        slotX: this.pad.left + i * slot,
        segments,
        statuses,
        counts,
        successPct: p.count ? (p.capturedCount / p.count) * 100 : 0,
      };
    });
  });

  readonly barWidth = computed(() => {
    const n = this.points().length || 1;
    return Math.min(24, Math.max((this.plotW() / n) * 0.6, 2));
  });

  readonly slotWidth = computed(() => this.plotW() / (this.points().length || 1));

  /** Top segment: 4px rounded data-end, square at the base. */
  topPath(col: Column, s: Segment): string {
    const w = this.barWidth();
    const r = Math.min(4, w / 2, s.h);
    const x = col.x, y = s.y, b = s.y + s.h;
    return `M${x},${b}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${b}Z`;
  }

  /** Label every Nth column so x-axis text (~48px each) never collides. */
  readonly labelEvery = computed(() =>
    Math.max(1, Math.ceil(this.points().length / Math.max(Math.floor(this.plotW() / 56), 1))),
  );

  readonly hovered = computed(() => {
    const i = this.hoverIndex();
    return i == null ? null : this.columns()[i] ?? null;
  });

  /** Tooltip anchor as a % of chart width so it tracks the responsive SVG. */
  tooltipLeftPct(col: Column): number {
    return ((col.x + this.barWidth() / 2) / this.width()) * 100;
  }

  formatBucket(bucket: string): string {
    return trendBucketLabel(bucket, this.granularity());
  }

  fullBucket(bucket: string): string {
    return trendBucketRange(bucket, this.granularity());
  }

  compact(n: number): string {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
    return n.toLocaleString('en-IN');
  }

  pct(v: number): string {
    return `${Math.round(v ?? 0)}%`;
  }

  toggleTable(): void {
    this.showTable.update(v => !v);
  }
}
