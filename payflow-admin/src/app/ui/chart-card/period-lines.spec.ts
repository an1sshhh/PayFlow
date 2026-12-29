import { describe, expect, it } from 'vitest';
import { periodLines } from './period-lines';

describe('periodLines', () => {
  const lines = (options: ReturnType<typeof periodLines>) => options.series as { name: string; data: unknown; lineStyle?: { type?: unknown } }[];

  it('draws the previous period dotted and under the solid current one', () => {
    const options = periodLines({ labels: ['1', '2'], current: [3, 4], previous: [1, null] });
    expect(lines(options).map(s => [s.name, s.data])).toEqual([['Previous period', [1, null]], ['Current period', [3, 4]]]);
    expect(Array.isArray(lines(options)[0].lineStyle!.type)).toBe(true);
    expect(lines(options)[1].lineStyle).toBeUndefined();
    expect(options.legend).toMatchObject({ show: true });
  });

  it('has one line and no legend without a comparison, and starts at zero unless told otherwise', () => {
    const options = periodLines({ labels: ['1'], current: [3] });
    expect(lines(options).length).toBe(1);
    expect(options.legend).toMatchObject({ show: false });
    expect(options.yAxis).toMatchObject({ scale: false });
    expect(periodLines({ labels: ['1'], current: [3], zoom: true }).yAxis).toMatchObject({ scale: true });
  });

  it('formats the axis and the tooltip alike', () => {
    const options = periodLines({ labels: ['1'], current: [3], format: v => `${v}%` }) as any;
    expect(options.yAxis.axisLabel.formatter(9)).toBe('9%');
    expect(options.tooltip.valueFormatter(9)).toBe('9%');
    expect(options.tooltip.valueFormatter(null)).toBe('–');
  });
});
