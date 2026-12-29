import { Component, computed, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PfDateFilterComponent } from '../date-filter/date-filter.component';
import { PfIconComponent } from '../icon/icon.component';
import { DropdownItem, FilterList, FilterValue, filterOptions } from './filters.types';

const SEARCH_FROM = 9;
let nextId = 0;

/**
 * The choices of one filter: a searchable list, or a date range.
 * It only reports choices; the parent decides when they apply.
 */
@Component({
  selector: 'pf-filter-field',
  standalone: true,
  imports: [FormsModule, PfDateFilterComponent, PfIconComponent],
  templateUrl: './filter-field.component.html',
  styleUrl: './filter-field.component.scss',
  // Not OnPush: pages replace `item.data` in place when options arrive.
})
export class PfFilterFieldComponent {
  readonly item = input.required<FilterList>();
  readonly value = input<FilterValue>(null);
  readonly valueChange = output<FilterValue>();

  protected readonly id = `pf-filter-${nextId++}`;
  protected readonly search = signal('');
  protected readonly today = new Date();

  protected readonly multi = computed(() => !!this.item().config?.isMulti);
  protected readonly isDate = computed(() => this.item().config?.type === 'date');
  protected readonly picked = computed<DropdownItem[]>(() => {
    const value = this.value() as DropdownItem[] | DropdownItem | null;
    return Array.isArray(value) ? value : value ? [value] : [];
  });

  // ---- List -----------------------------------------------------------------

  protected all(): DropdownItem[] {
    return filterOptions(this.item());
  }

  protected matching(all: DropdownItem[]): DropdownItem[] {
    const term = this.search().trim().toLowerCase();
    return term ? all.filter(o => String(o.itemName).toLowerCase().includes(term)) : all;
  }

  protected searchable(all: DropdownItem[]): boolean {
    return !!this.item().config?.enableSearch || all.length >= SEARCH_FROM;
  }

  protected isPicked(option: DropdownItem): boolean {
    return this.picked().some(p => p.id === option.id);
  }

  protected allPicked(all: DropdownItem[]): boolean {
    return all.length > 0 && all.every(o => this.isPicked(o));
  }

  /** Lists keep the order in which options were ticked. */
  protected pick(option: DropdownItem): void {
    if (!this.multi()) this.valueChange.emit(option);
    else this.valueChange.emit(this.isPicked(option) ? this.picked().filter(p => p.id !== option.id) : [...this.picked(), option]);
  }

  protected pickAll(all: DropdownItem[]): void {
    this.valueChange.emit(this.allPicked(all) ? [] : all);
  }
}
