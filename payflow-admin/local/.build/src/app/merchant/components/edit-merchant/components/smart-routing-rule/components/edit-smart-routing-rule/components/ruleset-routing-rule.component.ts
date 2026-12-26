import { Component, input, output } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { Rule, RuleSet, QueryBuilderConfig, FieldConfig, BinRangeValue } from '../../../../../../../../shared/models/rule.model';
import { VmsSelectComponent, VmsSelectOption } from '../../../../../../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsInputComponent } from '../../../../../../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsButtonComponent } from '../../../../../../../../shared/components/forms-components/vms-button/vms-button.component';


/**
 * Per-rule BIN validation messages.
 *
 * Keyed by the rule object itself so the messages never end up inside the rule
 * payload that gets persisted, and so a nested <app-ruleset> instance reads the
 * same errors that a top-level save-time validation pass wrote. The other
 * message maps below follow the same approach.
 */
const binRuleErrors = new WeakMap<Rule, BinRangeErrors>();

interface BinRangeErrors {
  from: string;
  to: string;
}

const EMPTY_BIN_ERRORS: BinRangeErrors = { from: '', to: '' };

/** Reads a rule value as a BIN span, tolerating the '' a freshly added rule carries. */
export function readBinRange(value: unknown): BinRangeValue {
  if (value && typeof value === 'object') {
    const range = value as Partial<BinRangeValue>;
    return { from: String(range.from ?? ''), to: String(range.to ?? '') };
  }
  return { from: '', to: '' };
}

/**
 * Validates one end of a BIN span: digits only, exactly 6 or 8 of them (as in
 * BIN Config and velocity monitoring -- so 7 digits is rejected even though
 * the input allows it to be typed), and not starting with 0.
 */
export function validateBinField(value: unknown, fieldLabel: string): string {
  const val = String(value ?? '').trim();
  if (!val) return `${fieldLabel} is required`;
  // Each message names the field and says the BIN is invalid, so it is clear
  // which of the two inputs to fix.
  if (!/^[0-9]+$/.test(val)) return `Invalid ${fieldLabel}: only numbers are allowed`;
  if (val.length !== 6 && val.length !== 8) return `Invalid ${fieldLabel}: must be exactly 6 or 8 digits`;
  // No payment card BIN starts with 0 (ISO/IEC 7812 industry identifier 0 is
  // not used for cards), so this also rules out all-zero BINs like 000000.
  if (/^0+$/.test(val)) return `Invalid ${fieldLabel}: cannot be all zeros`;
  if (val.startsWith('0')) return `Invalid ${fieldLabel}: cannot start with 0`;
  return '';
}

export const BIN_LENGTH_MISMATCH_ERROR = 'BIN From and BIN To must be the same length (both 6 or both 8 digits)';
export const BIN_ORDER_ERROR = 'BIN To must be greater than or equal to BIN From';

/**
 * Cross-field checks for a span whose two ends are each already a valid BIN.
 * Both ends must be the same length -- a 6:8 or 8:6 span mixes BIN formats
 * and is rejected -- and from must not exceed to. The message is reported
 * against BIN To.
 */
export function validateBinPair(range: BinRangeValue): string {
  const from = range.from.trim();
  const to = range.to.trim();
  if (from.length !== to.length) return BIN_LENGTH_MISMATCH_ERROR;
  if (Number(from) > Number(to)) return BIN_ORDER_ERROR;
  return '';
}

/** Validates a whole BIN span: each end on its own, then the pair together. */
export function validateBinRange(value: unknown): BinRangeErrors {
  const range = readBinRange(value);
  const errors: BinRangeErrors = {
    from: validateBinField(range.from, 'BIN From'),
    to: validateBinField(range.to, 'BIN To')
  };

  if (!errors.from && !errors.to) {
    errors.to = validateBinPair(range);
  }

  return errors;
}

/**
 * Per-condition messages for the checks that are not about a single BIN span:
 * `field` is about the condition select (not chosen / repeated), `operator`
 * about the operator select (contradicts another condition), `value` about a
 * non-BIN value input (missing / invalid characters).
 */
interface ConditionErrors {
  field: string;
  operator: string;
  value: string;
}

const EMPTY_CONDITION_ERRORS: ConditionErrors = { field: '', operator: '', value: '' };
const conditionErrors = new WeakMap<Rule, ConditionErrors>();
/** Messages for a nested ruleset as a whole (empty / repeated). */
const groupErrors = new WeakMap<RuleSet, string>();

export const SELECT_CONDITION_ERROR = 'Select a rule condition';
export const INVALID_OPERATOR_ERROR = 'Select a valid operator for this condition';
export const EMPTY_RULESET_ERROR = 'Add at least one condition to this ruleset or remove it';
export const DUPLICATE_CONDITION_ERROR = 'This condition is repeated in the same group';
export const DUPLICATE_OUTER_CONDITION_ERROR = 'This condition is already in an outer group of this rule';
export const DUPLICATE_RULESET_ERROR = 'This ruleset is repeated in the same group';
export const NEVER_MATCHES_ERROR = 'These conditions can never match a transaction. Please change them.';
export const ALWAYS_MATCHES_ERROR = 'These conditions match every transaction, so they do not select anything. Please change them.';
export const BIN_OR_OVERLAP_ERROR = "This BIN range overlaps another 'in' BIN range in this OR group. Use one range that covers both";
export const BIN_IN_NOT_IN_CONFLICT_ERROR = "The same BIN/range cannot be configured as both 'in' and 'not in' within an AND rule";
export const BIN_IN_NO_OVERLAP_ERROR = "This BIN range does not overlap the other 'in' BIN range, so with AND the rule can never match. Use OR to route either range";

export const TID_EQ_NE_CONFLICT_ERROR = "The same Terminal ID cannot be configured as both '=' and '!=' within an AND rule";
export const TID_MULTIPLE_EQ_ERROR = "A transaction has only one Terminal ID, so with AND this rule can never match. Use OR to route either Terminal ID";

const NO_BIN_CONFLICTS: ReadonlyMap<Rule, string> = new Map<Rule, string>();

function isRuleSetEntry(entry: Rule | RuleSet): entry is RuleSet {
  return (entry as RuleSet).condition !== undefined && Array.isArray((entry as RuleSet).rules);
}

/** '--Select Rule--' is a real option in the field list, so it counts as "not chosen". */
function isFieldChosen(field: string | undefined): boolean {
  return !!field && field !== 'selectRule';
}

/** The operators a condition on `field` may use: its own list, else its type's. */
export function operatorsFor(field: FieldConfig, config: QueryBuilderConfig): string[] {
  return field.operators ?? config.operators[field.type] ?? ['='];
}

/** Validates the value of a non-BIN condition against its field type and pattern. */
export function validateConditionValue(value: unknown, field: FieldConfig | undefined): string {
  if (!field || field.type === 'binrange') return '';

  const text = String(value ?? '').trim();
  if (!text) {
    return field.type === 'category' || field.type === 'boolean' ? 'Select a value' : 'Value is required';
  }
  if (field.type === 'number' && Number.isNaN(Number(text))) return 'Enter a valid number';
  if (field.pattern && !field.pattern.test(text)) {
    return field.patternMessage ?? 'Value contains invalid characters';
  }
  return '';
}

type BinSpan = { from: number; to: number };

/**
 * A BIN range as 8-digit bounds, so 6- and 8-digit ranges can be compared:
 * the 6-digit BIN 424242 covers 42424200 to 42424299.
 */
function toEightDigitSpan(range: BinRangeValue): BinSpan {
  return {
    from: Number(range.from.trim().padEnd(8, '0')),
    to: Number(range.to.trim().padEnd(8, '9'))
  };
}

/** The 8-digit span of a value that is a valid BIN range, else null. */
function validBinSpan(value: unknown): BinSpan | null {
  const errors = validateBinRange(value);
  return errors.from || errors.to ? null : toEightDigitSpan(readBinRange(value));
}

function spanCovers(outer: BinSpan, inner: BinSpan): boolean {
  return outer.from <= inner.from && inner.to <= outer.to;
}

function spansOverlap(a: BinSpan, b: BinSpan): boolean {
  return a.from <= b.to && b.from <= a.to;
}

/**
 * A stable key for one condition. Values are trimmed and compared as text (so
 * 100 and '100' match), and a valid BIN range is keyed by the 8-digit span it
 * covers (so 424242–424242 matches 42424200–42424299).
 */
function ruleKey(rule: Rule): string {
  let value: unknown;
  if (Array.isArray(rule.value)) {
    value = rule.value.map(v => String(v ?? '').trim());
  } else if (rule.value && typeof rule.value === 'object') {
    const span = validBinSpan(rule.value);
    const range = readBinRange(rule.value);
    value = span ?? { from: range.from.trim(), to: range.to.trim() };
  } else {
    value = String(rule.value ?? '').trim();
  }
  return JSON.stringify([rule.field, rule.operator, value]);
}

/**
 * A condition tree with the grouping that does not change its meaning taken
 * out: an AND directly inside an AND (or OR inside OR) is merged into its
 * parent, a group of a single condition is just that condition, and repeats
 * are dropped. So "AND[x]", "OR[x]" and "AND[OR[x]]" all mean x.
 */
interface ConditionNode {
  key: string;
  condition?: 'and' | 'or';
  children?: ConditionNode[];
}

function normalizeCondition(entry: Rule | RuleSet): ConditionNode {
  if (!isRuleSetEntry(entry)) return { key: ruleKey(entry) };

  const children: ConditionNode[] = [];
  const keys = new Set<string>();
  for (const child of entry.rules) {
    const node = normalizeCondition(child);
    const merged = node.condition === entry.condition ? node.children! : [node];
    for (const part of merged) {
      if (!keys.has(part.key)) {
        keys.add(part.key);
        children.push(part);
      }
    }
  }
  if (children.length === 1) return children[0];
  return { key: JSON.stringify([entry.condition, [...keys].sort()]), condition: entry.condition, children };
}

/**
 * A stable key for a condition or ruleset, used to spot duplicates. Two
 * entries get the same key when they mean the same thing: order, AND/OR
 * around a single condition, nesting of AND in AND, 100 vs '100' and 6- vs
 * 8-digit spellings of the same BIN range make no difference.
 */
export function conditionKey(entry: Rule | RuleSet): string {
  return normalizeCondition(entry).key;
}

/** Above this many AND-alternatives a rule is only compared for exact equality. */
const MAX_ALTERNATIVES = 64;

/**
 * A rule as the list of alternatives any of which makes it match, each a list
 * of conditions that must all hold ("A and (B or C)" is [A, B] or [A, C]).
 * Null when there would be more than MAX_ALTERNATIVES.
 */
function toAlternatives(entry: Rule | RuleSet): Rule[][] | null {
  if (!isRuleSetEntry(entry)) return [[entry]];

  const parts: Rule[][][] = [];
  for (const child of entry.rules) {
    const alternatives = toAlternatives(child);
    if (!alternatives) return null;
    parts.push(alternatives);
  }

  if (entry.condition === 'or') {
    const all = parts.flat();
    return all.length > MAX_ALTERNATIVES ? null : all;
  }
  let result: Rule[][] = [[]];
  for (const alternatives of parts) {
    result = result.flatMap(conditions => alternatives.map(more => [...conditions, ...more]));
    if (result.length > MAX_ALTERNATIVES) return null;
  }
  return result;
}

/**
 * Whether two all-of condition lists can both match the same transaction
 * while saying the same thing: the same conditions apart from their 'in' BIN
 * ranges, and BIN ranges (taken together, as AND narrows them) that overlap.
 * A list with an 'in' BIN range and one without are not the same: the first
 * only applies to those cards.
 */
function alternativesConflict(a: Rule[], b: Rule[]): boolean {
  const split = (conditions: Rule[]) => {
    const others = new Set<string>();
    let binIn: BinSpan | null = null;
    let hasBinIn = false;
    let impossible = false;
    for (const condition of conditions) {
      const span = condition.operator === 'in' ? validBinSpan(condition.value) : null;
      if (!span) {
        others.add(ruleKey(condition));
        continue;
      }
      if (!hasBinIn) {
        binIn = span;
        hasBinIn = true;
      } else if (binIn && spansOverlap(binIn, span)) {
        binIn = { from: Math.max(binIn.from, span.from), to: Math.min(binIn.to, span.to) };
      } else {
        impossible = true;
      }
    }
    return { others, binIn, hasBinIn, impossible };
  };

  const left = split(a);
  const right = split(b);
  if (left.impossible || right.impossible) return false;
  if (left.others.size !== right.others.size || [...left.others].some(key => !right.others.has(key))) return false;
  if (left.hasBinIn !== right.hasBinIn) return false;
  return !left.hasBinIn || spansOverlap(left.binIn!, right.binIn!);
}

/**
 * How the conditions of two rules relate: 'same' when they mean exactly the
 * same thing, 'overlapping' when they differ only in BIN ranges that overlap
 * (or one is an OR-alternative of the other), so both rules would apply to
 * the same transactions; null otherwise.
 */
export function compareRuleConditions(a: RuleSet, b: RuleSet, config?: QueryBuilderConfig): 'same' | 'overlapping' | null {
  if (conditionKey(a) === conditionKey(b)) return 'same';
  // Written differently but matching exactly the same transactions.
  const model = config ? buildMatchModel([a, b], config) : null;
  if (model && sameMatches(model.matches(a), model.matches(b))) return 'same';

  const left = toAlternatives(a);
  const right = toAlternatives(b);
  if (!left || !right) return null;
  return left.some(x => right.some(y => alternativesConflict(x, y))) ? 'overlapping' : null;
}

/**
 * The BIN rows of one AND/OR chain: this group's own, plus those of groups
 * nested directly inside it with the same condition (an AND in an AND is
 * part of the same AND). A group with the other condition starts a new chain.
 */
function collectChainBinRules(group: RuleSet, config: QueryBuilderConfig): Rule[] {
  const rows: Rule[] = [];
  for (const entry of group.rules ?? []) {
    if (isRuleSetEntry(entry)) {
      if (entry.condition === group.condition) rows.push(...collectChainBinRules(entry, config));
    } else if (config.fields.find(f => f.value === entry.field)?.type === 'binrange') {
      rows.push(entry);
    }
  }
  return rows;
}

/**
 * 'in' BIN rows joined by OR whose ranges overlap: the cards in the overlap
 * are routed by either row, so one range covering both says it once. The
 * later row is flagged. The very same range is left to the duplicate checks.
 */
function findOrBinOverlaps(rows: Rule[]): ReadonlyMap<Rule, string> {
  const included = rows
    .filter(row => row.operator === 'in')
    .map(row => ({ row, span: validBinSpan(row.value) }))
    .filter((item): item is { row: Rule; span: BinSpan } => item.span !== null);
  const errors = new Map<Rule, string>();

  included.forEach((item, index) => {
    const overlapsEarlier = included.slice(0, index).some(earlier =>
      spansOverlap(earlier.span, item.span) &&
      !(earlier.span.from === item.span.from && earlier.span.to === item.span.to));
    if (overlapsEarlier) errors.set(item.row, BIN_OR_OVERLAP_ERROR);
  });
  return errors;
}

/**
 * BIN rows joined by AND that make the rule wrong, with the message for each:
 * - an "in" row whose whole range a "not in" row excludes (the same range, or
 *   a wider one), so the rule can never match;
 * - an "in" row that does not overlap the earlier "in" rows, so no card BIN
 *   can be in both and the rule can never match.
 * A "not in" row outside the range the "in" rows allow excludes nothing, but
 * it is redundant rather than wrong, so it is left alone (not flagged) and the
 * user can still save (VP-3494 relaxed).
 * Partly overlapping ranges are fine: "in 424240-424249 and not in 424243"
 * is a range with a hole in it. Rows whose span is itself invalid are left to
 * the BIN span checks.
 */
function findBinConflicts(rows: Rule[]): ReadonlyMap<Rule, string> {
  const valid = rows.filter(row => {
    const errors = validateBinRange(row.value);
    return !errors.from && !errors.to;
  });
  const spans = new Map(valid.map(row => [row, toEightDigitSpan(readBinRange(row.value))]));
  const included = valid.filter(row => row.operator === 'in');
  const excluded = valid.filter(row => row.operator === 'not in');
  const errors = new Map<Rule, string>();

  for (const row of included) {
    if (excluded.some(ex => spanCovers(spans.get(ex)!, spans.get(row)!))) {
      errors.set(row, BIN_IN_NOT_IN_CONFLICT_ERROR);
    }
  }

  // The BINs every "in" row accepts. A row that does not overlap it is
  // flagged and left out, so later rows are judged against the others.
  let allowed: BinSpan | null = null;
  for (const row of included) {
    const span = spans.get(row)!;
    if (!allowed) {
      allowed = span;
      continue;
    }
    const common: BinSpan = { from: Math.max(allowed.from, span.from), to: Math.min(allowed.to, span.to) };
    if (common.from > common.to) {
      if (!errors.has(row)) errors.set(row, BIN_IN_NO_OVERLAP_ERROR);
    } else {
      allowed = common;
    }
  }

  // A "not in" row whose range lies entirely outside the "in" range excludes
  // nothing, so it is redundant rather than wrong. It is left alone: the rule
  // still works, so the user is not blocked from saving it (VP-3494 relaxed).

  return errors;
}

/**
 * The TID counterpart of findBinConflicts, for rows joined by AND on a field
 * a transaction has exactly one value of (FieldConfig.singleValue):
 * - "= X" and "!= X" contradict each other, so both rows are flagged;
 * - "= X" and "= Y" cannot both hold, so the later row is flagged.
 * A "!= Y" next to "= X" excludes nothing, so it is redundant rather than
 * wrong and is left alone. Rows without a value yet are left to the value check.
 */
function findSingleValueConflicts(rows: Rule[]): ReadonlyMap<Rule, string> {
  const errors = new Map<Rule, string>();
  const byField = new Map<string, Rule[]>();
  for (const row of rows) {
    if (!String(row.value ?? '').trim()) continue;
    byField.set(row.field, [...(byField.get(row.field) ?? []), row]);
  }

  const valueOf = (row: Rule) => String(row.value).trim();
  for (const fieldRows of byField.values()) {
    const equal = fieldRows.filter(row => row.operator === '=');
    const notEqual = fieldRows.filter(row => row.operator === '!=');

    for (const row of equal) {
      const contradicting = notEqual.filter(other => valueOf(other) === valueOf(row));
      if (!contradicting.length) continue;
      errors.set(row, TID_EQ_NE_CONFLICT_ERROR);
      contradicting.forEach(other => errors.set(other, TID_EQ_NE_CONFLICT_ERROR));
    }

    equal.forEach((row, index) => {
      if (index > 0 && !errors.has(row) && valueOf(row) !== valueOf(equal[0])) errors.set(row, TID_MULTIPLE_EQ_ERROR);
    });
  }
  return errors;
}

export interface RuleConditionCheck {
  /** Conditions with a field chosen; zero means the rule has no conditions. */
  conditionCount: number;
  binErrors: boolean;
  otherErrors: boolean;
  /** A problem with the rule as a whole (it never or always matches). */
  ruleError?: string;
}

/** Above this many combinations the meaning checks are skipped. */
const MAX_MATCH_WORLDS = 20000;

/**
 * Which transactions a rule matches, worked out over a finite set of
 * "worlds" that between them stand for every possible transaction:
 * - BIN: a card BIN at each edge of every BIN range in the rules (from-1,
 *   from, to, to+1), so every stretch between edges is represented;
 * - fields compared with = / != (TID, category, ...): each value used, plus
 *   "some other value";
 * - number fields (amount, ...), compared as the payment page does: a value
 *   just below, at and just above each number used, plus "missing" (where
 *   only != holds) for fields an order may not have;
 * - any other condition (amount > 100, contains, time interval, ...): an
 *   unknown that may be true or false, independently of the rest. That allows
 *   more worlds than real transactions can produce, so a row is only ever
 *   called needless or a rule impossible when that is really so.
 * Null when the rules cannot be modelled (an invalid BIN) or would need more
 * than MAX_MATCH_WORLDS worlds.
 */
interface MatchModel {
  /** One entry per world: 1 when `root` (with `without` taken out) matches it. */
  matches(root: RuleSet, without?: Rule | RuleSet): Uint8Array;
}

function collectLeaves(entry: Rule | RuleSet): Rule[] {
  return isRuleSetEntry(entry) ? entry.rules.flatMap(collectLeaves) : [entry];
}

function isEqualityRule(rule: Rule): boolean {
  return (rule.operator === '=' || rule.operator === '!=') && (rule.value === null || typeof rule.value !== 'object');
}

const NUMBER_OPERATORS: Record<string, (left: number, right: number) => boolean> = {
  '=': (l, r) => l === r,
  '!=': (l, r) => l !== r,
  '<': (l, r) => l < r,
  '<=': (l, r) => l <= r,
  '>': (l, r) => l > r,
  '>=': (l, r) => l >= r
};

/**
 * Number fields every order has. The payment page reads a number field from
 * the order itself, so others (e.g. total_amount) may be missing.
 */
const ALWAYS_PRESENT_NUMBER_FIELDS = new Set(['amount']);

/** The number a number-field condition compares with, or null when it is not a plain comparison. */
function numberRuleValue(rule: Rule, field: FieldConfig): number | null {
  if (field.type !== 'number' || !NUMBER_OPERATORS[rule.operator]) return null;
  const text = String(rule.value ?? '').trim();
  const value = Number(text);
  return text && Number.isFinite(value) ? value : null;
}

/** The groups on the way from `root` down to `target` (empty when it is not inside). */
function ancestorsOf(root: RuleSet, target: Rule | RuleSet): Set<RuleSet> {
  const path: RuleSet[] = [];
  const walk = (group: RuleSet): boolean => {
    path.push(group);
    for (const child of group.rules) {
      if (child === target || (isRuleSetEntry(child) && walk(child))) return true;
    }
    path.pop();
    return false;
  };
  return walk(root) ? new Set(path) : new Set();
}

function buildMatchModel(roots: RuleSet[], config: QueryBuilderConfig): MatchModel | null {
  // One dimension per thing a condition can look at; a world picks one value
  // in each, and worlds are numbered through every combination.
  type Dimension = { size: number; stride: number };
  const dimensions: Dimension[] = [];
  const addDimension = (size: number): Dimension => {
    const dimension = { size, stride: 1 };
    dimensions.push(dimension);
    return dimension;
  };

  const binEdges = new Set<number>();
  const spans = new Map<Rule, BinSpan>();
  const domains = new Map<string, Set<string>>();
  const numbers = new Map<string, Set<number>>();
  const numberRules = new Map<Rule, number>();
  const unknownKeys: string[] = [];

  const leaves = roots.flatMap(collectLeaves);
  for (const leaf of leaves) {
    const field = config.fields.find(f => f.value === leaf.field);
    if (!field || !isFieldChosen(leaf.field)) return null;
    if (field.type === 'binrange') {
      const span = validBinSpan(leaf.value);
      if (!span || (leaf.operator !== 'in' && leaf.operator !== 'not in')) return null;
      spans.set(leaf, span);
      [span.from - 1, span.from, span.to, span.to + 1].forEach(edge => binEdges.add(edge));
    } else if (numberRuleValue(leaf, field) !== null) {
      const value = numberRuleValue(leaf, field)!;
      numberRules.set(leaf, value);
      const points = numbers.get(leaf.field) ?? new Set<number>();
      [value - 0.5, value, value + 0.5].forEach(point => points.add(point));
      numbers.set(leaf.field, points);
    } else if (isEqualityRule(leaf)) {
      const values = domains.get(leaf.field) ?? new Set<string>();
      values.add(String(leaf.value ?? '').trim());
      domains.set(leaf.field, values);
    } else if (!unknownKeys.includes(ruleKey(leaf))) {
      unknownKeys.push(ruleKey(leaf));
    }
  }

  const bins = [...binEdges];
  const binDimension = addDimension(Math.max(bins.length, 1));
  // Each value used, then "some other value" (index values.length).
  const valueDimensions = new Map([...domains].map(([name, values]) => [name, { values: [...values], dimension: addDimension(values.size + 1) }]));
  // Each point, then "missing" (index points.length) where the order may lack the field.
  const numberDimensions = new Map([...numbers].map(([name, points]) => [name, {
    points: [...points],
    dimension: addDimension(points.size + (ALWAYS_PRESENT_NUMBER_FIELDS.has(name) ? 0 : 1))
  }]));
  const unknownDimensions = new Map(unknownKeys.map(key => [key, addDimension(2)]));

  let size = 1;
  for (const dimension of dimensions) {
    dimension.stride = size;
    size *= dimension.size;
    if (size > MAX_MATCH_WORLDS) return null;
  }
  const pick = (world: number, dimension: Dimension) => Math.floor(world / dimension.stride) % dimension.size;

  const leafVectors = new Map<Rule, Uint8Array>();
  const leafTest = (leaf: Rule): ((world: number) => boolean) => {
    const span = spans.get(leaf);
    if (span) {
      return world => {
        const bin = bins[pick(world, binDimension)];
        const inside = span.from <= bin && bin <= span.to;
        return leaf.operator === 'in' ? inside : !inside;
      };
    }
    const number = numberRules.get(leaf);
    if (number !== undefined) {
      const { points, dimension } = numberDimensions.get(leaf.field)!;
      const compare = NUMBER_OPERATORS[leaf.operator];
      // A missing value satisfies only "!=", as on the payment page.
      return world => {
        const index = pick(world, dimension);
        return index < points.length ? compare(points[index], number) : leaf.operator === '!=';
      };
    }
    if (isEqualityRule(leaf)) {
      const { values, dimension } = valueDimensions.get(leaf.field)!;
      const own = values.indexOf(String(leaf.value ?? '').trim());
      return world => (pick(world, dimension) === own) === (leaf.operator === '=');
    }
    const dimension = unknownDimensions.get(ruleKey(leaf))!;
    return world => pick(world, dimension) === 1;
  };
  for (const leaf of leaves) {
    const test = leafTest(leaf);
    const vector = new Uint8Array(size);
    for (let world = 0; world < size; world++) vector[world] = test(world) ? 1 : 0;
    leafVectors.set(leaf, vector);
  }

  // Group results without anything taken out, reused for every group that is
  // not on the way down to the part taken out.
  const groupVectors = new Map<RuleSet, Uint8Array | null>();
  const evaluate = (entry: Rule | RuleSet, without: Rule | RuleSet | undefined, changed: Set<RuleSet>): Uint8Array | null => {
    if (entry === without) return null;
    if (!isRuleSetEntry(entry)) return leafVectors.get(entry)!;
    const reusable = !changed.has(entry);
    if (reusable && groupVectors.has(entry)) return groupVectors.get(entry)!;

    let result: Uint8Array | null = null;
    for (const child of entry.rules) {
      const vector = evaluate(child, without, changed);
      if (!vector) continue;
      if (!result) {
        result = vector.slice();
      } else if (entry.condition === 'and') {
        for (let i = 0; i < size; i++) result[i] &= vector[i];
      } else {
        for (let i = 0; i < size; i++) result[i] |= vector[i];
      }
    }
    if (reusable) groupVectors.set(entry, result);
    return result;
  };

  return {
    matches: (root, without) => {
      const changed = without ? ancestorsOf(root, without) : new Set<RuleSet>();
      return evaluate(root, without, changed) ?? new Uint8Array(size).fill(1);
    }
  };
}

function sameMatches(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * The checks on what the rule means, once every row is valid on its own:
 * the rule must be able to match some transaction but not every one, and no
 * row or nested ruleset may be needless — taking it out must change which
 * transactions match. This catches what the row-by-row checks cannot see,
 * e.g. "in 411111 or not in 424242" (411111 is already not in 424242),
 * "in X or not in X", "TID = T1 and TID = T2", or a range inside another
 * range under AND.
 */
function checkRuleMeaning(root: RuleSet, config: QueryBuilderConfig, result: RuleConditionCheck): void {
  const model = buildMatchModel([root], config);
  if (!model) return;

  const all = model.matches(root);
  if (!all.includes(1)) {
    result.ruleError = NEVER_MATCHES_ERROR;
  } else if (!all.includes(0)) {
    result.ruleError = ALWAYS_MATCHES_ERROR;
  }
  if (result.ruleError) {
    result.otherErrors = true;
  }
  // A row or nested ruleset that makes no difference to which transactions
  // match is redundant, not wrong: the rule still behaves correctly. It is no
  // longer flagged, so the user is not blocked from saving (VP-3494 relaxed).
  // The never-/always-match checks above stay, as those rules are broken.
}

/**
 * Validates a whole condition tree and records the messages so the inputs
 * show them: every row must have a field chosen, an operator its field
 * offers and a valid value, nested rulesets must not be empty, no condition
 * or ruleset may appear twice in the same group or again inside a group
 * nested in it, BIN rows joined by AND must not contradict each other or have
 * no effect (see findBinConflicts), and 'in' BIN rows joined by OR must not
 * overlap (see findOrBinOverlaps).
 * `checkBin` also runs the BIN span checks; it is off for the live re-check
 * after a failed save so BIN keeps its own typing behaviour.
 */
export function validateRuleConditions(root: RuleSet, config: QueryBuilderConfig, checkBin = true): RuleConditionCheck {
  const result: RuleConditionCheck = { conditionCount: 0, binErrors: false, otherErrors: false };
  const andConflicts = findAlternativeBinConflicts(root, config);
  checkRuleSet(root, config, checkBin, result, true, null, new Set(), andConflicts);
  if (!result.binErrors && !result.otherErrors) checkRuleMeaning(root, config, result);
  return result;
}

/**
 * The AND checks of findBinConflicts, applied to every way the rule can
 * match (see toAlternatives), so a contradiction split across groups is
 * caught too: "not in X and (in X)" or "not in X and (in X or TID T)" — the
 * "in X" row can never match. A row is flagged only when it is wrong in every
 * alternative it is part of. Null when the rule has too many alternatives to
 * list; each AND chain is then checked on its own.
 */
function findAlternativeBinConflicts(root: RuleSet, config: QueryBuilderConfig): ReadonlyMap<Rule, string> | null {
  const alternatives = toAlternatives(root);
  if (!alternatives) return null;

  const fieldOf = (row: Rule) => config.fields.find(f => f.value === row.field);
  const isBin = (row: Rule) => fieldOf(row)?.type === 'binrange';
  const isSingleValue = (row: Rule) => fieldOf(row)?.singleValue === true;
  const appearances = new Map<Rule, number>();
  const flagged = new Map<Rule, { count: number; message: string }>();
  for (const alternative of alternatives) {
    const binRows = [...new Set(alternative.filter(isBin))];
    const singleValueRows = [...new Set(alternative.filter(isSingleValue))];
    const rows = [...binRows, ...singleValueRows];
    const conflicts = new Map<Rule, string>([
      ...(binRows.length < 2 ? NO_BIN_CONFLICTS : findBinConflicts(binRows)),
      ...(singleValueRows.length < 2 ? NO_BIN_CONFLICTS : findSingleValueConflicts(singleValueRows))
    ]);
    for (const row of rows) {
      appearances.set(row, (appearances.get(row) ?? 0) + 1);
      const message = conflicts.get(row);
      if (message) {
        const earlier = flagged.get(row);
        flagged.set(row, { count: (earlier?.count ?? 0) + 1, message: earlier?.message ?? message });
      }
    }
  }

  const errors = new Map<Rule, string>();
  for (const [row, { count, message }] of flagged) {
    if (count === appearances.get(row)) errors.set(row, message);
  }
  return errors;
}

function findChainBinConflicts(
  group: RuleSet,
  config: QueryBuilderConfig,
  andConflicts: ReadonlyMap<Rule, string> | null
): ReadonlyMap<Rule, string> {
  // AND groups are covered by the whole-rule check when it could run.
  if (group.condition === 'and' && andConflicts) return NO_BIN_CONFLICTS;
  const rows = collectChainBinRules(group, config);
  if (rows.length < 2) return NO_BIN_CONFLICTS;
  return group.condition === 'and' ? findBinConflicts(rows) : findOrBinOverlaps(rows);
}

/**
 * `chainConflicts` is the BIN conflict map of the parent's chain when this
 * group has the parent's condition, so a nested AND in an AND (or OR in an
 * OR) reuses it instead of comparing only its own rows. `andConflicts` is the
 * whole-rule AND check (findAlternativeBinConflicts). `outerKeys` holds the
 * conditions of the groups this one is nested in: repeating one of them here
 * adds nothing ("x and (x or y)" is just x).
 */
function checkRuleSet( // NOSONAR - one pass over the tree keeps every message in step
  group: RuleSet,
  config: QueryBuilderConfig,
  checkBin: boolean,
  result: RuleConditionCheck,
  isRoot: boolean,
  chainConflicts: ReadonlyMap<Rule, string> | null,
  outerKeys: ReadonlySet<string>,
  andConflicts: ReadonlyMap<Rule, string> | null
): void {
  const rules = group.rules ?? [];
  const binConflicts = chainConflicts ?? findChainBinConflicts(group, config, andConflicts);

  // An empty top level is reported once, as "no conditions", by the caller.
  const groupError = !isRoot && rules.length === 0 ? EMPTY_RULESET_ERROR : '';
  groupErrors.set(group, groupError);
  if (groupError) result.otherErrors = true;

  const keys = rules.map(conditionKey);
  const innerOuterKeys = new Set(outerKeys);
  rules.forEach((entry, index) => {
    if (!isRuleSetEntry(entry)) innerOuterKeys.add(keys[index]);
  });

  const seen = new Set<string>();
  for (const [index, entry] of rules.entries()) {
    const key = keys[index];
    const repeated = seen.has(key);
    seen.add(key);

    if (isRuleSetEntry(entry)) {
      const inherited = entry.condition === group.condition ? binConflicts : null;
      checkRuleSet(entry, config, checkBin, result, false, inherited, innerOuterKeys, andConflicts);
      if (repeated && !groupErrors.get(entry)) {
        groupErrors.set(entry, DUPLICATE_RULESET_ERROR);
        result.otherErrors = true;
      }
      continue;
    }

    const field = config.fields.find(f => f.value === entry.field);
    if (!isFieldChosen(entry.field) || !field) {
      conditionErrors.set(entry, { field: SELECT_CONDITION_ERROR, operator: '', value: '' });
      result.otherErrors = true;
      continue;
    }

    result.conditionCount++;

    let binInvalid = false;
    if (field.type === 'binrange') {
      const binErrors = validateBinRange(entry.value);
      binInvalid = !!(binErrors.from || binErrors.to);
      if (checkBin) {
        binRuleErrors.set(entry, binErrors);
        if (binInvalid) result.binErrors = true;
      }
    }

    const valueError = validateConditionValue(entry.value, field);
    // Only call a row a repeat once its own value is valid, so a half-filled
    // row is not reported twice.
    let fieldError = '';
    if (!valueError && !binInvalid) {
      if (repeated) fieldError = DUPLICATE_CONDITION_ERROR;
      else if (outerKeys.has(key)) fieldError = DUPLICATE_OUTER_CONDITION_ERROR;
    }
    // A rule saved before an operator was withdrawn from its field (e.g.
    // "like" for Terminal ID) must be changed before it can be saved again.
    const operatorError = operatorsFor(field, config).includes(entry.operator)
      ? andConflicts?.get(entry) ?? binConflicts.get(entry) ?? ''
      : INVALID_OPERATOR_ERROR;
    conditionErrors.set(entry, { field: fieldError, operator: operatorError, value: valueError });
    if (fieldError || operatorError || valueError) result.otherErrors = true;
  }
}

@Component({
  selector: 'app-ruleset',
  standalone: true,
  imports: [FormsModule, VmsSelectComponent, VmsInputComponent, VmsButtonComponent],
  templateUrl: './ruleset-routing-rule.component.html',
  styleUrl: './ruleset-routing-rule.component.scss'
})


export class RuleSetComponent {
  readonly ruleSet = input.required<RuleSet>();
  readonly config = input.required<QueryBuilderConfig>();
  readonly removable = input(false);
  readonly deleteRequested = output<void>();
  readonly ruleChange = output<RuleSet>();

  addRule() {
    const firstField = this.config().fields[0];
    const operators = this.config().operators[firstField.type] || ['='];
    this.ruleSet().rules.push({
      field: firstField.value,
      operator: operators[0],
      value: ''
    });
    this.updateRules();
  }

  addGroup() {
    this.ruleSet().rules.push({ condition: 'and', rules: [] });
    this.updateRules();
  }

  deleteRule(index: number) {
    this.ruleSet().rules.splice(index, 1);
    this.updateRules();

  }

  updateRules() {
    this.ruleChange.emit(this.ruleSet());
  }
  remove() {
    // TODO: The 'emit' function requires a mandatory void argument
    this.deleteRequested.emit();
  }

  isRule(rule: Rule | RuleSet): rule is Rule {
    return (rule as Rule).field !== undefined;
  }

  isGroup(rule: Rule | RuleSet): rule is RuleSet {
    return (rule as RuleSet).condition !== undefined;
  }

  getFieldConfig(fieldValue: string): FieldConfig | undefined {
    return this.config().fields.find(f => f.value === fieldValue);
  }

  getOperators(fieldValue: string): string[] {
    const field = this.getFieldConfig(fieldValue);
    return field ? operatorsFor(field, this.config()) : ['='];
  }

  getFieldOptions(): VmsSelectOption[] {
    return this.config().fields.map(field => ({
      id: field.value,
      itemName: field.name
    }));
  }

  getSelectedField(fieldValue: string): VmsSelectOption | null {
    const field = this.config().fields.find(f => f.value === fieldValue);
    return field ? { id: field.value, itemName: field.name } : null;
  }

  getConditionOptions(): VmsSelectOption[] {
    return [
      { id: 'and', itemName: 'AND' },
      { id: 'or', itemName: 'OR' }
    ];
  }

  getSelectedCondition(conditionValue: string): VmsSelectOption {
    const options = this.getConditionOptions();
    return options.find(opt => opt.id === conditionValue) || options[0];
  }

  onConditionChange(selectedOption: VmsSelectOption): void {
    this.ruleSet().condition = selectedOption.id as 'and' | 'or';
    this.updateRules();
  }

  getOperatorOptions(fieldValue: string): VmsSelectOption[] {
    const operators = this.getOperators(fieldValue);
    return operators.map(op => ({
      id: op,
      itemName: op
    }));
  }

  /**
   * Null (the placeholder) when the saved operator is no longer offered for
   * the field, rather than showing the first operator while the old one is
   * what would be saved.
   */
  getSelectedOperator(operatorValue: string, fieldValue: string): VmsSelectOption | null {
    return this.getOperatorOptions(fieldValue).find(opt => opt.id === operatorValue) ?? null;
  }

  onOperatorChange(selectedOption: VmsSelectOption, rule: Rule): void {
    rule.operator = selectedOption.id;
    const errors = conditionErrors.get(rule);
    if (errors?.operator === INVALID_OPERATOR_ERROR) conditionErrors.set(rule, { ...errors, operator: '' });
    this.updateRules();
  }

  getBooleanOptions(fieldValue: string): VmsSelectOption[] { // NOSONAR - Identical to getCategoryOptions but kept separate for semantic clarity
    const fieldConfig = this.getFieldConfig(fieldValue);
    if (!fieldConfig?.options) return [];

    return fieldConfig.options.map(opt => ({
      id: opt.value,
      itemName: opt.name
    }));
  }

  getSelectedBooleanValue(value: string | number | boolean, fieldValue: string): VmsSelectOption | null { // NOSONAR - Identical to getSelectedCategoryValue but kept separate for semantic clarity
    const options = this.getBooleanOptions(fieldValue);
    return options.find(opt => opt.id === value) || null;
  }

  onBooleanValueChange(selectedOption: VmsSelectOption, rule: Rule): void { // NOSONAR - Identical to onCategoryValueChange but kept separate for semantic clarity
    rule.value = selectedOption.id;
    this.revalidateShownValueError(rule);
    this.updateRules();
  }

  getCategoryOptions(fieldValue: string): VmsSelectOption[] { // NOSONAR - Identical to getBooleanOptions but kept separate for semantic clarity
    const fieldConfig = this.getFieldConfig(fieldValue);
    if (!fieldConfig?.options) return [];

    return fieldConfig.options.map(opt => ({
      id: opt.value,
      itemName: opt.name
    }));
  }

  getSelectedCategoryValue(value: string | number | boolean, fieldValue: string): VmsSelectOption | null { // NOSONAR - Identical to getSelectedBooleanValue but kept separate for semantic clarity
    const options = this.getCategoryOptions(fieldValue);
    return options.find(opt => opt.id === value) || null;
  }

  onCategoryValueChange(selectedOption: VmsSelectOption, rule: Rule): void { // NOSONAR - Identical to onBooleanValueChange but kept separate for semantic clarity
    rule.value = selectedOption.id;
    this.revalidateShownValueError(rule);
    this.updateRules();
  }

  onNumberValueChange(value: string | number, rule: Rule): void {
    rule.value = value;
    this.revalidateShownValueError(rule);
    this.updateRules();
  }

  onTextValueChange(value: string | number, rule: Rule): void {
    rule.value = value;
    this.revalidateShownValueError(rule);
    this.updateRules();
  }

  getRemoveButtonStyle(): Record<string, string> { // NOSONAR - Identical to getDeleteButtonStyle but kept separate for semantic clarity
    return {
      'color': '#335276',
      'font-weight': 'bold'
    };
  }

  getDeleteButtonStyle(): Record<string, string> { // NOSONAR - Identical to getRemoveButtonStyle but kept separate for semantic clarity
    return {
      'color': '#335276',
      'font-weight': 'bold'
    };
  }

  onFieldChange(selectedOption: VmsSelectOption, rule: Rule): void {
    rule.field = selectedOption.id;
    rule.operator = this.getOperators(rule.field)[0];
    // A BIN rule carries a span rather than a scalar, so seed the right shape
    // and drop any messages left over from the previously selected field.
    rule.value = this.getFieldConfig(rule.field)?.type === 'binrange' ? { from: '', to: '' } : '';
    binRuleErrors.delete(rule);
    conditionErrors.delete(rule);
    this.updateRules();
  }

  updateRuleSet(updatedRuleSet: RuleSet, index: number) { // NOSONAR - Identical to onRulesUpdated but kept separate for semantic clarity
    this.ruleSet().rules[index] = updatedRuleSet;
    this.updateRules();
  }

  onRulesUpdated(newRules: RuleSet, index: number) { // NOSONAR - Identical to updateRuleSet but kept separate for semantic clarity
    this.ruleSet().rules[index] = newRules;
    this.updateRules();
  }

  // --- Condition / value messages -------------------------------------------

  /**
   * Every message for one condition row, shown once in a line under the row.
   * The controls themselves only turn red: an inline message would change a
   * control's height and push the row out of line.
   */
  getRuleErrors(rule: Rule): string[] {
    const condition = conditionErrors.get(rule) ?? EMPTY_CONDITION_ERRORS;
    const bin = binRuleErrors.get(rule) ?? EMPTY_BIN_ERRORS;
    return [...new Set([condition.field, condition.operator, condition.value, bin.from, bin.to].filter(Boolean))];
  }

  getFieldError(rule: Rule): string {
    return (conditionErrors.get(rule) ?? EMPTY_CONDITION_ERRORS).field;
  }

  getOperatorError(rule: Rule): string {
    return (conditionErrors.get(rule) ?? EMPTY_CONDITION_ERRORS).operator;
  }

  getValueError(rule: Rule): string {
    return (conditionErrors.get(rule) ?? EMPTY_CONDITION_ERRORS).value;
  }

  getGroupError(): string {
    return groupErrors.get(this.ruleSet()) ?? '';
  }

  onValueBlur(rule: Rule): void {
    if (!isFieldChosen(rule.field)) return;
    const errors = conditionErrors.get(rule) ?? EMPTY_CONDITION_ERRORS;
    conditionErrors.set(rule, { ...errors, value: validateConditionValue(rule.value, this.getFieldConfig(rule.field)) });
  }

  /** Like the BIN inputs: only re-check while a message is showing. */
  private revalidateShownValueError(rule: Rule): void {
    const errors = conditionErrors.get(rule);
    if (!errors?.value) return;
    conditionErrors.set(rule, { ...errors, value: validateConditionValue(rule.value, this.getFieldConfig(rule.field)) });
  }

  // --- BIN range (from/to) -------------------------------------------------

  getBinFrom(rule: Rule): string {
    return readBinRange(rule.value).from;
  }

  getBinTo(rule: Rule): string {
    return readBinRange(rule.value).to;
  }

  getBinFromError(rule: Rule): string {
    return (binRuleErrors.get(rule) ?? EMPTY_BIN_ERRORS).from;
  }

  getBinToError(rule: Rule): string {
    return (binRuleErrors.get(rule) ?? EMPTY_BIN_ERRORS).to;
  }

  onBinFromChange(value: string | number, rule: Rule): void {
    const range = readBinRange(rule.value);
    rule.value = { ...range, from: String(value ?? '') };
    // Only re-check while an error is already showing, so the message does not
    // appear on the very first keystroke of a half-typed BIN.
    this.revalidateShownBinErrors(rule);
    this.updateRules();
  }

  onBinToChange(value: string | number, rule: Rule): void {
    const range = readBinRange(rule.value);
    rule.value = { ...range, to: String(value ?? '') };
    this.revalidateShownBinErrors(rule);
    this.updateRules();
  }

  onBinFromBlur(rule: Rule): void {
    const shown = binRuleErrors.get(rule);
    this.setBinErrors(rule, { from: true, to: !!shown?.to, pair: true });
  }

  onBinToBlur(rule: Rule): void {
    const shown = binRuleErrors.get(rule);
    this.setBinErrors(rule, { from: !!shown?.from, to: true, pair: true });
  }

  private revalidateShownBinErrors(rule: Rule): void {
    const shown = binRuleErrors.get(rule);
    if (!shown) return;

    // While typing, only refresh the messages already on screen, so a 6:8
    // mismatch is not flagged mid-way through typing an 8-digit BIN.
    this.setBinErrors(rule, { from: !!shown.from, to: !!shown.to, pair: !!shown.to });
  }

  /**
   * Recomputes the messages for one BIN rule. `from` / `to` pick which
   * single-field messages to show; `pair` adds the length-match and ordering
   * check once both ends are valid BINs.
   */
  private setBinErrors(rule: Rule, show: { from: boolean; to: boolean; pair: boolean }): void {
    const range = readBinRange(rule.value);
    const fromError = validateBinField(range.from, 'BIN From');
    const toError = validateBinField(range.to, 'BIN To');
    const pairError = show.pair && !fromError && !toError ? validateBinPair(range) : '';

    binRuleErrors.set(rule, {
      from: show.from ? fromError : '',
      to: (show.to ? toError : '') || pairError
    });
  }
}
