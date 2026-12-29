import { Component, input, output } from '@angular/core';
import { PfFilterPillComponent } from '../filter-pill/filter-pill.component';
import { PfFilterFieldComponent } from '../filters/filter-field.component';
import { DropdownItem, FilterList, FilterValue } from '../filters/filters.types';
import { PfInputComponent } from '../input/input.component';

/** One filter of a list: free text, one or more choices when it has `options`, or a date range. */
export interface PfPillFilter {
  key: string;
  label: string;
  /** Text unless set, or a list when there are `options`. */
  type?: 'text' | 'select' | 'date';
  /** An "All" entry is not needed: clearing the pill does that. */
  options?: DropdownItem[];
  multi?: boolean;
  placeholder?: string;
  /** Text only: refuses script-like text as it is typed. */
  guarded?: boolean;
}

/** Text or one option; what a page gets when it has neither multiple lists nor dates. */
export type PfPillChoice = string | { id: string; itemName: string };
export type PfPillValue = string | FilterValue;

/**
 * The filters of a list as pills, text fields included. `values` is what is applied: text, an option
 * or its bare id, options, or a date range. A choice is a draft until Apply or Enter, and closing the
 * pill drops it; the page keeps the applied values and decides what they mean.
 *
 *   <pf-filter-pills [filters]="filterFields" [values]="filters" (applied)="onFilter($event)" (cleared)="reset()" />
 *
 * `applied` also fires when one pill is cleared: with [] for a multiple list, null for dates, else ''.
 * Content goes before the pills, or after them with slot="after".
 */
@Component({
  selector: 'pf-filter-pills',
  standalone: true,
  imports: [PfFilterFieldComponent, PfFilterPillComponent, PfInputComponent],
  templateUrl: './filter-pills.component.html',
  styleUrl: './filter-pills.component.scss',
  // Not OnPush: some pages change `values` in place.
})
export class PfFilterPillsComponent {
  readonly filters = input.required<PfPillFilter[]>();
  readonly values = input.required<object>();
  /** Offers "Clear filters" although no pill here is set, for filters the page draws itself. */
  readonly otherFilters = input(false);

  /** `value` is a PfPillValue; pages declare the part of it their filters can give. */
  readonly applied = output<{ key: string; value: any }>();
  readonly cleared = output<void>();

  /** Key of the open pill, and what is being chosen in it. */
  protected opened: string | null = null;
  protected text = '';
  protected picked: FilterValue = null;
  /** The list or dates of the open pill; null when it takes text. */
  protected field: FilterList | null = null;
  protected readonly refused = ['{', '}', '\\[', '\\]'];

  protected open(filter: PfPillFilter): void {
    const value = this.valueOf(filter);
    this.field = isText(filter) ? null : asField(filter);
    this.text = this.field ? '' : String(value ?? '');
    this.picked = this.field ? value as FilterValue : null;
    this.opened = filter.key;
  }

  protected apply(filter: PfPillFilter): void {
    this.applied.emit({ key: filter.key, value: isText(filter) ? this.text : (this.picked ?? blank(filter)) });
  }

  protected clear(filter: PfPillFilter): void {
    this.applied.emit({ key: filter.key, value: blank(filter) });
  }

  /** What is applied, in words: "Captured, Failed +2". */
  protected summary(filter: PfPillFilter): string {
    const value = this.valueOf(filter);
    if (!value) return '';
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) {
      const names = value.slice(0, 2).map(option => option.itemName).join(', ');
      return value.length > 2 ? `${names} +${value.length - 2}` : names;
    }
    if ('start' in value) return value.start === value.end ? value.start : `${value.start} – ${value.end}`;
    return String(value.itemName);
  }

  protected anySet(): boolean {
    return this.otherFilters() || this.filters().some(filter => !!this.summary(filter));
  }

  /** The applied value. A single list may hold a bare id, which is looked up. */
  private valueOf(filter: PfPillFilter): PfPillValue {
    const value = (this.values() as Record<string, PfPillValue | undefined>)[filter.key] ?? null;
    if (isText(filter) || typeof value !== 'string') return value;
    return filter.options?.find(option => option.id === value) ?? null;
  }
}

function isText(filter: PfPillFilter): boolean {
  return filter.type ? filter.type === 'text' : !filter.options;
}

function blank(filter: PfPillFilter): PfPillValue {
  if (filter.multi) return [];
  return filter.type === 'date' ? null : '';
}

function asField(filter: PfPillFilter): FilterList {
  return {
    label: filter.label,
    key: filter.key,
    config: { type: filter.type === 'date' ? 'date' : 'select', isMulti: !!filter.multi, range: true, maxDate: new Date() },
    data: filter.options ?? [],
  };
}
