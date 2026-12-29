import { Dialog, DialogRef } from '@angular/cdk/dialog';
import { Overlay } from '@angular/cdk/overlay';
import { Component, OnDestroy, TemplateRef, inject, input, linkedSignal, output, signal, viewChild } from '@angular/core';
import { PfFilterPillComponent } from '../filter-pill/filter-pill.component';
import { PfIconComponent } from '../icon/icon.component';
import { PfFilterFieldComponent } from './filter-field.component';
import { DateFilterValue, DropdownItem, FilterList, FilterValue, blankValue, hasValue } from './filters.types';

type FilterValues = Record<string, FilterValue>;

const QUICK_FILTERS = 3;
let nextId = 0;

/**
 * Filters for a list page, as a row of pills that say what is applied. The first three are always
 * there; a longer list has the rest in a side panel, and they join the row once they are set.
 *
 *   <pf-filters [filterList]="filterList" (emitFilter)="onApplyFilter($event)" />
 *
 * `emitFilter` always carries every filter: `{ status: { id, itemName } | null, tags: [...] }`.
 * A new `filterList` clears the values without emitting; an empty one keeps them.
 */
@Component({
  selector: 'pf-filters',
  standalone: true,
  imports: [PfFilterFieldComponent, PfFilterPillComponent, PfIconComponent],
  templateUrl: './filters.component.html',
  styleUrl: './filters.component.scss',
  // Not OnPush: some pages push filters into the list, or fill in `data`, after it was passed.
})
export class PfFiltersComponent implements OnDestroy {
  private readonly dialog = inject(Dialog);
  private readonly overlay = inject(Overlay);

  readonly filterList = input<FilterList[]>([]);
  readonly emitFilter = output<any>();

  protected readonly id = `pf-filters-${nextId++}`;
  protected readonly quickCount = QUICK_FILTERS;

  /** What is applied. Choices are staged in `draft` until the user presses Apply. */
  protected readonly values = linkedSignal<FilterList[], FilterValues>({
    source: () => this.filters(),
    computation: (list, previous) =>
      list.length ? Object.fromEntries(list.map(item => [item.key, blankValue(item)])) : (previous?.value ?? {}),
  });
  protected readonly draft = signal<FilterValues>({});

  /** Key of the open pill. */
  protected readonly open = signal<string | null>(null);

  private readonly panel = viewChild.required<TemplateRef<unknown>>('panel');
  private panelRef: DialogRef<unknown> | null = null;

  ngOnDestroy(): void {
    this.panelRef?.close();
  }

  /** Some pages pass undefined until their options have loaded. */
  protected filters(): FilterList[] {
    return this.filterList() ?? [];
  }

  // ---- Applied values --------------------------------------------------------

  /** Clears every filter and emits the cleared values. Pages call this from their Reset button. */
  resetFilters(): void {
    this.apply(this.cleared());
  }

  protected pills(): FilterList[] {
    const values = this.values();
    return this.filters().filter((item, i) => i < QUICK_FILTERS || hasValue(values[item.key]));
  }

  /** What is applied, in words: "Captured, Failed +2". */
  protected summary(item: FilterList): string {
    const value = this.values()[item.key];
    if (!hasValue(value)) return '';
    if (Array.isArray(value)) {
      const names = value.slice(0, 2).map(option => option.itemName).join(', ');
      return value.length > 2 ? `${names} +${value.length - 2}` : names;
    }
    if (item.config?.type === 'date') {
      const { start, end } = value as DateFilterValue;
      return start === end ? start : `${start} – ${end}`;
    }
    return String((value as DropdownItem).itemName);
  }

  protected activeCount(): number {
    return this.filters().filter(item => hasValue(this.values()[item.key])).length;
  }

  private cleared(): FilterValues {
    return { ...this.values(), ...Object.fromEntries(this.filters().map(item => [item.key, blankValue(item)])) };
  }

  private apply(values: FilterValues): void {
    this.values.set(values);
    this.emitFilter.emit({ ...values });
  }

  // ---- Staging ---------------------------------------------------------------

  protected stage(item: FilterList, value: FilterValue): void {
    this.draft.update(draft => ({ ...draft, [item.key]: value }));
  }

  protected applyDraft(): void {
    const values = { ...this.values(), ...this.draft() };
    this.close();
    this.apply(values);
  }

  protected clearOne(item: FilterList): void {
    this.apply({ ...this.values(), [item.key]: blankValue(item) });
  }

  protected clearDraft(items: FilterList[]): void {
    this.draft.update(draft => ({ ...draft, ...Object.fromEntries(items.map(item => [item.key, blankValue(item)])) }));
  }

  protected draftHasValue(): boolean {
    return Object.values(this.draft()).some(hasValue);
  }

  private startDraft(): void {
    this.draft.set({ ...this.values() });
  }

  // ---- Pills and panel -----------------------------------------------------

  protected isSet(value: FilterValue): boolean {
    return hasValue(value);
  }

  protected openPill(item: FilterList): void {
    this.startDraft();
    this.open.set(item.key);
  }

  protected openPanel(event: Event): void {
    (event.currentTarget as HTMLElement).focus(); // Safari does not, and focus returns here on close
    this.startDraft();
    this.panelRef = this.dialog.open(this.panel(), {
      ariaLabelledBy: `${this.id}-title`,
      ariaModal: true,
      autoFocus: 'dialog',
      hasBackdrop: false, // the template draws its own, so that the panel can sit at the edge
      width: '100vw',
      maxWidth: '100vw',
      height: '100dvh',
      positionStrategy: this.overlay.position().global().top('0').left('0'),
    });
    this.panelRef.closed.subscribe(() => (this.panelRef = null));
  }

  protected close(): void {
    this.panelRef?.close();
  }
}
