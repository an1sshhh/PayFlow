import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PfMetricTile, PfMetricTilesComponent } from './metric-tiles.component';

const TILES: PfMetricTile[] = [
  { id: 'rate', label: 'Success rate', value: '93.5%', change: 2.45 },
  { id: 'amount', label: 'Captured', value: 'INR 10', selectable: false, note: 'AED 5' },
  { id: 'failed', label: 'Failed', value: '12', change: 3, good: 'down' },
];

describe('PfMetricTilesComponent', () => {
  let fixture: ComponentFixture<PfMetricTilesComponent>;
  const host = (): HTMLElement => fixture.nativeElement;
  const radios = (): HTMLElement[] => [...host().querySelectorAll<HTMLElement>('[role=radio]')];
  const set = (inputs: Record<string, unknown>): void => {
    Object.entries(inputs).forEach(([k, v]) => fixture.componentRef.setInput(k, v));
    fixture.detectChanges();
  };

  beforeEach(() => {
    fixture = TestBed.createComponent(PfMetricTilesComponent);
    document.body.append(fixture.nativeElement);
    set({ tiles: TILES });
  });

  it('shows plain figures when nothing can be chosen', () => {
    expect(host().querySelector('.tiles')!.getAttribute('role')).toBe('group');
    expect(radios().length).toBe(0);
    expect(host().querySelectorAll('.tile').length).toBe(3);
    expect([...host().querySelectorAll<HTMLElement>('pf-change')].map(c => [c.textContent!.trim(), c.dataset['tone']])).toEqual([
      ['+2.45%', 'good'], ['', 'neutral'], ['+3%', 'bad'],
    ]);
  });

  it('is a radio group of the tiles that have a series', () => {
    const chosen = vi.fn();
    fixture.componentInstance.selected.subscribe(chosen);
    set({ selectable: true });
    expect(host().querySelector('.tiles')!.getAttribute('role')).toBe('radiogroup');
    expect(radios().length).toBe(2);
    expect(radios().map(r => r.tabIndex)).toEqual([0, -1]); // reachable before a choice
    radios()[1].click();
    fixture.detectChanges();
    expect(chosen).toHaveBeenCalledWith('failed');
    expect(radios().map(r => r.getAttribute('aria-checked'))).toEqual(['false', 'true']);
    expect(radios().map(r => r.tabIndex)).toEqual([-1, 0]);
  });

  it('moves the choice with the arrow keys, round the ends', () => {
    set({ selectable: true, selected: 'rate' });
    const press = (at: number, key: string): void => {
      radios()[at].dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      fixture.detectChanges();
    };
    press(0, 'ArrowLeft');
    expect(fixture.componentInstance.selected()).toBe('failed');
    expect(document.activeElement).toBe(radios()[1]);
    press(1, 'ArrowRight');
    expect(fixture.componentInstance.selected()).toBe('rate');
  });

  it('shows placeholders while loading', () => {
    set({ selectable: true, loading: true });
    expect(radios().length).toBe(0);
    expect(host().querySelector('[role=status]')!.textContent).toBe('Loading');
    expect(host().textContent).not.toContain('93.5%');
  });
});
