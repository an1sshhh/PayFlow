import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PfPaginationComponent } from './pagination.component';

describe('PfPaginationComponent', () => {
  let fixture: ComponentFixture<PfPaginationComponent>;
  const emitted = vi.fn();
  const host = (): HTMLElement => fixture.nativeElement;
  const pages = (): string[] => [...host().querySelectorAll('.page--number, .gap')].map(e => e.textContent!.trim());
  const click = (label: string): void => {
    host().querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click();
    fixture.detectChanges();
  };
  const set = (inputs: Record<string, unknown>): void => {
    Object.entries(inputs).forEach(([k, v]) => fixture.componentRef.setInput(k, v));
    fixture.detectChanges();
  };

  beforeEach(() => {
    emitted.mockReset();
    fixture = TestBed.createComponent(PfPaginationComponent);
    fixture.componentInstance.onPageClick.subscribe(emitted);
  });

  it('shows nothing without records or with a page size of zero', () => {
    set({ total_records: 0 });
    expect(host().querySelector('.bar')).toBeNull();
    set({ total_records: 20, pageSize: 0 });
    expect(host().querySelector('.bar')).toBeNull();
  });

  it('lists the pages around the current one', () => {
    set({ total_records: 45 });
    expect(pages()).toEqual(['1', '2', '3', '4', '5']);
    set({ total_records: 200, currentPage: 10 });
    expect(pages()).toEqual(['1', '…', '8', '9', '10', '11', '12', '…', '20']);
    set({ currentPage: 1 });
    expect(pages()).toEqual(['1', '2', '3', '…', '20']);
    set({ currentPage: 20 });
    expect(pages()).toEqual(['1', '…', '18', '19', '20']);
    set({ total_records: 8, currentPage: 1 });
    expect(pages()).toEqual(['1']);
  });

  it('moves by itself and emits the page and size', () => {
    set({ total_records: 45, pageSize: 10 });
    click('Next page');
    click('Next page');
    expect(emitted.mock.calls).toEqual([[{ page: 2, pageSize: 10 }], [{ page: 3, pageSize: 10 }]]);
    click('Page 3'); // already there
    expect(emitted).toHaveBeenCalledTimes(2);
    click('Page 5');
    expect(host().querySelector('.range')!.textContent).toContain('41–45');
    expect(host().querySelector<HTMLButtonElement>('[aria-label="Next page"]')!.disabled).toBe(true);
  });

  it('returns to page one when the size changes, and offers an unusual size', () => {
    set({ total_records: 100, pageSize: 20, currentPage: 3 });
    const select = host().querySelector('select')!;
    expect([...select.options].map(o => o.value)).toEqual(['10', '20', '25', '50', '100']);
    expect(select.value).toBe('20');
    select.value = '50';
    select.dispatchEvent(new Event('change'));
    expect(emitted).toHaveBeenCalledWith({ page: 1, pageSize: 50 });
  });
});
