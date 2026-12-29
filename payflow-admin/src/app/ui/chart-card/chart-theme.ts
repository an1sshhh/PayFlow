/** The ECharts theme, read from the design tokens at run time so the charts follow them. */
export function chartTheme(element: Element): Record<string, unknown> {
  const styles = getComputedStyle(element);
  const token = (name: string): string => styles.getPropertyValue(`--pf-${name}`).trim();

  const text = token('ink');
  const muted = token('slate');
  const line = token('chart-grid');
  const surface = token('surface'); // parts of a chart are kept apart by what lies behind it
  // Canvas cannot resolve var(), and 'Inter' only holds the dirham sign, so keep the whole stack.
  const fontFamily = token('font') || 'Arial, Helvetica, sans-serif';
  const label = { color: muted, fontFamily, fontSize: 12 };

  const axis = {
    axisLine: { show: false },
    axisTick: { show: false },
    axisLabel: label,
    nameTextStyle: label,
    splitLine: { show: true, lineStyle: { color: line } },
    splitArea: { show: false },
  };

  return {
    // Neighbours differ in lightness, so they stay apart for colour-blind readers. Green and amber
    // are left out: in this product they mean success and failure.
    color: [1, 2, 3, 4, 5, 6].map(n => token(`chart-${n}`)),
    backgroundColor: 'transparent',
    textStyle: { color: text, fontFamily, fontSize: 12 },
    title: { textStyle: { color: text, fontFamily, fontSize: 14 }, subtextStyle: label },
    legend: {
      icon: 'roundRect', itemWidth: 10, itemHeight: 10, itemGap: 16, textStyle: label,
      pageTextStyle: label, pageIconColor: token('accent'), pageIconInactiveColor: line, pageIconSize: 12,
    },
    tooltip: {
      backgroundColor: token('raised'), borderColor: line, borderWidth: 1, padding: [8, 12],
      textStyle: { color: text, fontFamily, fontSize: 13 },
      extraCssText: 'border-radius: 8px; box-shadow: var(--pf-shadow-menu);',
      axisPointer: { lineStyle: { color: token('line-strong') }, crossStyle: { color: token('line-strong') }, shadowStyle: { color: token('focus-halo') } },
    },
    grid: { left: 4, right: 4, top: 32, bottom: 8, containLabel: true },
    // Values are read at the end of the line, so their scale is on the right, on a few hairlines.
    categoryAxis: { ...axis, axisLabel: { ...label, hideOverlap: true }, axisLine: { show: true, lineStyle: { color: line } }, splitLine: { show: false } },
    valueAxis: { ...axis, position: 'right', splitNumber: 2 },
    timeAxis: { ...axis, splitLine: { show: false } },
    logAxis: axis,
    line: { smooth: false, lineStyle: { width: 2 }, symbol: 'circle', symbolSize: 8, showSymbol: false, itemStyle: { borderColor: surface, borderWidth: 2 } },
    bar: { barMaxWidth: 24, itemStyle: { borderRadius: [2, 2, 0, 0] } },
    pie: { itemStyle: { borderColor: surface, borderWidth: 2 }, label: { color: text, fontFamily }, labelLine: { lineStyle: { color: token('line-strong') } } },
  };
}

/** Options with every `var(--pf-...)` replaced by its present value, because canvas cannot resolve it. */
export function resolveTokens<T>(options: T, element: Element): T {
  const styles = getComputedStyle(element);
  const resolve = (value: unknown): unknown => {
    if (typeof value === 'string') {
      const name = /^var\((--pf-[\w-]+)\)$/.exec(value)?.[1];
      return name ? styles.getPropertyValue(name).trim() || undefined : value;
    }
    if (Array.isArray(value)) return value.map(resolve);
    if (value && Object.getPrototypeOf(value) === Object.prototype) {
      return Object.fromEntries(Object.entries(value).map(([key, part]) => [key, resolve(part)]));
    }
    return value;
  };
  return resolve(options) as T;
}
