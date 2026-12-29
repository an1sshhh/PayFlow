import { isPlatformBrowser } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, PLATFORM_ID, afterRenderEffect, booleanAttribute, computed, inject, input, output, signal } from '@angular/core';
import type { EChartsOption } from 'echarts';
import { NGX_ECHARTS_CONFIG, NgxEchartsDirective } from 'ngx-echarts';
import { PfIconComponent } from '../icon/icon.component';
import { ThemeService } from '../theme/theme.service';
import { chartTheme, resolveTokens } from './chart-theme';

export interface ChartAction {
  icon: string;
  tooltip: string;
  action: string;
}

export interface FilterOption {
  label: string;
  value: string;
  active?: boolean;
}

let nextId = 0;

/**
 * A titled chart. Pass plain ECharts options; colours, type and axes come from the theme. For a figure
 * over time against the previous period, build them with `periodLines`.
 *
 *   <pf-chart-card title="By status" [chartOptions]="options" height="280px" [showExpand]="false" />
 */
@Component({
  selector: 'pf-chart-card',
  standalone: true,
  imports: [NgxEchartsDirective, PfIconComponent],
  providers: [{ provide: NGX_ECHARTS_CONFIG, useFactory: () => ({ echarts: () => import('echarts') }) }],
  templateUrl: './chart-card.component.html',
  styleUrl: './chart-card.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.full]': 'fullWidth()' },
})
export class PfChartCardComponent {
  readonly title = input<string>('');
  readonly subtitle = input<string>('');
  readonly chartOptions = input<EChartsOption>({});
  readonly actions = input<ChartAction[]>([]);
  readonly filters = input<FilterOption[]>([]);
  readonly showRefresh = input<boolean>(true);
  readonly showExpand = input<boolean>(true);
  readonly showMore = input<boolean>(true);
  readonly loading = input<boolean>(false);
  readonly height = input<string>('300px');
  readonly fullWidth = input<boolean>(false);
  /** No border or padding, for a chart that sits under metric tiles. */
  readonly plain = input(false, { transform: booleanAttribute });
  readonly emptyMessage = input<string>('No data for this period');

  readonly actionClick = output<string>();
  readonly filterChange = output<string>();
  readonly refresh = output<void>();

  protected readonly hasHead = computed(() => !!this.title() || this.actions().length > 0 || this.showRefresh() || this.showExpand() || this.showMore());
  protected readonly titleId = `pf-chart-${nextId++}`;
  /** Set in the browser only, which also keeps the chart out of server rendering. */
  protected readonly theme = signal<Record<string, unknown> | null>(null);

  protected readonly isEmpty = computed(() => {
    const { series, dataset } = this.chartOptions() as { series?: unknown; dataset?: unknown };
    if (dataset) return false;
    const list = (Array.isArray(series) ? series : [series]) as ({ data?: unknown } | undefined)[];
    return !list.some(s => s && (!Array.isArray(s.data) || s.data.length > 0));
  });

  /** Colours may be written as `var(--pf-chart-1)`; they are looked up again when the theme changes. */
  protected readonly options = computed<EChartsOption>(() => ({
    aria: { enabled: true },
    animationDuration: 200,
    animationDurationUpdate: 200,
    ...(this.still ? { animation: false } : {}),
    ...(this.theme() ? resolveTokens(this.chartOptions(), this.element) : this.chartOptions()),
  }));
  private readonly still = isPlatformBrowser(inject(PLATFORM_ID)) && !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  constructor() {
    const { dark } = inject(ThemeService);
    afterRenderEffect(() => {
      dark();
      this.theme.set(chartTheme(this.element));
    });
  }

  onActionClick(action: string): void {
    this.actionClick.emit(action);
  }

  /** Marks the option as active on the page's own list, then emits its value. */
  onFilterClick(filter: FilterOption): void {
    this.filters().forEach(f => (f.active = f === filter));
    this.filterChange.emit(filter.value);
  }

  onRefresh(): void {
    this.refresh.emit();
  }
}
