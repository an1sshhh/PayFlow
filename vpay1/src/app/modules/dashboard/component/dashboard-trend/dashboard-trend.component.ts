import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  signal,
} from '@angular/core';

import {
  PfButtonComponent,
  PfEmptyStateComponent,
  PfTableColumn,
  PfTableComponent,
} from '../../../../shared/components';
import { EMPTY_HINT, compactCount, count, pct, ratioOf } from '../../dashboard-format.util';
import { TrendGranularity, TrendPoint } from '../../dashboard.models';

type TrendSeriesKey = 'captured' | 'failed' | 'other';

interface TrendSeries {
  key: TrendSeriesKey;
  label: string;
  /** CSS custom property of the colour. */
  color: string;
}

/** Legend / table order. */
const SERIES: readonly TrendSeries[] = [
  { key: 'captured', label: 'Captured', color: 'var(--chart_color_2)' },
  { key: 'failed', label: 'Failed', color: 'var(--chart_color_3)' },
  { key: 'other', label: 'Other', color: 'var(--chart_color_4)' },
];

/** Stack order, bottom to top: captured at the base, failures on top. */
const STACK: readonly TrendSeriesKey[] = ['captured', 'other', 'failed'];

interface Segment {
  key: TrendSeriesKey;
  y: number;
  h: number;
  color: string;
  top: boolean;
}

interface Column {
  point: TrendPoint;
  index: number;
  x: number;
  slotX: number;
  segments: Segment[];
  statuses: { label: string; count: number; color: string }[];
  successPct: string;
}

/**
 * Transactions over time as stacked columns (Captured / Failed / Other). Counts only, so
 * buckets add up across currencies. Hover or focus a column for its tooltip; "Table" shows
 * the exact figures.
 */
@Component({
  selector: 'app-dashboard-trend',
  standalone: true,
  imports: [PfButtonComponent, PfEmptyStateComponent, PfTableComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './dashboard-trend.component.html',
  styleUrls: ['./dashboard-trend.component.scss'],
})
export class DashboardTrendComponent {
  readonly points = input<readonly TrendPoint[]>([]);
  readonly granularity = input<TrendGranularity>('day');
  readonly loading = input<boolean>(false);
  /** Bucket to spotlight (Busiest hour / day insight). A new object re-applies it. */
  readonly focus = input<{ key: string } | null>(null);

  protected readonly series = SERIES;
  protected readonly height = 240;
  protected readonly pad = { top: 12, right: 12, bottom: 4, left: 48 };
  protected readonly plotH = this.height - this.pad.top - this.pad.bottom;
  private readonly gap = 2;

  /** The viewBox follows the real width, so bars never stretch. */
  protected readonly width = signal(800);
  protected readonly plotW = computed(() =>
    Math.max(this.width() - this.pad.left - this.pad.right, 50),
  );

  protected readonly showTable = linkedSignal({ source: this.points, computation: () => false });
  protected readonly hoverIndex = signal<number | null>(null);

  protected readonly totals = computed(() => {
    const points = this.points();
    const total = points.reduce((sum, point) => sum + point.count, 0);
    const captured = points.reduce((sum, point) => sum + point.captured, 0);
    let peak: TrendPoint | null = null;
    for (const point of points) {
      if (point.count > 0 && (!peak || point.count > peak.count)) {
        peak = point;
      }
    }
    return { total, captured, peak, success: pct(ratioOf(captured, total)) };
  });

  /** Round y-axis ticks: whole numbers, at most four steps, ending at or above the data. */
  protected readonly yTicks = computed(() => {
    const max = Math.max(0, ...this.points().map((point) => point.count));
    if (!max) {
      return [0];
    }
    const rawStep = max / 4;
    const magnitude = Math.pow(10, Math.floor(Math.log10(rawStep)));
    const step = Math.max(
      1,
      [1, 2, 2.5, 5, 10]
        .map((factor) => factor * magnitude)
        .filter((value) => Number.isInteger(value))
        .find((value) => value >= rawStep) ?? Math.ceil(rawStep),
    );
    const steps = Math.max(1, Math.ceil(max / step));
    return Array.from({ length: steps + 1 }, (_, index) => index * step);
  });

  private readonly yMax = computed(() => this.yTicks()[this.yTicks().length - 1] || 1);

  protected readonly slotWidth = computed(() => this.plotW() / (this.points().length || 1));
  protected readonly barWidth = computed(() => Math.min(24, Math.max(this.slotWidth() * 0.6, 2)));

  protected readonly columns = computed<Column[]>(() => {
    const slot = this.slotWidth();
    const barWidth = this.barWidth();
    return this.points().map((point, index) => {
      const present = STACK.filter((key) => point[key] > 0);
      let base = 0;
      const segments = present.map((key, position): Segment => {
        const y0 = this.yFor(base);
        const y1 = this.yFor(base + point[key]);
        base += point[key];
        return {
          key,
          y: y1,
          // 2px gap between stacked segments (not under the first one).
          h: Math.max(y0 - y1 - (position > 0 ? this.gap : 0), 0.5),
          color: this.colorOf(key),
          top: position === present.length - 1,
        };
      });
      return {
        point,
        index,
        x: this.pad.left + index * slot + (slot - barWidth) / 2,
        slotX: this.pad.left + index * slot,
        segments,
        statuses: SERIES.filter((series) => point[series.key] > 0).map((series) => ({
          label: series.label,
          count: point[series.key],
          color: series.color,
        })),
        successPct: pct(ratioOf(point.captured, point.count)),
      };
    });
  });

  /** Label every Nth column so the axis texts never collide. */
  protected readonly labelEvery = computed(() =>
    Math.max(1, Math.ceil(this.points().length / Math.max(Math.floor(this.plotW() / 56), 1))),
  );

  protected readonly hovered = computed(() => {
    const index = this.hoverIndex();
    return index === null ? null : (this.columns()[index] ?? null);
  });

  protected readonly tableColumns = computed<PfTableColumn<TrendPoint>[]>(() => [
    { key: 'fullLabel', label: this.granularity() === 'hour' ? 'Hour' : 'Date' },
    { key: 'count', label: 'Total', type: 'number' },
    { key: 'captured', label: 'Captured', type: 'number' },
    { key: 'failed', label: 'Failed', type: 'number' },
    { key: 'other', label: 'Other', type: 'number' },
    {
      key: 'success',
      label: 'Success',
      align: 'right',
      format: (row) => pct(ratioOf(row.captured, row.count)),
    },
  ]);

  protected readonly compact = compactCount;
  protected readonly count = count;
  protected readonly emptyHint = EMPTY_HINT;

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef);
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      if (typeof ResizeObserver === 'undefined') {
        return;
      }
      const observer = new ResizeObserver((entries) => {
        const measured = Math.round(entries[0]?.contentRect.width ?? 0);
        if (measured && measured !== this.width()) {
          this.width.set(measured);
        }
      });
      observer.observe(host.nativeElement);
      destroyRef.onDestroy(() => observer.disconnect());
    });

    effect(() => {
      const focus = this.focus();
      const index = focus ? this.points().findIndex((point) => point.key === focus.key) : -1;
      if (index >= 0) {
        this.showTable.set(false);
        this.hoverIndex.set(index);
      }
    });
  }

  protected yFor(value: number): number {
    return this.pad.top + this.plotH - (value / this.yMax()) * this.plotH;
  }

  /** Top segment: rounded data end, square base. */
  protected topPath(column: Column, segment: Segment): string {
    const w = this.barWidth();
    const r = Math.min(4, w / 2, segment.h);
    const x = column.x;
    const y = segment.y;
    const b = segment.y + segment.h;
    return `M${x},${b}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${b}Z`;
  }

  /** Tooltip / axis label anchor as a % of the chart width. */
  protected leftPct(column: Column): number {
    return ((column.x + this.barWidth() / 2) / this.width()) * 100;
  }

  protected toggleTable(): void {
    this.showTable.update((value) => !value);
  }

  private colorOf(key: TrendSeriesKey): string {
    return SERIES.find((series) => series.key === key)?.color ?? 'var(--color_neutral)';
  }
}
