import { ComponentFixture, TestBed } from '@angular/core/testing';

import { PageChangeEvent } from '../../../models/common.model';
import { PfPaginationComponent } from './pf-pagination.component';

describe('PfPaginationComponent', () => {
  let fixture: ComponentFixture<PfPaginationComponent>;
  let element: HTMLElement;
  const events: PageChangeEvent[] = [];

  beforeEach(() => {
    events.length = 0;
    fixture = TestBed.createComponent(PfPaginationComponent);
    fixture.componentRef.setInput('pagination', {
      currentPage: 6,
      limit: 20,
      totalPages: 20,
      totalItems: 391,
    });
    fixture.componentInstance.pageChange.subscribe((event) => events.push(event));
    element = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
  });

  it('windows the page list around the current page', () => {
    const labels = Array.from(element.querySelectorAll('.pf-pagination__pages li')).map((li) =>
      li.textContent?.trim(),
    );
    expect(labels).toEqual(['1', '...', '5', '6', '7', '...', '20']);
    expect(element.querySelector('[aria-current="page"]')?.textContent?.trim()).toBe('6');
    expect(element.querySelector('.pf-pagination__summary')?.textContent).toContain(
      '101-120 of 391',
    );
  });

  it('emits page and page-size changes', () => {
    element.querySelector<HTMLButtonElement>('[aria-label="Page 7"]')!.click();
    const select = element.querySelector<HTMLSelectElement>('select')!;
    select.value = '2'; // 50 / page
    select.dispatchEvent(new Event('change'));
    expect(events).toEqual([
      { page: 7, limit: 20 },
      { page: 1, limit: 50 },
    ]);
  });
});
