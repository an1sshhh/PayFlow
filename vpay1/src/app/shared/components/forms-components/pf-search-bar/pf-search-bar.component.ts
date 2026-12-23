import { Component, DestroyRef, ElementRef, inject, input, output, viewChild } from '@angular/core';

import { PfIconComponent } from '../../ui-components/pf-icon/pf-icon.component';
import { PfControlBase } from '../pf-control.base';

/**
 * Search box for list pages. Without a visible `label` its accessible name is `ariaLabel`, then
 * the placeholder, then "Search".
 *
 * Search box for list pages. Emits `search` after the user stops typing (`debounceMs`),
 * immediately on Enter, and with '' when cleared. Also usable with `formControlName`.
 *
 *   <pf-search-bar placeholder="Payment id, order id or email" (search)="onSearch($event)"></pf-search-bar>
 */
@Component({
  selector: 'pf-search-bar',
  standalone: true,
  imports: [PfIconComponent],
  templateUrl: './pf-search-bar.component.html',
  styleUrls: ['./pf-search-bar.component.scss'],
})
export class PfSearchBarComponent extends PfControlBase<string> {
  readonly debounceMs = input<number>(350);
  readonly size = input<'sm' | 'md'>('md');

  readonly search = output<string>();

  private readonly control = viewChild<ElementRef<HTMLInputElement>>('control');
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    super();
    inject(DestroyRef).onDestroy(() => this.cancelTimer());
  }

  protected emptyValue(): string {
    return '';
  }

  protected onInput(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.updateValue(value);
    this.cancelTimer();
    this.timer = setTimeout(() => this.search.emit(value.trim()), this.debounceMs());
  }

  protected submit(): void {
    this.cancelTimer();
    this.search.emit(this.current().trim());
  }

  protected clear(): void {
    this.cancelTimer();
    this.updateValue('');
    this.search.emit('');
  }

  /** Clear button: the button disappears with the value, so keep focus in the field. */
  protected clearAndFocus(): void {
    this.clear();
    this.control()?.nativeElement.focus();
  }

  protected onBlur(): void {
    this.markTouched();
  }

  private cancelTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
