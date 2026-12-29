import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { PfFlowChartComponent, PfFlowPart } from './flow-chart.component';

function create(parts: PfFlowPart[]): HTMLElement {
  const fixture = TestBed.createComponent(PfFlowChartComponent);
  fixture.componentRef.setInput('label', 'How payments ended');
  fixture.componentRef.setInput('parts', parts);
  fixture.detectChanges();
  return fixture.nativeElement;
}
const texts = (page: HTMLElement) => Array.from(page.querySelectorAll('li'), li => li.textContent!.trim());
const tops = (page: HTMLElement) => Array.from(page.querySelectorAll<HTMLElement>('li'), li => parseFloat(li.style.top));

describe('PfFlowChartComponent', () => {
  it('gives every figure as text and hides the drawing', () => {
    const page = create([
      { label: 'captured', value: 1891, tone: 'main' },
      { label: 'failed', value: 167, tone: 'failed' },
      { label: 'other', value: 124, tone: 'other' },
    ]);
    expect(page.querySelector('ul')!.getAttribute('aria-label')).toBe('How payments ended');
    expect(texts(page)).toEqual(['1,891 captured', '167 failed', '124 other']);
    expect(page.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
    expect(page.querySelectorAll('[data-tone=tip]').length).toBe(1);
  });

  it('keeps the text apart when the ribbons are thin, and inside the drawing', () => {
    const page = create([
      { label: 'captured', value: 100000, tone: 'main' },
      { label: 'failed', value: 1, tone: 'failed' },
      { label: 'other', value: 1, tone: 'other' },
    ]);
    const [a, b, c] = tops(page);
    expect(b - a).toBeGreaterThanOrEqual(30);
    expect(c - b).toBeGreaterThanOrEqual(30);
    expect(c + 31).toBeLessThanOrEqual(parseFloat(page.querySelector<HTMLElement>('.flow')!.style.height));
  });

  it('draws no ribbon for nothing', () => {
    const page = create([
      { label: 'captured', value: 0, tone: 'main' },
      { label: 'failed', value: 0, tone: 'failed' },
    ]);
    expect(page.querySelectorAll('path').length).toBe(0);
    expect(texts(page)).toEqual(['0 captured', '0 failed']);
    expect(page.innerHTML).not.toContain('NaN');
  });
});
