import type { EChartsOption } from 'echarts';

export interface PeriodLines {
  /** One name per point, such as "14:00" or "22 Sep". */
  labels: string[];
  /** Longer names for the tooltip, such as "14:00–15:00". */
  tooltipLabels?: string[];
  current: (number | null)[];
  /** Same length and order as `current`. Left out, there is one line and no legend. */
  previous?: (number | null)[];
  currentName?: string;
  previousName?: string;
  /** Lets the scale start near the lowest point instead of at zero. For rates; counts and amounts need the zero. */
  zoom?: boolean;
  /** The scale never goes past this, such as 100 for a rate. */
  limit?: number;
  /** Counts: no half steps on the scale. */
  whole?: boolean;
  /** Writes a figure for the axis and the tooltip. */
  format?: (value: number) => string;
}

/** At most about this many names under the chart; a narrow one drops more by itself. */
const LABELS_SHOWN = 12;

/** A value without a neighbour has no line to be seen on, so it gets a dot. */
function dots(values: (number | null)[]): object {
  const missing = (i: number) => (values[i] ?? null) === null;
  const alone = new Set(values.flatMap((_, i) => (!missing(i) && missing(i - 1) && missing(i + 1) ? [i] : [])));
  if (!alone.size) return {};
  return { showSymbol: true, showAllSymbol: true, symbolSize: (_: unknown, point: { dataIndex: number }) => (alone.has(point.dataIndex) ? 8 : 0) };
}

/**
 * Options for the panel's one line chart: the current period as a solid line over the previous one
 * as a dotted line, the scale on the right.
 *
 *   <pf-chart-card plain [chartOptions]="periodLines({ labels, current, previous })" ... />
 */
export function periodLines(input: PeriodLines): EChartsOption {
  const { labels, current, previous, currentName = 'Current period', previousName = 'Previous period' } = input;
  const format = input.format ?? ((value: number) => value.toLocaleString('en-US'));
  const show = (value: unknown): string => (typeof value === 'number' ? format(value) : '–');
  const compared = !!previous?.length;
  const step = Math.max(1, Math.ceil(labels.length / LABELS_SHOWN));
  const { limit } = input;

  return {
    tooltip: { trigger: 'axis', valueFormatter: show },
    legend: { show: compared, left: 0, bottom: 0, data: [currentName, previousName] },
    grid: { left: 4, right: 4, top: 12, bottom: compared ? 32 : 4, containLabel: true },
    xAxis: {
      type: 'category', boundaryGap: false, data: input.tooltipLabels ?? labels,
      axisLabel: {
        alignMinLabel: 'left', alignMaxLabel: 'right', showMinLabel: true,
        // Forced, the last name would run into the one before it, unless every name is shown.
        ...(step === 1 ? { showMaxLabel: true } : {}),
        interval: (i: number) => i % step === 0,
        formatter: (_: string, i: number) => labels[i] ?? '',
      },
    },
    yAxis: {
      type: 'value', scale: !!input.zoom, axisLabel: { formatter: format },
      ...(input.whole ? { minInterval: 1 } : {}),
      // Only near the limit, so that a low rate still fills the chart.
      ...(limit === undefined ? {} : { max: (range: { max: number }) => (range.max > limit * 0.95 ? limit : (null as unknown as number)) }),
    },
    series: [
      // First, so that the current line is drawn over it.
      ...(compared
        ? [{ name: previousName, type: 'line' as const, data: previous!, color: 'var(--pf-chart-previous)', lineStyle: { type: [0, 5] as number[], width: 2.5, cap: 'round' as const } }]
        : []),
      { name: currentName, type: 'line', data: current, color: 'var(--pf-chart-current)', ...dots(current) },
    ],
  };
}
