import { ComponentFixture, TestBed } from '@angular/core/testing';

import {
  BIN_IN_NOT_IN_CONFLICT_ERROR,
  BIN_IN_NO_OVERLAP_ERROR,
  BIN_LENGTH_MISMATCH_ERROR,
  BIN_ORDER_ERROR,
  BIN_OR_OVERLAP_ERROR,
  DUPLICATE_CONDITION_ERROR,
  DUPLICATE_OUTER_CONDITION_ERROR,
  DUPLICATE_RULESET_ERROR,
  EMPTY_RULESET_ERROR,
  INVALID_OPERATOR_ERROR,
  ALWAYS_MATCHES_ERROR,
  NEVER_MATCHES_ERROR,
  RuleSetComponent,
  SELECT_CONDITION_ERROR,
  TID_EQ_NE_CONFLICT_ERROR,
  TID_MULTIPLE_EQ_ERROR,
  compareRuleConditions,
  conditionKey,
  operatorsFor,
  validateBinRange,
  validateConditionValue,
  validateRuleConditions
} from './ruleset-routing-rule.component';
import { FieldConfig, QueryBuilderConfig, Rule, RuleSet } from '../../../../../../../../shared/models/rule.model';

describe('RuleSetComponent', () => {
  let component: RuleSetComponent;
  let fixture: ComponentFixture<RuleSetComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [RuleSetComponent]
    })
      .compileComponents();
    fixture = TestBed.createComponent(RuleSetComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('ruleSet', { condition: 'and', rules: [] });
    fixture.componentRef.setInput('config', { fields: [], operators: {} });
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});

// VP-3490: BIN From and BIN To must be the same length (6:6 or 8:8).
describe('BIN range validation', () => {
  const config: QueryBuilderConfig = {
    fields: [{ name: 'BIN Range', value: 'bin', type: 'binrange' }],
    operators: { binrange: ['in', 'not in'] }
  };

  const binRule = (from: string, to: string): Rule => ({ field: 'bin', operator: 'in', value: { from, to } });

  it('accepts 6-digit From with 6-digit To (6:6)', () => {
    expect(validateBinRange({ from: '411111', to: '411199' })).toEqual({ from: '', to: '' });
  });

  it('accepts 8-digit From with 8-digit To (8:8)', () => {
    expect(validateBinRange({ from: '41111100', to: '41119999' })).toEqual({ from: '', to: '' });
  });

  it('rejects 6-digit From with 8-digit To (6:8)', () => {
    expect(validateBinRange({ from: '411111', to: '41119999' })).toEqual({ from: '', to: BIN_LENGTH_MISMATCH_ERROR });
  });

  it('rejects 8-digit From with 6-digit To (8:6)', () => {
    expect(validateBinRange({ from: '41111100', to: '411199' })).toEqual({ from: '', to: BIN_LENGTH_MISMATCH_ERROR });
  });

  // VP-3500: all-zero / leading-zero BINs are not valid card BINs, and each
  // message names the field and says the BIN is invalid.
  it('rejects all-zero BINs and BINs that start with 0', () => {
    expect(validateBinRange({ from: '000000', to: '000000' })).toEqual({
      from: 'Invalid BIN From: cannot be all zeros',
      to: 'Invalid BIN To: cannot be all zeros'
    });
    expect(validateBinRange({ from: '00000000', to: '41119999' })).toEqual({ from: 'Invalid BIN From: cannot be all zeros', to: '' });
    expect(validateBinRange({ from: '411111', to: '012345' })).toEqual({ from: '', to: 'Invalid BIN To: cannot start with 0' });
  });

  it('rejects the 7-digit 0000000 on length first, naming each field', () => {
    expect(validateBinRange({ from: '0000000', to: '0000000' })).toEqual({
      from: 'Invalid BIN From: must be exactly 6 or 8 digits',
      to: 'Invalid BIN To: must be exactly 6 or 8 digits'
    });
  });

  it('rejects non-numeric BINs', () => {
    expect(validateBinRange({ from: '4242a2', to: '424242' })).toEqual({ from: 'Invalid BIN From: only numbers are allowed', to: '' });
  });

  it('still rejects From greater than To when lengths match', () => {
    expect(validateBinRange({ from: '411199', to: '411111' })).toEqual({ from: '', to: BIN_ORDER_ERROR });
  });

  it('blocks save when any rule, including a nested one, has mismatched lengths', () => {
    expect(validateRuleConditions({ condition: 'and', rules: [binRule('411111', '411199')] }, config).binErrors).toBe(false);
    expect(validateRuleConditions({ condition: 'and', rules: [
      binRule('411111', '411199'),
      { condition: 'and', rules: [binRule('41111100', '411199')] }
    ] }, config).binErrors).toBe(true);
  });

  it('shows the mismatch message on blur of BIN To', () => {
    const fixture = TestBed.createComponent(RuleSetComponent);
    const ruleSet = fixture.componentInstance;
    const rule = binRule('411111', '41119999');
    fixture.componentRef.setInput('ruleSet', { condition: 'and', rules: [rule] });
    fixture.componentRef.setInput('config', config);
    ruleSet.onBinToBlur(rule);
    expect(ruleSet.getBinToError(rule)).toBe(BIN_LENGTH_MISMATCH_ERROR);

    // Fixing the length clears the message while typing.
    ruleSet.onBinToChange('411199', rule);
    expect(ruleSet.getBinToError(rule)).toBe('');
  });
});

describe('Rule condition validation', () => {
  const tidField: FieldConfig = {
    name: 'Terminal ID (TID)',
    value: 'tid',
    type: 'string',
    pattern: /^[A-Za-z0-9]+$/,
    patternMessage: 'Terminal ID must contain only letters and numbers'
  };
  const config: QueryBuilderConfig = {
    fields: [
      { name: '--Select Rule--', value: 'selectRule', type: 'string' },
      { name: 'Transaction Amount', value: 'amount', type: 'number' },
      tidField,
      { name: 'BIN Range', value: 'bin', type: 'binrange' }
    ],
    operators: { string: ['='], number: ['='], binrange: ['in'] }
  };

  const tid = (value: string): Rule => ({ field: 'tid', operator: '=', value });
  const group = (...rules: (Rule | RuleSet)[]): RuleSet => ({ condition: 'and', rules });

  function renderErrors(rule: Rule, root: RuleSet): { field: string; value: string } {
    const fixture = TestBed.createComponent(RuleSetComponent);
    fixture.componentRef.setInput('ruleSet', root);
    fixture.componentRef.setInput('config', config);
    return { field: fixture.componentInstance.getFieldError(rule), value: fixture.componentInstance.getValueError(rule) };
  }

  // VP-3495: Terminal ID is alphanumeric only.
  it('accepts an alphanumeric Terminal ID', () => {
    expect(validateConditionValue('TID01abc', tidField)).toBe('');
    expect(validateConditionValue('12345678', tidField)).toBe('');
  });

  it('rejects special characters and spaces in Terminal ID', () => {
    for (const value of ['$#$#$', 'TID-01', 'TID_01', 'TID 01', 'TID@1']) {
      expect(validateConditionValue(value, tidField)).toBe('Terminal ID must contain only letters and numbers');
    }
  });

  it('requires a value', () => {
    expect(validateConditionValue('  ', tidField)).toBe('Value is required');
  });

  // VP-3491: at least one condition, and no incomplete rows or empty rulesets.
  it('reports no conditions for an empty rule', () => {
    expect(validateRuleConditions(group(), config).conditionCount).toBe(0);
  });

  it('flags a row with no condition selected', () => {
    const row: Rule = { field: 'selectRule', operator: '=', value: '' };
    const root = group(tid('T1'), row);
    const check = validateRuleConditions(root, config);
    expect(check).toEqual({ conditionCount: 1, binErrors: false, otherErrors: true });
    expect(renderErrors(row, root).field).toBe(SELECT_CONDITION_ERROR);
  });

  it('flags an empty nested ruleset', () => {
    const nested = group();
    const root = group(tid('T1'), nested);
    expect(validateRuleConditions(root, config).otherErrors).toBe(true);

    const fixture = TestBed.createComponent(RuleSetComponent);
    fixture.componentRef.setInput('ruleSet', nested);
    fixture.componentRef.setInput('config', config);
    expect(fixture.componentInstance.getGroupError()).toBe(EMPTY_RULESET_ERROR);
  });

  // VP-3494: the same condition twice in one group.
  it('flags the second copy of a repeated condition', () => {
    const first = tid('T1');
    const second = tid(' T1 ');
    const root = group(first, second);
    expect(validateRuleConditions(root, config).otherErrors).toBe(true);
    expect(renderErrors(first, root).field).toBe('');
    expect(renderErrors(second, root).field).toBe(DUPLICATE_CONDITION_ERROR);
  });

  // VP-3494 reopen: "x and (x or y)" repeats x, whichever group it is in.
  it('flags a condition repeated inside a nested group', () => {
    const inner = tid('T1');
    const root = group(tid('T1'), { condition: 'or', rules: [inner, tid('T2')] });
    expect(validateRuleConditions(root, config).otherErrors).toBe(true);
    expect(renderErrors(inner, root).field).toBe(DUPLICATE_OUTER_CONDITION_ERROR);
  });

  it('allows the same condition in sibling groups', () => {
    const root: RuleSet = {
      condition: 'or',
      rules: [group(tid('T1'), { field: 'amount', operator: '=', value: 1 }), group(tid('T1'), { field: 'amount', operator: '=', value: 2 })]
    };
    expect(validateRuleConditions(root, config)).toEqual({ conditionCount: 4, binErrors: false, otherErrors: false });
  });

  it('flags a nested ruleset that only repeats a condition of its group', () => {
    const nested: RuleSet = { condition: 'or', rules: [tid('T1')] };
    const root = group(tid('T1'), nested);
    validateRuleConditions(root, config);
    const fixture = TestBed.createComponent(RuleSetComponent);
    fixture.componentRef.setInput('ruleSet', nested);
    fixture.componentRef.setInput('config', config);
    expect(fixture.componentInstance.getGroupError()).toBe(DUPLICATE_RULESET_ERROR);
  });

  // VP-3510: an operator no longer offered for the field (legacy TID "like").
  it('flags an operator the field does not offer, and uses a field\'s own operators', () => {
    const tidOnlyEquals: QueryBuilderConfig = { ...config, fields: config.fields.map(f => (f.value === 'tid' ? { ...f, operators: ['=', '!='] } : f)) };
    expect(operatorsFor(tidOnlyEquals.fields.find(f => f.value === 'tid')!, tidOnlyEquals)).toEqual(['=', '!=']);

    const like: Rule = { field: 'tid', operator: 'like', value: 'T1' };
    const root = group(like);
    expect(validateRuleConditions(root, tidOnlyEquals).otherErrors).toBe(true);
    const fixture = TestBed.createComponent(RuleSetComponent);
    fixture.componentRef.setInput('ruleSet', root);
    fixture.componentRef.setInput('config', tidOnlyEquals);
    expect(fixture.componentInstance.getOperatorError(like)).toBe(INVALID_OPERATOR_ERROR);
    expect(fixture.componentInstance.getSelectedOperator('like', 'tid')).toBeNull();
    expect(fixture.componentInstance.getOperatorOptions('tid').map(o => o.id)).toEqual(['=', '!=']);

    fixture.componentInstance.onOperatorChange({ id: '=', itemName: '=' }, like);
    expect(fixture.componentInstance.getOperatorError(like)).toBe('');
    expect(validateRuleConditions(root, tidOnlyEquals).otherErrors).toBe(false);
  });

  it('matches condition sets regardless of order', () => {
    const a: RuleSet = group(tid('T1'), { field: 'amount', operator: '=', value: 100 });
    const b: RuleSet = group({ field: 'amount', operator: '=', value: '100' }, tid('T1'));
    expect(conditionKey(a)).toBe(conditionKey(b));
    expect(conditionKey(a)).not.toBe(conditionKey(group(tid('T1'))));
  });

  it('gives one condition the same key under AND, under OR and nested', () => {
    const key = conditionKey(group(tid('T1')));
    expect(conditionKey({ condition: 'or', rules: [tid('T1')] })).toBe(key);
    expect(conditionKey(group({ condition: 'or', rules: [tid('T1')] }))).toBe(key);
    expect(conditionKey(group(tid('T1'), group(tid('T2'))))).toBe(conditionKey(group(tid('T2'), tid('T1'))));
    expect(conditionKey({ condition: 'or', rules: [tid('T1'), tid('T2')] })).not.toBe(conditionKey(group(tid('T1'), tid('T2'))));
  });

  it('gives a 6-digit BIN and the 8-digit range it covers the same key', () => {
    const bin = (from: string, to: string): Rule => ({ field: 'bin', operator: 'in', value: { from, to } });
    expect(conditionKey(bin('424242', '424242'))).toBe(conditionKey(bin('42424200', '42424299')));
    expect(conditionKey(bin('424242', '424242'))).not.toBe(conditionKey(bin('424243', '424243')));
  });
});

// VP-3497: a BIN range cannot be both 'in' and 'not in' within an AND rule.
describe('BIN in / not in conflicts', () => {
  const config: QueryBuilderConfig = {
    fields: [
      { name: 'Terminal ID (TID)', value: 'tid', type: 'string' },
      { name: 'BIN Range', value: 'bin', type: 'binrange' }
    ],
    operators: { string: ['='], binrange: ['in', 'not in'] }
  };

  const bin = (operator: 'in' | 'not in', from: string, to: string): Rule => ({ field: 'bin', operator, value: { from, to } });
  const tid: Rule = { field: 'tid', operator: '=', value: 'TID1' };

  function operatorError(rule: Rule, root: RuleSet): string {
    const fixture = TestBed.createComponent(RuleSetComponent);
    fixture.componentRef.setInput('ruleSet', root);
    fixture.componentRef.setInput('config', config);
    return fixture.componentInstance.getOperatorError(rule);
  }

  it('rejects the same range as both not in and in under AND (ticket example)', () => {
    const excluded = bin('not in', '424242', '424242');
    const included = bin('in', '424242', '424242');
    const root: RuleSet = { condition: 'and', rules: [excluded, { ...tid }, included] };

    expect(validateRuleConditions(root, config).otherErrors).toBe(true);
    expect(operatorError(included, root)).toBe(BIN_IN_NOT_IN_CONFLICT_ERROR);
    expect(operatorError(excluded, root)).toBe('');
  });

  it('rejects an in range that lies inside a wider not in range, including 6 vs 8 digits', () => {
    const inside = bin('in', '42424210', '42424220');
    const root: RuleSet = { condition: 'and', rules: [bin('not in', '424242', '424242'), inside] };
    validateRuleConditions(root, config);
    expect(operatorError(inside, root)).toBe(BIN_IN_NOT_IN_CONFLICT_ERROR);
  });

  it('allows ranges that only partly overlap', () => {
    const root: RuleSet = { condition: 'and', rules: [bin('not in', '424242', '424250'), bin('in', '424245', '424260')] };
    expect(validateRuleConditions(root, config).otherErrors).toBe(false);
  });

  // Every card is either in or not in a range, so this selects nothing.
  it('rejects the same range as in and not in under OR: it matches every card', () => {
    const root: RuleSet = { condition: 'or', rules: [bin('not in', '424242', '424242'), bin('in', '424242', '424242')] };
    const check = validateRuleConditions(root, config);
    expect(check.otherErrors).toBe(true);
    expect(check.ruleError).toBe(ALWAYS_MATCHES_ERROR);
  });

  it('checks across nested AND groups, and into OR groups', () => {
    const nestedIn = bin('in', '424242', '424242');
    const andRoot: RuleSet = { condition: 'and', rules: [bin('not in', '424242', '424242'), { condition: 'and', rules: [nestedIn] }] };
    validateRuleConditions(andRoot, config);
    expect(operatorError(nestedIn, andRoot)).toBe(BIN_IN_NOT_IN_CONFLICT_ERROR);

    // "not in X and (in X or TID1)": the in X row can never match.
    const orIn = bin('in', '424242', '424242');
    const orRoot: RuleSet = { condition: 'and', rules: [bin('not in', '424242', '424242'), { condition: 'or', rules: [orIn, { ...tid }] }] };
    expect(validateRuleConditions(orRoot, config).otherErrors).toBe(true);
    expect(operatorError(orIn, orRoot)).toBe(BIN_IN_NOT_IN_CONFLICT_ERROR);
  });

  // VP-3494 relaxed: a 'not in' outside the 'in' range excludes nothing, so it
  // is redundant rather than wrong and must not block saving.
  it('allows a not in range that lies outside the in range (in 424242 and not in 424243)', () => {
    const included = bin('in', '424242', '424242');
    const excluded = bin('not in', '424243', '424243');
    const root: RuleSet = { condition: 'and', rules: [included, excluded] };

    expect(validateRuleConditions(root, config).otherErrors).toBe(false);
    expect(operatorError(excluded, root)).toBe('');
    expect(operatorError(included, root)).toBe('');
  });

  it('allows a not in range inside the in range (a range with a hole)', () => {
    const root: RuleSet = { condition: 'and', rules: [bin('in', '424240', '424249'), bin('not in', '424243', '424243')] };
    expect(validateRuleConditions(root, config).otherErrors).toBe(false);
  });

  it('allows a not in range on its own', () => {
    const root: RuleSet = { condition: 'and', rules: [bin('not in', '424243', '424243'), { ...tid }] };
    expect(validateRuleConditions(root, config).otherErrors).toBe(false);
  });

  it('rejects two in ranges that do not overlap under AND, but allows them under OR', () => {
    const first = bin('in', '424242', '424242');
    const second = bin('in', '424243', '424243');
    const andRoot: RuleSet = { condition: 'and', rules: [first, second] };
    validateRuleConditions(andRoot, config);
    expect(operatorError(second, andRoot)).toBe(BIN_IN_NO_OVERLAP_ERROR);
    expect(operatorError(first, andRoot)).toBe('');

    const orRoot: RuleSet = { condition: 'or', rules: [bin('in', '424242', '424242'), bin('in', '424243', '424243')] };
    expect(validateRuleConditions(orRoot, config).otherErrors).toBe(false);
  });

  it('allows in ranges that overlap under AND, and no longer flags a not in outside the overlap', () => {
    const excluded = bin('not in', '424240', '424241');
    const root: RuleSet = { condition: 'and', rules: [bin('in', '424240', '424249'), bin('in', '424242', '424260'), excluded] };
    validateRuleConditions(root, config);
    // The in rows overlap on 424242-424249; 424240-424241 is outside it, so the
    // not in is redundant but allowed (VP-3494 relaxed).
    expect(operatorError(excluded, root)).toBe('');
  });
});

// VP-3494 reopen: duplicates must be refused in OR groups as well as AND.
describe('BIN rows joined by OR', () => {
  const config: QueryBuilderConfig = {
    fields: [
      { name: 'Terminal ID (TID)', value: 'tid', type: 'string' },
      { name: 'BIN Range', value: 'bin', type: 'binrange' }
    ],
    operators: { string: ['='], binrange: ['in', 'not in'] }
  };

  const bin = (from: string, to: string, operator: 'in' | 'not in' = 'in'): Rule => ({ field: 'bin', operator, value: { from, to } });
  const tid: Rule = { field: 'tid', operator: '=', value: 'TID1' };

  function errorsOf(rule: Rule, root: RuleSet): { field: string; operator: string } {
    const fixture = TestBed.createComponent(RuleSetComponent);
    fixture.componentRef.setInput('ruleSet', root);
    fixture.componentRef.setInput('config', config);
    return { field: fixture.componentInstance.getFieldError(rule), operator: fixture.componentInstance.getOperatorError(rule) };
  }

  it('flags the same BIN range twice in an OR group', () => {
    const second = bin('424242', '424242');
    const root: RuleSet = { condition: 'or', rules: [bin('424242', '424242'), second] };
    expect(validateRuleConditions(root, config).otherErrors).toBe(true);
    expect(errorsOf(second, root).field).toBe(DUPLICATE_CONDITION_ERROR);
  });

  it('flags the same BIN range twice in an OR group nested in AND (ticket screenshot shape)', () => {
    const second = bin('424242', '424242');
    const root: RuleSet = { condition: 'and', rules: [{ ...tid }, bin('411111', '411111'), { condition: 'or', rules: [bin('424242', '424242'), second] }] };
    expect(validateRuleConditions(root, config).otherErrors).toBe(true);
    expect(errorsOf(second, root).field).toBe(DUPLICATE_CONDITION_ERROR);
  });

  it('flags a BIN range that is already in the enclosing AND group', () => {
    const inner = bin('411111', '411111');
    const root: RuleSet = { condition: 'and', rules: [bin('411111', '411111'), { condition: 'or', rules: [inner, bin('424242', '424242')] }] };
    expect(validateRuleConditions(root, config).otherErrors).toBe(true);
    expect(errorsOf(inner, root).field).toBe(DUPLICATE_OUTER_CONDITION_ERROR);
  });

  it('flags the same BIN written as 6 and as 8 digits in an OR group', () => {
    const second = bin('42424200', '42424299');
    const root: RuleSet = { condition: 'or', rules: [bin('424242', '424242'), second] };
    expect(validateRuleConditions(root, config).otherErrors).toBe(true);
    expect(errorsOf(second, root).field).toBe(DUPLICATE_CONDITION_ERROR);
  });

  it('flags overlapping in ranges under OR, including in a nested OR group', () => {
    const inside = bin('424243', '424243');
    const root: RuleSet = { condition: 'or', rules: [bin('424240', '424249'), inside] };
    expect(validateRuleConditions(root, config).otherErrors).toBe(true);
    expect(errorsOf(inside, root).operator).toBe(BIN_OR_OVERLAP_ERROR);

    const nested = bin('424245', '424260');
    const nestedRoot: RuleSet = { condition: 'or', rules: [bin('424240', '424249'), { condition: 'or', rules: [nested, { ...tid }] }] };
    validateRuleConditions(nestedRoot, config);
    expect(errorsOf(nested, nestedRoot).operator).toBe(BIN_OR_OVERLAP_ERROR);
  });

  it('allows different, non-overlapping BIN ranges under OR', () => {
    const root: RuleSet = { condition: 'or', rules: [bin('424242', '424242'), bin('424243', '424243'), bin('411111', '411199')] };
    expect(validateRuleConditions(root, config)).toEqual({ conditionCount: 3, binErrors: false, otherErrors: false });
  });

  // "not in 424240-424249 or not in 424243" is just "not in 424243".
  it('allows a not in row under OR that the other not in row already covers (redundant, not wrong)', () => {
    const wide = bin('424240', '424249', 'not in');
    const root: RuleSet = { condition: 'or', rules: [wide, bin('424243', '424243', 'not in')] };
    expect(validateRuleConditions(root, config).otherErrors).toBe(false);
    expect(errorsOf(wide, root).field).toBe('');
  });

  it('rejects not in ranges under OR that do not overlap: together they match every card', () => {
    const root: RuleSet = { condition: 'or', rules: [bin('424242', '424242', 'not in'), bin('411111', '411111', 'not in')] };
    expect(validateRuleConditions(root, config).ruleError).toBe(ALWAYS_MATCHES_ERROR);
  });

  // "in 411111 or not in 424242": 411111 is already not in 424242.
  it('allows an in row under OR that a not in row already covers (redundant, not wrong)', () => {
    const covered = bin('411111', '411111');
    const root: RuleSet = { condition: 'or', rules: [covered, bin('424242', '424242', 'not in')] };
    expect(validateRuleConditions(root, config).otherErrors).toBe(false);
    expect(errorsOf(covered, root).field).toBe('');
  });

  it('allows not in X under OR next to an in range inside X (all but X, except part of it)', () => {
    const root: RuleSet = { condition: 'or', rules: [bin('424240', '424249', 'not in'), bin('424243', '424243')] };
    expect(validateRuleConditions(root, config).otherErrors).toBe(false);
  });
});

// VP-3494 reopen: one rule against another saved rule of the merchant.
describe('compareRuleConditions', () => {
  const bin = (from: string, to: string, operator: 'in' | 'not in' = 'in'): Rule => ({ field: 'bin', operator, value: { from, to } });
  const tid = (value: string): Rule => ({ field: 'tid', operator: '=', value });
  const and = (...rules: (Rule | RuleSet)[]): RuleSet => ({ condition: 'and', rules });
  const or = (...rules: (Rule | RuleSet)[]): RuleSet => ({ condition: 'or', rules });

  it('finds a single BIN rule the same under AND and under OR', () => {
    expect(compareRuleConditions(and(bin('424242', '424242')), or(bin('424242', '424242')))).toBe('same');
  });

  it('finds 6- and 8-digit spellings of a BIN the same', () => {
    expect(compareRuleConditions(and(bin('424242', '424242')), and(bin('42424200', '42424299')))).toBe('same');
  });

  it('finds overlapping BIN ranges with otherwise equal conditions overlapping', () => {
    expect(compareRuleConditions(and(bin('424242', '424245')), and(bin('424243', '424243')))).toBe('overlapping');
    expect(compareRuleConditions(and(tid('T1'), bin('424240', '424249')), and(bin('424245', '424260'), tid('T1')))).toBe('overlapping');
  });

  it('finds a rule that is one OR-alternative of another overlapping', () => {
    expect(compareRuleConditions(or(bin('424242', '424242'), bin('411111', '411111')), and(bin('424242', '424242')))).toBe('overlapping');
    expect(compareRuleConditions(and(tid('T1'), or(bin('424242', '424242'), bin('411111', '411111'))), and(tid('T1'), bin('411111', '411111')))).toBe('overlapping');
  });

  it('keeps different BIN ranges apart (VP-3494 first reopen: 424242 vs 424243)', () => {
    expect(compareRuleConditions(and(bin('424242', '424242')), and(bin('424243', '424243')))).toBeNull();
    expect(compareRuleConditions(or(bin('424242', '424242')), or(bin('424243', '424243')))).toBeNull();
  });

  it('keeps rules apart that differ in a condition other than the BIN range', () => {
    expect(compareRuleConditions(and(bin('424242', '424242'), tid('T1')), and(bin('424242', '424242'), tid('T2')))).toBeNull();
    // A narrower rule (only terminal T1) is a different rule, not a copy.
    expect(compareRuleConditions(and(bin('424242', '424242')), and(bin('424242', '424242'), tid('T1')))).toBeNull();
    expect(compareRuleConditions(and(bin('424242', '424242', 'not in')), and(bin('424243', '424243', 'not in')))).toBeNull();
  });
});

// VP-3494 follow-up (screenshot): a contradiction split across a nested OR.
describe('BIN conflicts across nested groups', () => {
  const config: QueryBuilderConfig = {
    fields: [
      { name: 'Terminal ID (TID)', value: 'tid', type: 'string' },
      { name: 'BIN Range', value: 'bin', type: 'binrange' }
    ],
    operators: { string: ['='], binrange: ['in', 'not in'] }
  };
  const bin = (operator: 'in' | 'not in', from: string, to: string): Rule => ({ field: 'bin', operator, value: { from, to } });
  const tid: Rule = { field: 'tid', operator: '=', value: 'TID1' };

  function operatorError(rule: Rule, root: RuleSet): string {
    const fixture = TestBed.createComponent(RuleSetComponent);
    fixture.componentRef.setInput('ruleSet', root);
    fixture.componentRef.setInput('config', config);
    return fixture.componentInstance.getOperatorError(rule);
  }

  it('rejects not in X AND (OR: in X) — the screenshot rule', () => {
    const included = bin('in', '41111111', '41111111');
    const root: RuleSet = { condition: 'and', rules: [bin('not in', '41111111', '41111111'), { condition: 'or', rules: [included] }] };
    expect(validateRuleConditions(root, config).otherErrors).toBe(true);
    expect(operatorError(included, root)).toBe(BIN_IN_NOT_IN_CONFLICT_ERROR);
  });

  it('rejects the same contradiction with the rows the other way round', () => {
    const excluded = bin('not in', '41111111', '41111111');
    const root: RuleSet = { condition: 'and', rules: [bin('in', '41111111', '41111111'), { condition: 'or', rules: [excluded] }] };
    validateRuleConditions(root, config);
    expect(operatorError(root.rules[0] as Rule, root)).toBe(BIN_IN_NOT_IN_CONFLICT_ERROR);
  });

  it('rejects an in range under OR that no card can reach past the outer AND', () => {
    const unreachable = bin('in', '411111', '411111');
    const root: RuleSet = { condition: 'and', rules: [bin('in', '424240', '424249'), { condition: 'or', rules: [bin('in', '424242', '424242'), unreachable] }] };
    validateRuleConditions(root, config);
    expect(operatorError(unreachable, root)).toBe(BIN_IN_NO_OVERLAP_ERROR);
  });

  it('allows a not in under OR that is outside the outer in range (redundant, not wrong)', () => {
    const useless = bin('not in', '424243', '424243');
    const root: RuleSet = { condition: 'and', rules: [bin('in', '424242', '424242'), { condition: 'or', rules: [useless, { ...tid }] }] };
    validateRuleConditions(root, config);
    expect(operatorError(useless, root)).toBe('');
  });

  it('still allows valid nested combinations', () => {
    const ok = (root: RuleSet) => expect(validateRuleConditions(root, config).otherErrors).toBe(false);
    // A hole in a range, written with a nested group.
    ok({ condition: 'and', rules: [bin('in', '424240', '424249'), { condition: 'or', rules: [bin('not in', '424243', '424243'), { ...tid }] }] });
    // Either of two ranges, with a hole in the first.
    ok({ condition: 'and', rules: [bin('not in', '424243', '424243'), { condition: 'or', rules: [bin('in', '424240', '424249'), bin('in', '411111', '411111')] }] });
    // One range, or another range on one terminal.
    ok({ condition: 'or', rules: [bin('in', '424242', '424242'), { condition: 'and', rules: [bin('in', '411111', '411111'), { ...tid }] }] });
  });
});

// Checks on what a whole rule means (found by comparing the validator with a
// brute-force evaluation of thousands of random rules).
describe('Rule meaning', () => {
  const config: QueryBuilderConfig = {
    fields: [
      { name: 'Terminal ID (TID)', value: 'tid', type: 'string', operators: ['=', '!='] },
      { name: 'BIN Range', value: 'bin', type: 'binrange' },
      { name: 'Transaction Amount', value: 'amount', type: 'number' },
      { name: 'Day Limit Amount', value: 'total_amount', type: 'number' },
      { name: 'Customer Email', value: 'customer_email', type: 'string' }
    ],
    operators: { string: ['=', '!=', 'contains', 'like'], binrange: ['in', 'not in'], number: ['=', '!=', '<', '<=', '>', '>='] }
  };
  const tid = (operator: string, value: string): Rule => ({ field: 'tid', operator, value });
  const amount = (operator: string, value: number): Rule => ({ field: 'amount', operator, value });
  const bin = (from: string, to: string, operator = 'in'): Rule => ({ field: 'bin', operator, value: { from, to } });
  const and = (...rules: (Rule | RuleSet)[]): RuleSet => ({ condition: 'and', rules });
  const or = (...rules: (Rule | RuleSet)[]): RuleSet => ({ condition: 'or', rules });
  const fieldError = (rule: Rule, root: RuleSet) => {
    const fixture = TestBed.createComponent(RuleSetComponent);
    fixture.componentRef.setInput('ruleSet', root);
    fixture.componentRef.setInput('config', config);
    return fixture.componentInstance.getFieldError(rule);
  };

  it('rejects two different Terminal IDs joined by AND: it never matches', () => {
    expect(validateRuleConditions(and(tid('=', 'T1'), tid('=', 'T2')), config).ruleError).toBe(NEVER_MATCHES_ERROR);
    expect(validateRuleConditions(and(tid('=', 'T1'), tid('!=', 'T1')), config).ruleError).toBe(NEVER_MATCHES_ERROR);
  });

  it('rejects TID = T1 or TID != T1: it matches every transaction', () => {
    expect(validateRuleConditions(or(tid('=', 'T1'), tid('!=', 'T1')), config).ruleError).toBe(ALWAYS_MATCHES_ERROR);
  });

  it('allows TID != T2 next to TID = T1 under AND (redundant, not wrong)', () => {
    const needless = tid('!=', 'T2');
    const root = and(tid('=', 'T1'), needless);
    expect(validateRuleConditions(root, config).otherErrors).toBe(false);
    expect(fieldError(needless, root)).toBe('');
  });

  it('rejects amount > 100 and amount < 50, but allows a redundant amount > 50 next to amount > 100', () => {
    expect(validateRuleConditions(and(amount('>', 100), amount('<', 50)), config).ruleError).toBe(NEVER_MATCHES_ERROR);
    const needless = amount('>', 50);
    const root = and(amount('>', 100), needless);
    expect(validateRuleConditions(root, config).otherErrors).toBe(false);
    expect(fieldError(needless, root)).toBe('');
  });

  it('rejects amount > 100 or amount < 200: every order has an amount', () => {
    expect(validateRuleConditions(or(amount('>', 100), amount('<', 200)), config).ruleError).toBe(ALWAYS_MATCHES_ERROR);
  });

  it('allows the same for a number an order may not have (Day Limit Amount)', () => {
    const limit = (operator: string, value: number): Rule => ({ field: 'total_amount', operator, value });
    expect(validateRuleConditions(or(limit('>', 100), limit('<', 200)), config).otherErrors).toBe(false);
  });

  it('allows a range inside another range under AND (the wider one is redundant, not wrong)', () => {
    const wide = bin('424240', '424249');
    const root = and(wide, bin('424242', '424242'));
    expect(validateRuleConditions(root, config).otherErrors).toBe(false);
    expect(fieldError(wide, root)).toBe('');
  });

  it('allows a nested ruleset that changes nothing (redundant, not wrong)', () => {
    // Every amount over 500 is also over 100, so the OR always holds.
    const nested = or(amount('>', 100), tid('=', 'T2'));
    const root = and(amount('>', 500), nested);
    expect(validateRuleConditions(root, config).otherErrors).toBe(false);
    const fixture = TestBed.createComponent(RuleSetComponent);
    fixture.componentRef.setInput('ruleSet', nested);
    fixture.componentRef.setInput('config', config);
    expect(fixture.componentInstance.getGroupError()).toBe('');
  });

  it('never calls a condition it cannot evaluate needless (contains is left alone)', () => {
    const root = and({ field: 'customer_email', operator: 'contains', value: 'a' }, { field: 'customer_email', operator: 'contains', value: 'ab' });
    expect(validateRuleConditions(root, config).otherErrors).toBe(false);
  });

  it('accepts ordinary rules', () => {
    for (const root of [
      and(bin('424242', '424245'), tid('=', 'T1')),
      and(amount('>', 100), amount('<', 500), bin('424242', '424242')),
      or(and(tid('=', 'T1'), amount('>', 100)), and(tid('=', 'T2'), amount('>', 500))),
      and(bin('424240', '424249'), bin('424243', '424243', 'not in'))
    ]) {
      expect(validateRuleConditions(root, config).otherErrors).toBe(false);
    }
  });
});

describe('compareRuleConditions with config', () => {
  const config: QueryBuilderConfig = {
    fields: [
      { name: 'TID', value: 'tid', type: 'string', operators: ['=', '!='] },
      { name: 'BIN Range', value: 'bin', type: 'binrange' }
    ],
    operators: { binrange: ['in', 'not in'] }
  };
  const bin = (from: string, to: string, operator = 'in'): Rule => ({ field: 'bin', operator, value: { from, to } });
  const tid = (value: string): Rule => ({ field: 'tid', operator: '=', value });

  it('finds rules written differently but matching the same transactions the same', () => {
    // (A or B) and T  ==  (A and T) or (B and T)
    const a: RuleSet = { condition: 'and', rules: [{ condition: 'or', rules: [bin('424242', '424242'), bin('411111', '411111')] }, tid('T1')] };
    const b: RuleSet = { condition: 'or', rules: [
      { condition: 'and', rules: [bin('424242', '424242'), tid('T1')] },
      { condition: 'and', rules: [bin('411111', '411111'), tid('T1')] }
    ] };
    expect(compareRuleConditions(a, b)).not.toBe('same');
    expect(compareRuleConditions(a, b, config)).toBe('same');
  });
});

// A transaction has one Terminal ID, so TID rows joined by AND can contradict
// each other, like BIN in / not in (screenshot: = 12345 with != 12345).
describe('Terminal ID conflicts', () => {
  const config: QueryBuilderConfig = {
    fields: [
      { name: 'Terminal ID (TID)', value: 'tid', type: 'string', operators: ['=', '!='], singleValue: true },
      { name: 'BIN Range', value: 'bin', type: 'binrange' }
    ],
    operators: { string: ['=', '!='], binrange: ['in', 'not in'] }
  };
  const tid = (operator: '=' | '!=', value: string): Rule => ({ field: 'tid', operator, value });
  const bin = (from: string, to: string): Rule => ({ field: 'bin', operator: 'in', value: { from, to } });

  function operatorError(rule: Rule, root: RuleSet): string {
    const fixture = TestBed.createComponent(RuleSetComponent);
    fixture.componentRef.setInput('ruleSet', root);
    fixture.componentRef.setInput('config', config);
    return fixture.componentInstance.getOperatorError(rule);
  }

  it('flags both rows when the same Terminal ID is = and !=', () => {
    const equal = tid('=', '12345');
    const notEqual = tid('!=', ' 12345 ');
    const root: RuleSet = { condition: 'and', rules: [equal, notEqual] };
    expect(validateRuleConditions(root, config).otherErrors).toBe(true);
    expect(operatorError(equal, root)).toBe(TID_EQ_NE_CONFLICT_ERROR);
    expect(operatorError(notEqual, root)).toBe(TID_EQ_NE_CONFLICT_ERROR);
  });

  it('flags the contradiction when split across a nested OR group (screenshot shape)', () => {
    const equal = tid('=', '12345');
    const outerNotEqual = tid('!=', '12345');
    const innerNotEqual = tid('!=', '12345');
    const root: RuleSet = {
      condition: 'and',
      rules: [equal, bin('411111', '411111'), { condition: 'or', rules: [bin('424242', '424242'), innerNotEqual] }, outerNotEqual]
    };
    expect(validateRuleConditions(root, config).otherErrors).toBe(true);
    expect(operatorError(equal, root)).toBe(TID_EQ_NE_CONFLICT_ERROR);
    expect(operatorError(outerNotEqual, root)).toBe(TID_EQ_NE_CONFLICT_ERROR);
    expect(operatorError(innerNotEqual, root)).toBe(TID_EQ_NE_CONFLICT_ERROR);
  });

  it('flags a second, different Terminal ID joined by AND, but not under OR', () => {
    const first = tid('=', 'T1');
    const second = tid('=', 'T2');
    const andRoot: RuleSet = { condition: 'and', rules: [first, second] };
    expect(validateRuleConditions(andRoot, config).otherErrors).toBe(true);
    expect(operatorError(first, andRoot)).toBe('');
    expect(operatorError(second, andRoot)).toBe(TID_MULTIPLE_EQ_ERROR);

    const orRoot: RuleSet = { condition: 'or', rules: [tid('=', 'T1'), tid('=', 'T2')] };
    expect(validateRuleConditions(orRoot, config)).toEqual({ conditionCount: 2, binErrors: false, otherErrors: false });
  });

  it('allows = and != on different Terminal IDs, and != alone', () => {
    const ok = (root: RuleSet) => expect(validateRuleConditions(root, config).otherErrors).toBe(false);
    ok({ condition: 'and', rules: [tid('=', 'T1'), tid('!=', 'T2')] });
    ok({ condition: 'and', rules: [tid('!=', 'T1'), tid('!=', 'T2')] });
    ok({ condition: 'and', rules: [tid('!=', 'T1'), bin('424242', '424242')] });
    // "T1, or (not T1 ... )" style alternatives are not an AND contradiction.
    ok({ condition: 'or', rules: [tid('=', 'T1'), tid('!=', 'T2')] });
  });
});
