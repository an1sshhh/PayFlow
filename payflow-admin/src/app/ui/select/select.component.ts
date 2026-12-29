import { A11yModule, ListKeyManager } from '@angular/cdk/a11y';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Input,
  Injector,
  TemplateRef,
  computed,
  forwardRef,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import { PfFieldRef } from '../field/field-ref';
import { PfFieldShellComponent } from '../field/field-shell.component';
import { PfIconComponent } from '../icon/icon.component';
import { PfPopup } from '../popup/popup';

export interface PfSelectOption {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- pages use string, number and boolean ids
  id: any;
  itemName: string;
  image?: string;
  /** Listed first when showPriorityItemsFirst is on. */
  priority?: boolean;
  /** Heading it is listed under when enableGrouping is on. */
  group?: string;
}

export interface PfSelectGroup {
  name: string;
  options: PfSelectOption[];
}

/** A line the arrow keys can land on: an option, or "Select all" (no option). */
interface Row {
  option: PfSelectOption | null;
  readonly disabled: boolean;
  getLabel(): string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- bare ids, {id, itemName} objects, arrays or nothing
type Selection = any;

/**
 * Picks one option, or several with [multiple].
 *
 *   <pf-select label="Status" [options]="statuses" [(ngModel)]="status" />
 *   <pf-select [options]="merchants" [selected]="merchant" (selectionChange)="onMerchant($event)" [showSearch]="true" />
 *
 * Emits {id, itemName}, or an array of them. Bare ids are accepted as input.
 */
@Component({
  selector: 'pf-select',
  standalone: true,
  imports: [A11yModule, PfFieldShellComponent, PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './select.component.html',
  styleUrl: './select.component.scss',
  providers: [PfPopup, { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => PfSelectComponent), multi: true }],
})
export class PfSelectComponent implements ControlValueAccessor {
  readonly options = input<PfSelectOption[]>([]);
  readonly multiple = input<boolean>(false);
  readonly placeholder = input<string>('Select');
  readonly showSearch = input<boolean>(false);
  readonly enableCheckAll = input<boolean>(false);
  /** Shows "All selected" instead of chips once every option is picked. */
  readonly selectAllText = input<boolean>(false);
  /** Most options that can be picked. */
  readonly limitSelection = input<number>();
  readonly maxVisibleChips = input<number>();
  /** Keeps chips on one line. Otherwise they wrap. */
  readonly cutChipsWhenOverflow = input<boolean>(false);
  readonly showPriorityItemsFirst = input<boolean>(false);
  readonly prioritySectionLabel = input<string>();
  readonly enableGrouping = input<boolean>(false);
  readonly disabled = input<boolean>(false);
  readonly label = input<string>('');
  readonly required = input<boolean>(false);
  readonly errorMessage = input<string>('');
  readonly tooltip = input<string>('');
  readonly width = input<string>('350px');

  readonly selectionChange = output<Selection>();

  readonly triggerRef = viewChild.required<ElementRef<HTMLElement>>('trigger');
  private readonly panel = viewChild.required<TemplateRef<unknown>>('panel');
  private readonly list = viewChild<ElementRef<HTMLElement>>('list');
  private readonly search = viewChild<ElementRef<HTMLInputElement>>('search');
  private readonly injector = inject(Injector);

  // The array is changed in place, so every set counts as a change.
  private readonly selection = signal<Selection>(null, { equal: () => false });
  private readonly term = signal('');
  private readonly disabledByForm = signal(false);
  protected readonly popup = inject(PfPopup);
  protected readonly activeIndex = signal(-1);
  protected readonly field = new PfFieldRef('select', this.label, this.errorMessage);

  @Input()
  get selected(): Selection {
    return this.selection();
  }
  set selected(selected: Selection) {
    this.selection.set(selected);
  }

  get searchTerm(): string {
    return this.term();
  }
  set searchTerm(term: string) {
    this.term.set(term);
  }

  get dropdownOpen(): boolean {
    return this.popup.isOpen();
  }

  protected readonly isDisabled = computed(() => this.disabled() || this.disabledByForm());

  // ---- What is picked ----

  /** Always a list, also for a single select. */
  protected readonly picked = computed<Selection[]>(() => {
    const selected = this.selection();
    if (this.multiple()) return Array.isArray(selected) ? selected : [];
    const one = Array.isArray(selected) ? selected[0] : selected;
    return one === null || one === undefined || one === '' ? [] : [one];
  });

  private readonly optionsById = computed(() => {
    const byId = new Map<string, PfSelectOption>();
    for (const option of this.options() ?? []) if (!byId.has(String(option.id))) byId.set(String(option.id), option);
    return byId;
  });

  private readonly pickedIds = computed(() => new Set(this.picked().map(item => String(idOf(item)))));

  /** Until the options have loaded a bare id has no name. Then the placeholder stays. */
  private readonly named = computed(() => this.picked().every(item => !!this.nameOf(item)));

  protected readonly allPicked = computed(
    () => this.multiple() && this.selectAllText() && !!this.options()?.length && this.picked().length === this.options().length,
  );
  protected readonly shown = computed(() => (this.named() && !this.allPicked() ? this.picked() : []));
  protected readonly chips = computed(() => {
    const max = this.maxVisibleChips();
    return max && max > 0 ? this.shown().slice(0, max) : this.shown();
  });
  protected readonly hiddenChips = computed(() => this.shown().length - this.chips().length);

  protected nameOf(item: Selection): string {
    return item?.itemName || this.optionsById().get(String(idOf(item)))?.itemName || '';
  }

  protected imageOf(item: Selection): string | undefined {
    return this.optionsById().get(String(idOf(item)))?.image;
  }

  // ---- What is listed ----

  protected readonly filtered = computed(() => {
    const term = this.term().toLowerCase();
    const options = this.options() ?? [];
    return term ? options.filter(option => option.itemName?.toLowerCase().includes(term)) : options;
  });

  private readonly sections = computed<PfSelectGroup[]>(() => {
    const first = this.showPriorityItemsFirst() ? this.filtered().filter(option => option.priority) : [];
    const rest = first.length ? this.filtered().filter(option => !option.priority) : this.filtered();
    const sections: PfSelectGroup[] = [{ name: this.prioritySectionLabel() ?? '', options: first }];
    if (this.enableGrouping()) {
      const groups = new Map<string, PfSelectOption[]>();
      for (const option of rest) {
        const name = option.group ?? 'Other';
        groups.set(name, [...(groups.get(name) ?? []), option]);
      }
      for (const name of [...groups.keys()].sort()) sections.push({ name, options: groups.get(name)! });
    } else {
      sections.push({ name: '', options: rest });
    }
    return sections.filter(section => section.options.length);
  });

  protected readonly offersAll = computed(() => this.multiple() && this.enableCheckAll() && this.filtered().length > 0);

  protected readonly rows = computed<Row[]>(() => {
    // Read when needed, so picking an option does not rebuild the list.
    const isBlocked = (option: PfSelectOption) => this.isOptionDisabled(option);
    const rows = this.sections().flatMap(section =>
      section.options.map<Row>(option => ({
        option,
        get disabled() {
          return isBlocked(option);
        },
        getLabel: () => option.itemName ?? '',
      })),
    );
    if (this.offersAll()) rows.unshift({ option: null, disabled: false, getLabel: () => '' });
    return rows;
  });

  /** Sections again, with each option's place among the rows. */
  protected readonly listed = computed(() => {
    let index = this.offersAll() ? 1 : 0;
    return this.sections().map(section => ({
      name: section.name,
      options: section.options.map(option => ({ option, index: index++ })),
    }));
  });

  protected readonly allFilteredPicked = computed(
    () => this.filtered().length > 0 && this.filtered().every(option => this.pickedIds().has(String(option.id))),
  );

  private readonly keys = new ListKeyManager<Row>(this.rows, this.injector)
    .withWrap()
    .withHomeAndEnd()
    .withPageUpDown()
    .withTypeAhead();

  constructor() {
    this.keys.change.pipe(takeUntilDestroyed()).subscribe(index => {
      this.activeIndex.set(index);
      this.revealActive();
    });
  }

  isSelected(option: PfSelectOption): boolean {
    return this.pickedIds().has(String(option.id));
  }

  isOptionDisabled(option: PfSelectOption): boolean {
    if (this.isDisabled()) return true;
    const limit = this.limitSelection();
    return this.multiple() && !!limit && this.picked().length >= limit && !this.isSelected(option);
  }

  // ---- Open and close ----

  toggleDropdown(): void {
    if (this.dropdownOpen) this.closeDropdown();
    else this.openDropdown();
  }

  openDropdown(): void {
    if (this.isDisabled() || this.dropdownOpen) return;
    this.term.set('');
    this.popup.open(this.triggerRef().nativeElement, this.panel(), {
      matchWidth: true,
      maxHeight: 360,
      dismissed: () => {
        if (this.popup.isSheet()) this.triggerRef().nativeElement.focus({ preventScroll: true });
        this.onTouched();
      },
    });
    const current = this.rows().findIndex(row => row.option && this.isSelected(row.option));
    this.moveTo(current > -1 ? current : 0);
    // On a phone the list takes focus: focusing the search would raise the keyboard over it.
    const target = this.popup.isSheet() ? this.list() : this.search();
    target?.nativeElement.focus({ preventScroll: true });
  }

  closeDropdown(): void {
    if (!this.dropdownOpen) return;
    const hadFocus = this.popup.contains(document.activeElement);
    this.popup.close();
    if (hadFocus) this.triggerRef().nativeElement.focus({ preventScroll: true });
  }

  // ---- Picking ----

  selectOption(option: PfSelectOption): void {
    if (this.isDisabled()) return;
    const item = { id: option.id, itemName: option.itemName };
    if (!this.multiple()) {
      this.commit(item);
      this.closeDropdown();
      return;
    }
    // In place: some pages bind an array to [selected] and read it back themselves.
    const selected: Selection[] = Array.isArray(this.selected) ? this.selected : [];
    const index = selected.findIndex(other => String(idOf(other)) === String(option.id));
    if (index > -1) selected.splice(index, 1);
    else selected.push(item);
    this.commit(selected);
  }

  protected removeItem(item: Selection): void {
    if (this.isDisabled()) return;
    this.commit(this.picked().filter(other => String(idOf(other)) !== String(idOf(item))));
  }

  /** Works on what the search shows, and leaves the rest as it is. */
  protected toggleAll(): void {
    const shown = new Set(this.filtered().map(option => String(option.id)));
    if (this.allFilteredPicked()) {
      this.commit(this.picked().filter(item => !shown.has(String(idOf(item)))));
    } else {
      const added = this.filtered().filter(option => !this.isSelected(option));
      this.commit([...this.picked(), ...added.map(({ id, itemName }) => ({ id, itemName }))]);
    }
  }

  protected pickRow(index: number): void {
    const row = this.rows()[index];
    if (!row || row.disabled) return;
    this.moveTo(index);
    if (row.option) this.selectOption(row.option);
    else this.toggleAll();
  }

  private commit(selected: Selection): void {
    this.selection.set(selected);
    this.selectionChange.emit(Array.isArray(selected) ? [...selected] : selected);
    this.onChange(Array.isArray(selected) ? [...selected] : selected);
    // Chips may have wrapped onto another line.
    setTimeout(() => this.popup.reposition());
  }

  // ---- Keyboard ----

  protected onTriggerKeydown(event: KeyboardEvent): void {
    if (this.dropdownOpen) {
      this.onPanelKeydown(event);
    } else if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      this.openDropdown();
    } else if (event.key === 'Backspace' && this.multiple() && this.chips().length) {
      event.preventDefault();
      this.removeItem(this.picked().at(-1));
    }
  }

  protected onPanelKeydown(event: KeyboardEvent): void {
    const inSearch = (event.target as HTMLElement).tagName === 'INPUT';
    switch (event.key) {
      case 'Escape':
        // Only this panel closes, not the dialog around the field.
        event.preventDefault();
        event.stopPropagation();
        this.closeDropdown();
        return;
      case 'Tab':
        if (this.popup.isSheet()) return;
        // Focus is back on the trigger before the browser moves it on.
        this.closeDropdown();
        this.onTouched();
        return;
      case 'Enter':
        event.preventDefault();
        this.pickRow(this.activeIndex());
        return;
      case ' ':
        if (inSearch || this.keys.isTyping()) break;
        event.preventDefault();
        this.pickRow(this.activeIndex());
        return;
    }
    // While searching, letters, Home and End belong to the text.
    if (inSearch && !['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp'].includes(event.key)) return;
    this.keys.onKeydown(event);
  }

  protected onSearch(event: Event): void {
    this.term.set((event.target as HTMLInputElement).value);
    // Land on the first match, not on "Select all".
    this.moveTo(this.rows().findIndex(row => !!row.option));
  }

  protected clearSearch(box: HTMLInputElement): void {
    this.term.set('');
    box.focus();
  }

  private moveTo(index: number): void {
    this.keys.updateActiveItem(index);
    this.activeIndex.set(index);
    this.revealActive();
  }

  /** After the render, so a row that just appeared can be found. */
  private revealActive(): void {
    setTimeout(() => this.list()?.nativeElement.querySelector('.active')?.scrollIntoView?.({ block: 'nearest' }));
  }

  // ---- Forms ----

  writeValue(value: Selection): void {
    this.selection.set(this.normalise(value));
  }

  registerOnChange(fn: (value: Selection) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.disabledByForm.set(isDisabled);
  }

  private onChange: (value: Selection) => void = () => undefined;
  private onTouched: () => void = () => undefined;

  /** Turns bare ids into {id, itemName}. The name stays empty until the options are there. */
  private normalise(value: Selection): Selection {
    if (value === null || value === undefined) return value;
    if (this.multiple()) return Array.isArray(value) ? value.map(item => this.normaliseItem(item)) : value;
    return this.normaliseItem(Array.isArray(value) && value.length ? value[0] : value);
  }

  private normaliseItem(item: Selection): Selection {
    if (item === null || item === undefined) return item;
    if (item.id !== undefined && item.itemName) return item;
    const option = this.optionsById().get(String(idOf(item)));
    if (option) return { id: option.id, itemName: option.itemName };
    return { id: idOf(item), itemName: '' };
  }
}

function idOf(item: Selection): unknown {
  return item?.id === undefined ? item : item.id;
}
