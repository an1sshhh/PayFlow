import { BinRangeValue, FieldConfig, QueryBuilderConfig, Rule, RuleSet } from '../../../../../shared/models/rule.model';

/** What a routing rule can look at. The values are what is stored; the names are only shown. */
export function routingConfig(): QueryBuilderConfig {
  return {
    fields: [
      { name: 'Select condition', value: 'selectRule', type: 'string' },
      { name: 'Transaction amount', value: 'amount', type: 'number' },
      { name: "Day limit amount", value: 'total_amount', type: 'number' },
      {
        name: "Payment method",
        value: 'payment_type',
        type: "category",
        options: [
          { name: "Debit card", value: "DC" },
          { name: "Credit card", value: "CC" },
          { name: "UPI", value: "UPI" },
          { name: "Wallet", value: "WL" },
          { name: "Net banking", value: "NETBANKING" },
        ]
      },
      {
        name: "Mode of payment",
        value: 'modeOfPayment',
        type: "category",
        options: []
      },
      { name: "Customer email", value: 'customer_email', type: "string" },
      { name: "Number of orders", value: 'noOfOrders', type: "number" },
      {
        name: "Acquirer success ratio",
        value: 'acquirerSuccessRatio',
        type: "number"
      },
      { name: "Time span", value: 'timeSpan', type: "number" },
      { name: "Success ratio", value: 'success_ratio', type: "number" },
      {
        name: "Acquirer TDR",
        value: 'acquirerTdr',
        type: "category",
        options: [
          { name: "Lowest", value: "Lowest" },
          { name: "Highest", value: "Highest" },
        ]
      },
      { name: "Failed transactions", value: 'failedTransactions', type: "number" },
      { name: "Currency code", value: 'currency_code', type: "string" },
      { name: "Supplier code", value: 'supplier_code', type: "string" },
      { name: "Additional info key", value: 'additional_info_key', type: "string" },
      { name: "Additional info value", value: 'additional_info_value', type: "string" },
      {
        name: "Terminal ID (TID)",
        value: 'tid',
        type: "string",
        pattern: /^[A-Za-z0-9]+$/,
        patternMessage: 'Terminal ID must contain only letters and numbers',
        // A TID is matched whole: partial matches (contains / like) would
        // route other terminals whose ID happens to include it.
        operators: ['=', '!='],
        singleValue: true
      },
      { name: "BIN range", value: 'bin', type: "binrange" }
    ],
    operators: {
      number: ['=', '!=', '<', '<=', '>', '>='],
      string: ['=', '!=', 'contains', 'like'],
      boolean: ['=', '!='],
      category: ['=', '!=', 'in', 'not in'],
      // A BIN rule always matches against a span, so it is only ever
      // "inside the range" or "outside the range".
      binrange: ['in', 'not in']
    }
  };
}

/** "is above" for `>`. A BIN range is a span rather than a list. */
export function operatorWords(operator: string, field?: FieldConfig): string {
  if (field?.type === 'binrange') return operator === 'not in' ? 'is outside' : 'is within';
  const words: Record<string, string> = {
    '=': 'is', '!=': 'is not', '<': 'is below', '<=': 'is at most', '>': 'is above', '>=': 'is at least',
    contains: 'contains', like: 'is like', in: 'is one of', 'not in': 'is not one of',
  };
  return words[operator] ?? operator;
}

function valueWords(value: unknown, field?: FieldConfig): string {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const { from, to } = value as Partial<BinRangeValue>;
    return from && to ? `${from} to ${to}` : '';
  }
  const values = (Array.isArray(value) ? value : [value]).filter(item => item !== undefined && item !== null && item !== '');
  return values.map(item => field?.options?.find(option => option.value === item)?.name
    ?? (field?.type === 'number' && Number.isFinite(Number(item)) ? Number(item).toLocaleString('en-IN') : String(item))).join(', ');
}

/** "Payment method" inside a sentence; "BIN range" stays as it is. */
function inSentence(name: string): string {
  return /^[A-Z][a-z]/.test(name) ? name[0].toLowerCase() + name.slice(1) : name;
}

/** "transaction amount is above 5,000 and payment method is UPI". Conditions that are not filled in yet are left out. */
export function ruleInWords(query: RuleSet | undefined, inner = false): string {
  const { fields } = routingConfig();
  const parts = (query?.rules ?? []).map((entry: Rule | RuleSet) => {
    if ('rules' in entry && Array.isArray(entry.rules)) return ruleInWords(entry as RuleSet, true);
    const { field: name, operator, value } = entry as Rule;
    const field = fields.find(known => known.value === name);
    const words = valueWords(value, field);
    return !name || name === 'selectRule' || !words ? '' : `${field ? inSentence(field.name) : name} ${operatorWords(operator, field)} ${words}`;
  }).filter(Boolean);
  const text = parts.join(query?.condition === 'or' ? ' or ' : ' and ');
  return inner && parts.length > 1 ? `(${text})` : text;
}
