import { RuleSet } from '../../../../../shared/models/rule.model';
import { ruleInWords } from './routing-words';

const words = (query: unknown): string => ruleInWords(query as RuleSet);

describe('ruleInWords', () => {
  it('reads conditions and groups as one sentence', () => {
    expect(words({ condition: 'and', rules: [
      { field: 'amount', operator: '>', value: 5000 },
      { condition: 'or', rules: [{ field: 'payment_type', operator: '=', value: 'CC' }, { field: 'payment_type', operator: '=', value: 'UPI' }] },
    ] })).toBe('transaction amount is above 5,000 and (payment method is Credit card or payment method is UPI)');
  });

  it('reads a BIN range as a span and leaves out what is not filled in', () => {
    expect(words({ condition: 'and', rules: [
      { field: 'bin', operator: 'not in', value: { from: '411111', to: '411119' } },
      { field: 'selectRule', operator: '=', value: '' },
      { condition: 'and', rules: [] },
    ] })).toBe('BIN range is outside 411111 to 411119');
    expect(words(undefined)).toBe('');
  });

  it('shows a stored condition it does not know as it is', () => {
    expect(words({ condition: 'and', rules: [{ field: 'old_field', operator: '~', value: 'x' }] })).toBe('old_field ~ x');
  });
});
