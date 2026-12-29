import { TableColumn } from '../../ui/data';
import { DEFAULT_REPORT_COLUMN_KEYS, buildDefaultTemplate, buildTemplateTables, columnsThatFit, defaultReportView } from './report-template-columns';
import { ReportFieldSpec, ReportTemplate } from './report-template.service';

const field = (key: string, width = 150): ReportFieldSpec => ({
  key, label: key, group: '', sources: [key], type: 'text', mask: null, fallback: '-', dashZero: false, width,
});
const defaultTemplate = (): ReportTemplate => buildDefaultTemplate([], DEFAULT_REPORT_COLUMN_KEYS.map(key => field(key)))!;
const keys = (columns: TableColumn[]) => columns.map(column => column.key);

describe('columns of the payment transactions report', () => {
  afterEach(() => defaultReportView.room.set(Number.POSITIVE_INFINITY));

  it('keeps the main columns, in the order of the template', () => {
    const columns = DEFAULT_REPORT_COLUMN_KEYS.map(key => ({ key, label: key, width: '150px' }));
    expect(keys(columnsThatFit(columns, 7 * 150))).toEqual(['status', 'trans_id', 'created_at', 'merchant_name', 'amount', 'curr_code', 'payment_type']);
    expect(columnsThatFit(columns, 7 * 150).map(column => !!column.sticky)).toEqual([true, false, false, false, false, false, false]);
  });

  it('puts the date and the merchant on a second line when their columns do not fit', () => {
    const columns = DEFAULT_REPORT_COLUMN_KEYS.map(key => ({ key, label: key, width: key === 'created_at' || key === 'merchant_name' ? '200px' : '100px' }));
    expect(columnsThatFit(columns, 550).map(column => [column.key, column.descp_key])).toEqual([
      ['status', undefined], ['trans_id', 'created_at'], ['amount', undefined], ['curr_code', undefined], ['payment_type', undefined],
    ]);
    const roomy = columnsThatFit(columns, 900);
    expect(keys(roomy)).toContain('created_at');
    expect(roomy.some(column => column.descp_key)).toBe(false);
  });

  it('shows every column when there is room, or room for none', () => {
    const columns = DEFAULT_REPORT_COLUMN_KEYS.map(key => ({ key, label: key, width: '150px' }));
    expect(columnsThatFit(columns, 12 * 150).length).toBe(12);
    expect(columnsThatFit(columns, 100).length).toBe(12);
  });

  it('follows the room without being built again, and keeps the values of every column', () => {
    const [table] = buildTemplateTables([defaultTemplate()], [{ id: '1', mid: 'MID1' }]);
    expect(defaultReportView.width()).toBe(12 * 150);
    expect(table.columns.length).toBe(12);

    defaultReportView.room.set(600);
    expect(keys(table.columns)).toEqual(['status', 'trans_id', 'amount', 'curr_code']);
    expect(table.columns).toBe(table.columns);
    expect(table.rows[0]['mid']).toBe('MID1');
  });

  it('shows all columns of a template that was picked', () => {
    defaultReportView.room.set(600);
    const [table] = buildTemplateTables([{ ...defaultTemplate(), name: 'Default' }], []);
    expect(table.columns.length).toBe(12);
    expect(defaultReportView.width()).toBe(0);
  });
});
