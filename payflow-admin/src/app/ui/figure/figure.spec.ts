import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { PfFigureCellComponent } from './figure-cell.component';
import { PfFigureGridComponent } from './figure-grid.component';

@Component({
  imports: [PfFigureGridComponent, PfFigureCellComponent],
  template: `<pf-figure-grid>
    <pf-figure-cell value="75.4%" label="Captured" change="0.7 points up" changeTone="good" [loading]="loading"><i class="plot"></i></pf-figure-cell>
    <pf-figure-cell value="1,182" label="Payments started" />
  </pf-figure-grid>`,
})
class Page {
  loading = false;
}

describe('Figure grid', () => {
  const start = (loading = false): HTMLElement[] => {
    const fixture = TestBed.createComponent(Page);
    fixture.componentInstance.loading = loading;
    fixture.detectChanges();
    return [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('pf-figure-cell')];
  };

  it('reads as "figure, name" and shows the chart', () => {
    const [cell, plain] = start();
    expect(cell.querySelector('h3')!.textContent!.replace(/\s+/g, ' ').trim()).toBe('75.4% Captured');
    expect(cell.querySelector<HTMLElement>('.change')!.dataset['tone']).toBe('good');
    expect(cell.querySelector('.plot')).not.toBeNull();
    expect(plain.querySelector('.change')).toBeNull();
  });

  it('hides the figure and its change while loading', () => {
    const [cell] = start(true);
    expect(cell.textContent).toContain('Captured');
    expect(cell.textContent).not.toContain('75.4%');
    expect(cell.querySelector('.change')).toBeNull();
  });
});
