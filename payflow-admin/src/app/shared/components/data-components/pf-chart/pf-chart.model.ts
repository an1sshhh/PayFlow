export type PfChartType = 'line' | 'area' | 'bar' | 'donut';
export type PfChartValueFormat = 'number' | 'money' | 'percent' | 'ms';

/** One series of a line / area / bar chart; `data` is aligned with `categories`. */
export interface PfChartSeries {
  name: string;
  data: ReadonlyArray<number | null>;
  /**
   * Colour as a CSS custom property of the theme (`--chart_color_2`, `--color_warning`).
   * Default: the categorical chart palette in order.
   */
  color?: string;
  /** Series with the same stack id are stacked (bar / area). */
  stack?: string;
  /** Draw this series against a second y axis on the right (e.g. success rate next to volume). */
  secondaryAxis?: boolean;
}

/** One slice of a donut chart. */
export interface PfChartSlice {
  name: string;
  value: number;
  color?: string;
}
