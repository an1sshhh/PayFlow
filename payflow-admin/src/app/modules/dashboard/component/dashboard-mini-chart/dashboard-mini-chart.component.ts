import { ChangeDetectionStrategy, Component, computed, input, linkedSignal } from '@angular/core';
import { TrendPoint, trendBucketLabel, trendBucketRange } from '../dashboard-trend/dashboard-trend.component';

/** More columns than this would be thinner than the gaps between them. */
const MOST_BARS = 62;

interface Bucket { label: string; range: string; count: number; failed: number }

/**
 * A small chart of the payments per hour or day, without axes: a line, or columns with the failed part
 * on top. Pointing at it writes the period and its count in place of the two labels below. The full
 * chart, with a table, is in the overview, so this drawing has only a summary for assistive technology.
 */
@Component({
  selector: 'app-dashboard-mini-chart',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="plot" role="img" [attr.aria-label]="label()" (pointermove)="point($event)" (pointerdown)="point($event)" (pointerleave)="active.set(null)">
      @if (kind() === 'line') {
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false">
          <defs>
            <linearGradient [attr.id]="gradient" x1="0" x2="0" y1="0" y2="1">
              <stop class="fade" offset="0" stop-opacity="0.42" />
              <stop class="fade" offset="1" stop-opacity="0" />
            </linearGradient>
          </defs>
          <path [attr.d]="line().area" [attr.fill]="'url(#' + gradient + ')'" />
          <path class="line" [attr.d]="line().path" />
        </svg>
        @if (marker(); as m) {
          <span class="marker" [style.left.%]="m.x" [style.top.%]="m.y"></span>
        }
      } @else {
        <div class="bars">
          @for (b of buckets(); track b.range; let i = $index) {
            <span class="bar" [class.is-quiet]="active() !== null && active() !== i">
              @if (b.failed) { <span class="failed" [style.height.%]="(b.failed / max()) * 100"></span> }
              @if (b.count > b.failed) { <span class="rest" [style.height.%]="((b.count - b.failed) / max()) * 100"></span> }
            </span>
          }
        </div>
      }
    </div>
    <p class="axis" aria-hidden="true">
      @if (chosen(); as c) {
        <span>{{ c.range }}</span>
        <span><strong>{{ number(c.count) }}</strong> started@if (kind() === 'bars') {, <strong>{{ number(c.failed) }}</strong> failed}</span>
      } @else {
        <span>{{ buckets()[0]?.label }}</span>
        @if (points().length > 1) { <span>{{ last() }}</span> }
      }
    </p>
    @if (perBar() > 1) { <p class="note">Each column adds up {{ perBar() }} {{ granularity() }}s.</p> }
  `,
  styleUrl: './dashboard-mini-chart.component.scss',
})
export class DashboardMiniChartComponent {
  readonly kind = input.required<'line' | 'bars'>();
  readonly points = input.required<TrendPoint[]>();
  readonly granularity = input.required<'hour' | 'day'>();
  readonly label = input.required<string>();

  protected readonly gradient = `dash-mini-${nextId++}`;
  protected readonly perBar = computed(() => (this.kind() === 'bars' ? Math.ceil(this.points().length / MOST_BARS) : 1));

  protected readonly buckets = computed<Bucket[]>(() => {
    const points = this.points();
    const size = this.perBar();
    const unit = this.granularity();
    return Array.from({ length: Math.ceil(points.length / size) }, (_, i) => {
      const part = points.slice(i * size, (i + 1) * size);
      const first = part[0].bucket;
      const end = part[part.length - 1].bucket;
      return {
        label: trendBucketLabel(first, unit),
        range: part.length === 1 ? trendBucketRange(first, unit) : `${trendBucketLabel(first, unit)} – ${trendBucketLabel(end, unit)}`,
        count: part.reduce((sum, p) => sum + p.count, 0),
        failed: part.reduce((sum, p) => sum + p.failedCount, 0),
      };
    });
  });
  protected readonly last = computed(() => trendBucketLabel(this.points()[this.points().length - 1].bucket, this.granularity()));
  protected readonly max = computed(() => Math.max(1, ...this.buckets().map(b => b.count)));

  /** In hundredths of the drawing. A period alone is a dot in the middle, because a line needs two. */
  private readonly spots = computed(() => {
    const buckets = this.buckets();
    return buckets.map((b, i) => ({ x: buckets.length > 1 ? (i / (buckets.length - 1)) * 100 : 50, y: 100 - (b.count / this.max()) * 100 }));
  });
  protected readonly line = computed(() => {
    const spots = this.spots();
    if (spots.length < 2) return { path: '', area: '' };
    const path = 'M' + spots.map(s => `${s.x.toFixed(2)} ${s.y.toFixed(2)}`).join('L');
    return { path, area: `${path}L100 100L0 100z` };
  });

  protected readonly active = linkedSignal<TrendPoint[], number | null>({ source: this.points, computation: () => null });
  protected readonly chosen = computed(() => this.buckets()[this.active() ?? -1]);
  protected readonly marker = computed(() => this.spots()[this.active() ?? (this.spots().length === 1 ? 0 : -1)]);

  protected point(event: PointerEvent): void {
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const share = Math.min(1, Math.max(0, (event.clientX - box.left) / (box.width || 1)));
    const n = this.buckets().length;
    this.active.set(this.kind() === 'line' ? Math.round(share * (n - 1)) : Math.min(n - 1, Math.floor(share * n)));
  }

  protected number(value: number): string {
    return value.toLocaleString('en-IN');
  }
}

let nextId = 0;
