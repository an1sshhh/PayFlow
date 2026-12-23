import { ComponentFixture, TestBed } from '@angular/core/testing';

import { PfChartComponent } from './pf-chart.component';

interface AxisLike {
  type?: string;
  axisLabel?: { interval?: number | string };
}
interface OptionLike {
  xAxis?: AxisLike | AxisLike[];
  yAxis?: AxisLike | AxisLike[];
  grid?: Record<string, unknown>;
}

/** The echarts option the component hands to the chart (the chart itself is not rendered). */
function optionOf(fixture: ComponentFixture<PfChartComponent>): OptionLike {
  return (fixture.componentInstance as unknown as { option: () => OptionLike }).option();
}

function categoryAxis(option: OptionLike): AxisLike {
  const axes = [option.xAxis, option.yAxis].flat().filter((axis): axis is AxisLike => !!axis);
  return axes.find((axis) => axis.type === 'category')!;
}

describe('PfChartComponent', () => {
  let fixture: ComponentFixture<PfChartComponent>;

  beforeEach(() => {
    fixture = TestBed.createComponent(PfChartComponent);
    fixture.componentRef.setInput('ariaLabel', 'Chart');
    fixture.componentRef.setInput('type', 'bar');
  });

  it('prints every category label when there are only a few (payment methods)', () => {
    fixture.componentRef.setInput('categories', ['Card', 'UPI', 'Net banking', 'Wallet']);
    fixture.componentRef.setInput('series', [{ name: 'Payments', data: [25, 17, 2, 2] }]);

    expect(categoryAxis(optionOf(fixture)).axisLabel?.interval).toBe(0);
  });

  it('lets echarts thin out the labels of long time axes', () => {
    const hours = Array.from({ length: 24 }, (_, hour) => `${hour}:00`);
    fixture.componentRef.setInput('categories', hours);
    fixture.componentRef.setInput('series', [{ name: 'Payments', data: hours.map(() => 1) }]);

    expect(categoryAxis(optionOf(fixture)).axisLabel?.interval).toBe('auto');
  });

  it('does not use the grid option echarts 6 dropped (containLabel)', () => {
    fixture.componentRef.setInput('categories', ['Card']);
    fixture.componentRef.setInput('series', [{ name: 'Payments', data: [1] }]);

    expect(optionOf(fixture).grid?.['containLabel']).toBeUndefined();
  });
});
