export interface Rule {
    field: string;
    operator: string;
    value: any;
}

export interface RuleSet {
    condition: 'and' | 'or';
    rules: Array<Rule | RuleSet>;
}

export interface FieldOption {
    name: string;
    value: string;
}

export interface FieldConfig {
    name: string;            // display label
    value: string;           // field key
    type: 'number' | 'string' | 'boolean' | 'category' | 'binrange';
    options?: FieldOption[]; // for category/boolean fields
    pattern?: RegExp;        // allowed characters for string fields
    patternMessage?: string; // shown when the value does not match `pattern`
    operators?: string[];    // replaces the operators of `type` for this field only
    singleValue?: boolean;   // a transaction has exactly one value (e.g. its Terminal ID), so AND-ed = / != rows on it can contradict each other
}

/**
 * Value shape for a 'binrange' rule. A single BIN is expressed by putting the
 * same BIN in both ends, matching the bin_from/bin_to convention used by
 * merchantBinConfig.
 */
export interface BinRangeValue {
    from: string;
    to: string;
}

export interface QueryBuilderConfig {
    fields: FieldConfig[];
    operators: Record<string, string[]>;
}
