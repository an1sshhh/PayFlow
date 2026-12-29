import { Component, input } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PfIconComponent } from '../icon/icon.component';
import { ThemeService } from '../theme/theme.service';
import { FilterOption, PfChartCardComponent } from './chart-card.component';

@Component({ selector: '[echarts]', template: '' })
class ChartStub {
  readonly options = input<any>();
  readonly theme = input<any>();
}

describe('PfChartCardComponent', () => {
  let fixture: ComponentFixture<PfChartCardComponent>;
  const host = (): HTMLElement => fixture.nativeElement;
  const set = async (inputs: Record<string, unknown>): Promise<void> => {
    Object.entries(inputs).forEach(([k, v]) => fixture.componentRef.setInput(k, v));
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(() => {
    // jsdom has no canvas
    TestBed.overrideComponent(PfChartCardComponent, { set: { imports: [ChartStub, PfIconComponent] } });
    fixture = TestBed.createComponent(PfChartCardComponent);
  });

  it('says so when there is no data, and draws once there is', async () => {
    for (const chartOptions of [{}, { series: [] }, { series: [{ type: 'pie', data: [] }] }]) {
      await set({ chartOptions });
      expect(host().querySelector('.empty')).not.toBeNull();
    }
    await set({ chartOptions: { series: [{ type: 'pie', data: [{ name: 'Captured', value: 3 }] }] } });
    expect(host().querySelector('.empty')).toBeNull();
    expect(host().querySelector('[echarts]')).not.toBeNull();
  });

  it('emits its tools', async () => {
    const actions = vi.fn(), refresh = vi.fn();
    fixture.componentInstance.actionClick.subscribe(actions);
    fixture.componentInstance.refresh.subscribe(refresh);
    await set({ actions: [{ icon: 'download', tooltip: 'Download', action: 'csv' }] });
    host().querySelectorAll<HTMLElement>('.tool').forEach(b => b.click());
    expect(actions.mock.calls).toEqual([['csv'], ['expand'], ['more']]);
    expect(refresh).toHaveBeenCalledTimes(1);
    await set({ actions: [], showExpand: false, showRefresh: false, showMore: false });
    expect(host().querySelector('.tool')).toBeNull();
  });

  it('marks the chosen filter on the list it was given', async () => {
    const filters: FilterOption[] = [{ label: 'Day', value: 'd', active: true }, { label: 'Week', value: 'w' }];
    const changed = vi.fn();
    fixture.componentInstance.filterChange.subscribe(changed);
    await set({ filters });
    host().querySelectorAll<HTMLElement>('.filter')[1].click();
    fixture.detectChanges();
    expect(changed).toHaveBeenCalledWith('w');
    expect(filters.map(f => f.active)).toEqual([false, true]);
    expect(host().querySelector('.filter--on')!.textContent!.trim()).toBe('Week');
  });

  it('looks its colours up again when the theme changes', async () => {
    const card = host().style; // jsdom does not inherit custom properties from the root
    const chart = () => fixture.debugElement.query(By.directive(ChartStub)).componentInstance as ChartStub;
    // As in the app: the colours are read after a render, and drawn in the next one.
    fixture.autoDetectChanges();
    card.setProperty('--pf-chart-1', '#59176b');
    await set({ chartOptions: { series: [{ type: 'line', color: 'var(--pf-chart-1)', data: [1, 2] }] } });
    expect(chart().options().series[0]).toMatchObject({ color: '#59176b', data: [1, 2] });
    expect(chart().theme().color[0]).toBe('#59176b');

    card.setProperty('--pf-chart-1', '#b56bcb');
    TestBed.inject(ThemeService).choose('dark');
    await fixture.whenStable();
    expect(chart().options().series[0].color).toBe('#b56bcb');
    expect(chart().theme().color[0]).toBe('#b56bcb');
    localStorage.clear();
  });

});
