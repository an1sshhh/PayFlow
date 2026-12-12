import {
  Component,
  ElementRef,
  HostListener,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';

import { SelectOption } from '../../../models/common.model';
import { PfIconComponent } from '../../ui-components/pf-icon/pf-icon.component';
import { PfValidationMessageComponent } from '../pf-validation-message/pf-validation-message.component';
import { PfControlBase } from '../pf-control.base';

export type PfMultiSelectValue = string | number;

/**
 * Multiple choice drop-down with checkboxes, optional search and select all / clear.
 * The value is an array (send it as a comma separated filter: ApiService joins arrays).
 *
 *   <pf-multi-select formControlName="status" label="Status" [options]="statusOptions"
 *                    placeholder="All statuses"></pf-multi-select>
 */
@Component({
  selector: 'pf-multi-select',
  standalone: true,
  imports: [PfIconComponent, PfValidationMessageComponent],
  templateUrl: './pf-multi-select.component.html',
  styleUrls: ['./pf-multi-select.component.scss'],
})
export class PfMultiSelectComponent extends PfControlBase<PfMultiSelectValue[]> {
  readonly options = input<ReadonlyArray<SelectOption<PfMultiSelectValue>>>([]);
  /** Shows a search box when there are more options than this. */
  readonly searchThreshold = input<number>(8);
  readonly size = input<'sm' | 'md'>('md');

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly open = signal(false);
  protected readonly search = signal('');

  protected readonly selectedSet = computed(() => new Set(this.current()));
  protected readonly selectedOptions = computed(() =>
    this.options().filter((option) => this.selectedSet().has(option.value)),
  );
  protected readonly summary = computed(() => {
    const selected = this.selectedOptions();
    if (selected.length === 0) {
      return '';
    }
    if (selected.length <= 2) {
      return selected.map((option) => option.label).join(', ');
    }
    return `${selected.length} selected`;
  });
  protected readonly visibleOptions = computed(() => {
    const term = this.search().trim().toLowerCase();
    return term
      ? this.options().filter((option) => option.label.toLowerCase().includes(term))
      : this.options();
  });
  protected readonly showSearch = computed(() => this.options().length > this.searchThreshold());

  protected emptyValue(): PfMultiSelectValue[] {
    return [];
  }

  protected toggleOpen(): void {
    if (this.isDisabled() || this.readonly()) {
      return;
    }
    this.open.update((open) => !open);
    if (!this.open()) {
      this.markTouched();
    }
  }

  protected toggle(option: SelectOption<PfMultiSelectValue>): void {
    if (option.disabled) {
      return;
    }
    const selected = new Set(this.current());
    if (selected.has(option.value)) {
      selected.delete(option.value);
    } else {
      selected.add(option.value);
    }
    // Keep the order of the options, not the order of the clicks.
    this.updateValue(
      this.options()
        .filter((item) => selected.has(item.value))
        .map((item) => item.value),
    );
  }

  protected selectAll(): void {
    this.updateValue(
      this.options()
        .filter((option) => !option.disabled)
        .map((option) => option.value),
    );
  }

  protected clear(event?: Event): void {
    event?.stopPropagation();
    this.updateValue([]);
  }

  protected onSearch(event: Event): void {
    this.search.set((event.target as HTMLInputElement).value);
  }

  @HostListener('document:click', ['$event'])
  protected onDocumentClick(event: MouseEvent): void {
    if (this.open() && !this.host.nativeElement.contains(event.target as Node)) {
      this.open.set(false);
      this.markTouched();
    }
  }

  @HostListener('keydown.escape')
  protected onEscape(): void {
    if (this.open()) {
      this.open.set(false);
      this.markTouched();
    }
  }
}
