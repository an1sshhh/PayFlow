import { TablePager } from './table-pager';

interface Row {
  name: string;
}

const rows = (count: number): Row[] =>
  Array.from({ length: count }, (_, index) => ({ name: `Row ${index + 1}` }));

describe('TablePager', () => {
  const pager = (): TablePager<Row> =>
    new TablePager<Row>((row, query) => row.name.toUpperCase().includes(query));

  it('shows the top 6 rows and counts the hidden ones', () => {
    const table = pager();
    table.set(rows(14));
    expect(table.visible()).toHaveLength(6);
    expect(table.hidden()).toBe(8);
    expect(table.searchable()).toBe(true);
    table.more();
    expect(table.visible()).toHaveLength(12);
    expect(table.expanded()).toBe(true);
    table.all();
    expect(table.hidden()).toBe(0);
    table.collapse();
    expect(table.visible()).toHaveLength(6);
  });

  it('filters case-insensitively and resets on new data', () => {
    const table = pager();
    table.set(rows(14));
    table.setSearch(' row 1');
    expect(table.filtered().map((row) => row.name)).toEqual([
      'Row 1',
      'Row 10',
      'Row 11',
      'Row 12',
      'Row 13',
      'Row 14',
    ]);
    table.set(rows(3));
    expect(table.search()).toBe('');
    expect(table.searchable()).toBe(false);
    expect(table.hidden()).toBe(0);
  });
});
