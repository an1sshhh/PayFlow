import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { DashboardMiniChartComponent } from './dashboard-mini-chart.component';

const day = (i: number) => ({ bucket: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), count: 2, capturedCount: 1, failedCount: 1 });

const render = (kind: 'line' | 'bars', days: number) => {
  const fixture = TestBed.createComponent(DashboardMiniChartComponent);
  for (const [name, value] of Object.entries({ kind, points: Array.from({ length: days }, (_, i) => day(i)), granularity: 'day', label: 'Payments per day' })) {
    fixture.componentRef.setInput(name, value);
  }
  fixture.detectChanges();
  return { fixture, el: fixture.nativeElement as HTMLElement };
};

describe('DashboardMiniChartComponent', () => {
  it('labels the first and last day, and the day pointed at', () => {
    const { fixture, el } = render('bars', 3);
    expect(el.querySelectorAll('.bar').length).toBe(3);
    expect(el.querySelector('.axis')!.textContent).toMatch(/1 Jan\s*3 Jan/);
    el.querySelector('.plot')!.dispatchEvent(new MouseEvent('pointermove', { clientX: 0 }));
    fixture.detectChanges();
    expect(el.querySelector('.axis')!.textContent).toMatch(/1 Jan 2026\s*2 started, 1 failed/);
  });

  it('adds up days when a year would not fit, and says so', () => {
    const { el } = render('bars', 365);
    expect(el.querySelectorAll('.bar').length).toBe(61);
    expect(el.querySelector('.note')!.textContent).toBe('Each column adds up 6 days.');
    expect(el.querySelector('.axis')!.textContent).toContain('31 Dec');
  });

  it('draws a dot for a single day', () => {
    const { el } = render('line', 1);
    expect(el.querySelector<HTMLElement>('.marker')!.style.left).toBe('50%');
  });
});
