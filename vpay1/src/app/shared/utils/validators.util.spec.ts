import { FormControl } from '@angular/forms';

import { paginateRows } from './pagination.util';
import { amountValidator, percentValidator } from './validators.util';

describe('shared validators and paging', () => {
  it('accepts amounts with at most 2 decimals and lets empty values through', () => {
    expect(amountValidator(new FormControl(''))).toBeNull();
    expect(amountValidator(new FormControl('5,000.50'))).toBeNull();
    expect(amountValidator(new FormControl('5.505'))).toEqual({ amount: true });
  });

  it('accepts percentages from 0 to 100 with at most 2 decimals', () => {
    expect(percentValidator(new FormControl('0.25'))).toBeNull();
    expect(percentValidator(new FormControl('100'))).toBeNull();
    expect(percentValidator(new FormControl('100.01'))).not.toBeNull();
  });

  it('cuts a page out of rows in memory and clamps the page', () => {
    const rows = Array.from({ length: 23 }, (_, index) => index);
    expect(paginateRows(rows, 3, 10)).toEqual({
      rows: [20, 21, 22],
      pagination: { currentPage: 3, limit: 10, totalPages: 3, totalItems: 23 },
    });
    expect(paginateRows(rows, 9, 10).pagination.currentPage).toBe(3);
    expect(paginateRows([], 1, 10).pagination).toEqual({
      currentPage: 1,
      limit: 10,
      totalPages: 1,
      totalItems: 0,
    });
  });
});
