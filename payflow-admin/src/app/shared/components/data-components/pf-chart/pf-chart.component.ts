import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  NgZone,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import type { BarSeriesOption, LineSeriesOption, PieSeriesOption } from 'echarts/charts';
import type {
  GridComponentOption,
  LegendComponentOption,
  TooltipComponentOption,
} from 'echarts/components';
import type { ComposeOption, EChartsType } from 'echarts/core';

import {
  formatMoney,
  formatMoneyCompact,
  formatNumber,
  formatPercent,
} from '../../../utils/money.util';
import { PfIconComponent } from '../../ui-components/pf-icon/pf-icon.component';
import { PfSpinnerComponent } from '../../ui-components/pf-spinner/pf-spinner.component';
import { PfChartSeries, PfChartSlice, PfChartType, PfChartValueFormat } from './pf-chart.model';

type PfChartOption = ComposeOption<
  | LineSeriesOption
  | BarSeriesOption
  | PieSeriesOption
  | GridComponentOption
  | LegendComponentOption
  | TooltipComponentOption
>;
type EChartsCore = typeof import('echarts/core');

const PALETTE_VARIABLES = [
  '--chart_color_1',
  '--chart_color_2',
  '--chart_color_3',
  '--chart_color_4',
  '--chart_color_5',
];

/** Category axes with at most this many entries print every label. */
const MAX_ALWAYS_LABELLED_CATEGORIES = 8;

let echartsLoader: Promise<EChartsCore> | null = null;

/** Loads the tree-shaken echarts build once, in its own lazy chunk. */
function loadECharts(): Promise<EChartsCore> {
  echartsLoader ??= Promise.all([
    import('echarts/core'),
    import('echarts/charts'),
    import('echarts/components'),
    import('echarts/renderers'),
  ]).then(([core, charts, components, renderers]) => {
    core.use([
      charts.LineChart,
      charts.BarChart,
      charts.PieChart,
      components.GridComponent,
      components.TooltipComponent,
      components.LegendComponent,
      renderers.CanvasRenderer,
    ]);
    return core;
  });
  return echartsLoader;
}

/**
 * Thin wrapper over echarts for the panel's three chart forms: line / area (trends over time),
 * bar (comparisons, optionally horizontal or stacked) and donut (shares). Colours come from
 * the CSS variables of the theme; values are formatted as numbers, money (minor units),
 * percentages (ratios 0-1) or milliseconds.
 *
 *   <pf-chart type="area" ariaLabel="Captured volume per hour" valueFormat="money"
 *             [categories]="hours()" [series]="[{ name: 'Captured', data: volumes() }]"></pf-chart>
 *
 *   <pf-chart type="donut" ariaLabel="Payments by method" [slices]="methodSlices()"></pf-chart>
 */
@Component({
  selector: 'pf-chart',
  standalone: true,
  imports: [PfIconComponent, PfSpinnerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-chart.component.html',
  styleUrls: ['./pf-chart.component.scss'],
})
export class PfChartComponent {
  readonly type = input<PfChartType>('line');
  /** Accessible description of what the chart shows. */
  readonly ariaLabel = input.required<string>();
  readonly categories = input<readonly string[]>([]);
  readonly series = input<readonly PfChartSeries[]>([]);
  readonly slices = input<readonly PfChartSlice[]>([]);
  readonly height = input<number>(280);
  readonly valueFormat = input<PfChartValueFormat>('number');
  /** Format of the secondary y axis (series with `secondaryAxis`). */
  readonly secondaryFormat = input<PfChartValueFormat>('percent');
  readonly currency = input<string>('INR');
  readonly stacked = input<boolean>(false);
  /** Bar charts only: bars run left to right. */
  readonly horizontal = input<boolean>(false);
  /** Default: shown when there is more than one series, and for donuts. */
  readonly showLegend = input<boolean | null>(null);
  readonly loading = input<boolean>(false);
  readonly emptyMessage = input<string>('No data for this period');

  private readonly zone = inject(NgZone);
  private readonly canvas = viewChild.required<ElementRef<HTMLDivElement>>('canvas');
  private readonly ready = signal(false);
  private chart: EChartsType | null = null;
  private resizeObserver: ResizeObserver | null = null;

  protected readonly isEmpty = computed(() => {
    if (this.type() === 'donut') {
      return !this.slices().some((slice) => slice.value > 0);
    }
    return !this.series().some((series) =>
      series.data.some((value) => value !== null && value !== 0),
    );
  });

  private readonly option = computed<PfChartOption>(() =>
    this.type() === 'donut' ? this.buildDonut() : this.buildCartesian(),
  );

  constructor() {
    const destroyRef = inject(DestroyRef);

    afterNextRender(() => {
      void loadECharts().then((echarts) => {
        if (this.chart) {
          return;
        }
        this.zone.runOutsideAngular(() => {
          const element = this.canvas().nativeElement;
          this.chart = echarts.init(element, null, { renderer: 'canvas' });
          if (typeof ResizeObserver !== 'undefined') {
            this.resizeObserver = new ResizeObserver(() => this.chart?.resize());
            this.resizeObserver.observe(element);
          }
        });
        this.ready.set(true);
      });
    });

    effect(() => {
      const option = this.option();
      if (!this.ready() || !this.chart) {
        return;
      }
      const chart = this.chart;
      this.zone.runOutsideAngular(() => chart.setOption(option, { notMerge: true }));
    });

    destroyRef.onDestroy(() => {
      this.resizeObserver?.disconnect();
      this.chart?.dispose();
      this.chart = null;
    });
  }

  private buildCartesian(): PfChartOption {
    const palette = this.palette();
    const theme = this.theme();
    const isBar = this.type() === 'bar';
    const horizontal = isBar && this.horizontal();
    const hasSecondary = this.series().some((series) => series.secondaryAxis);
    const legend = this.showLegend() ?? this.series().length > 1;

    // A handful of categories (payment methods, gateways) are all named; long time axes are
    // thinned out by echarts. `hideOverlap` still drops a label that would collide.
    const fewCategories = this.categories().length <= MAX_ALWAYS_LABELLED_CATEGORIES;
    const categoryAxis = {
      type: 'category' as const,
      data: [...this.categories()],
      boundaryGap: isBar,
      axisLine: { lineStyle: { color: theme.grid } },
      axisTick: { show: false },
      axisLabel: {
        color: theme.axis,
        fontFamily: theme.font,
        fontSize: 12,
        hideOverlap: true,
        interval: fewCategories ? 0 : ('auto' as const),
      },
    };
    const valueAxis = (format: PfChartValueFormat, position: 'left' | 'right') => ({
      type: 'value' as const,
      position,
      splitLine: { show: position === 'left', lineStyle: { color: theme.grid } },
      axisLabel: {
        color: theme.axis,
        fontFamily: theme.font,
        fontSize: 12,
        formatter: (value: number) => this.formatAxis(value, format),
      },
    });

    const series: Array<LineSeriesOption | BarSeriesOption> = this.series().map((item, index) => {
      const color = item.color ? this.cssVar(item.color) : palette[index % palette.length];
      const stack = item.stack ?? (this.stacked() ? 'total' : undefined);
      const axisIndex = item.secondaryAxis ? 1 : 0;
      if (isBar) {
        return {
          type: 'bar',
          name: item.name,
          data: [...item.data],
          stack,
          barMaxWidth: 28,
          itemStyle: { color, borderRadius: horizontal ? [0, 3, 3, 0] : [3, 3, 0, 0] },
          ...(horizontal ? { xAxisIndex: axisIndex } : { yAxisIndex: axisIndex }),
        };
      }
      return {
        type: 'line',
        name: item.name,
        data: [...item.data],
        stack,
        smooth: true,
        showSymbol: false,
        symbolSize: 6,
        connectNulls: false,
        yAxisIndex: axisIndex,
        lineStyle: { width: 2, color },
        itemStyle: { color },
        areaStyle: this.type() === 'area' ? { color, opacity: 0.12 } : undefined,
      };
    });

    const primaryAxis = valueAxis(this.valueFormat(), 'left');
    const valueAxes = hasSecondary
      ? [primaryAxis, valueAxis(this.secondaryFormat(), 'right')]
      : [primaryAxis];

    return {
      textStyle: { fontFamily: theme.font },
      grid: {
        left: 8,
        right: hasSecondary ? 8 : 16,
        top: legend ? 40 : 16,
        bottom: 8,
        // echarts 6 keeps the axis labels inside the chart by default (grid.outerBounds);
        // the old `containLabel` needs a legacy module and only logs a warning without it.
      },
      legend: legend
        ? {
            top: 0,
            left: 0,
            icon: 'roundRect',
            itemWidth: 12,
            itemHeight: 8,
            textStyle: { color: theme.axis, fontFamily: theme.font, fontSize: 12 },
          }
        : { show: false },
      tooltip: {
        trigger: 'axis',
        ...this.tooltipSurface(theme),
        axisPointer: { type: isBar ? 'shadow' : 'line', lineStyle: { color: theme.axis } },
        valueFormatter: (value: unknown, dataIndex: number) => this.formatTooltip(value, dataIndex),
      },
      xAxis: horizontal ? valueAxes : categoryAxis,
      yAxis: horizontal ? categoryAxis : valueAxes,
      series,
    };
  }

  private buildDonut(): PfChartOption {
    const palette = this.palette();
    const theme = this.theme();
    const legend = this.showLegend() ?? true;
    const pie: PieSeriesOption = {
      type: 'pie',
      radius: ['56%', '80%'],
      center: legend ? ['50%', '44%'] : ['50%', '50%'],
      avoidLabelOverlap: true,
      padAngle: 1,
      itemStyle: { borderColor: theme.surface, borderWidth: 2, borderRadius: 3 },
      label: { show: false },
      emphasis: { scale: true, scaleSize: 4 },
      data: this.slices().map((slice, index) => ({
        name: slice.name,
        value: slice.value,
        itemStyle: {
          color: slice.color ? this.cssVar(slice.color) : palette[index % palette.length],
        },
      })),
    };
    return {
      textStyle: { fontFamily: theme.font },
      legend: legend
        ? {
            bottom: 0,
            icon: 'circle',
            itemWidth: 8,
            itemHeight: 8,
            textStyle: { color: theme.axis, fontFamily: theme.font, fontSize: 12 },
          }
        : { show: false },
      tooltip: {
        trigger: 'item',
        ...this.tooltipSurface(theme),
        valueFormatter: (value: unknown) => this.formatTooltip(value, 0),
      },
      series: [pie],
    };
  }

  private formatAxis(value: number, format: PfChartValueFormat): string {
    switch (format) {
      case 'money':
        return formatMoneyCompact(value, this.currency(), '');
      case 'percent':
        return formatPercent(value, 0, '');
      case 'ms':
        return `${formatNumber(value, '')} ms`;
      default:
        return new Intl.NumberFormat('en-IN', {
          notation: 'compact',
          maximumFractionDigits: 1,
        }).format(value);
    }
  }

  private formatTooltip(value: unknown, _dataIndex: number): string {
    const numeric = Array.isArray(value) ? value[0] : value;
    if (typeof numeric !== 'number' || !Number.isFinite(numeric)) {
      return '-';
    }
    switch (this.valueFormat()) {
      case 'money':
        return formatMoney(numeric, this.currency());
      case 'percent':
        return formatPercent(numeric, 1);
      case 'ms':
        return `${formatNumber(Math.round(numeric))} ms`;
      default:
        return formatNumber(numeric);
    }
  }

  /** Tooltips match the toast surface: navy, white text, radius md, shadow lg. */
  private tooltipSurface(theme: ReturnType<PfChartComponent['theme']>) {
    return {
      backgroundColor: theme.navy,
      borderWidth: 0,
      borderRadius: theme.radius,
      padding: [8, 12],
      extraCssText: theme.shadow ? `box-shadow: ${theme.shadow};` : '',
      textStyle: { color: theme.inverse, fontFamily: theme.font, fontSize: 12 },
    };
  }

  private palette(): string[] {
    return PALETTE_VARIABLES.map((name) => this.cssVar(name));
  }

  private theme() {
    return {
      axis: this.cssVar('--chart_axis_color'),
      grid: this.cssVar('--chart_grid_color'),
      navy: this.cssVar('--color_primary_navy'),
      inverse: this.cssVar('--font_color_inverse'),
      surface: this.cssVar('--card_background'),
      font: this.cssVar('--font_family'),
      shadow: this.cssVar('--shadow_lg'),
      radius: Number.parseFloat(this.cssVar('--radius_md')) || 8,
    };
  }

  /** Resolves a theme custom property (`--chart_color_1` or `chart_color_1`) to its value. */
  private cssVar(name: string): string {
    const property = name.startsWith('--') ? name : `--${name}`;
    if (typeof document === 'undefined') {
      return '';
    }
    return getComputedStyle(document.documentElement).getPropertyValue(property).trim();
  }
}
