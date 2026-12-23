import { csvCell, toCsv } from './csv.util';
import { fromMinorUnits } from './money.util';

interface Row {
  id: string;
  amount: number;
  note: string | null;
}

describe('csv util', () => {
  it('quotes per RFC 4180', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
  });

  it('neutralises spreadsheet formulas but keeps numbers', () => {
    expect(csvCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(csvCell('+44 20')).toBe("'+44 20");
    expect(csvCell('@cmd')).toBe("'@cmd");
    expect(csvCell('-1+1')).toBe("'-1+1");
    expect(csvCell('-12.50')).toBe('-12.50');
    expect(csvCell(-5)).toBe('-5');
  });

  it('builds a header line and one line per row', () => {
    const rows: Row[] = [
      { id: 'pay_1', amount: 1500, note: 'ok' },
      { id: 'pay_2', amount: 250, note: null },
    ];
    const csv = toCsv(rows, [
      { key: 'id', label: 'Transaction ID' },
      { key: 'amount', label: 'Amount', format: (row) => fromMinorUnits(row.amount) },
      { key: 'note', label: 'Note, if any' },
    ]);
    expect(csv).toBe('Transaction ID,Amount,"Note, if any"\r\npay_1,15.00,ok\r\npay_2,2.50,');
  });
});
