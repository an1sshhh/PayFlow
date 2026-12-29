import { ChangeDetectionStrategy, Component, forwardRef, signal } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import { PfIconComponent } from '../icon/icon.component';

export interface PfSearchValue {
  text: string;
  /** Kept from the value the form wrote. Nothing in this control changes it. */
  field: unknown;
}

/** Plain search box for a form. For a list with its own search event, use pf-search-bar. */
@Component({
  selector: 'pf-search',
  standalone: true,
  imports: [PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <pf-icon name="search" [size]="16" />
    <input
      type="text"
      role="searchbox"
      placeholder="Search"
      aria-label="Search"
      autocomplete="off"
      spellcheck="false"
      [value]="value().text"
      [disabled]="isDisabled()"
      (input)="onInput($event)"
      (blur)="onTouched()"
    />
  `,
  styleUrl: './search.component.scss',
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => PfSearchComponent), multi: true }],
  host: { '[class.disabled]': 'isDisabled()' },
})
export class PfSearchComponent implements ControlValueAccessor {
  protected readonly value = signal<PfSearchValue>({ text: '', field: null });
  protected readonly isDisabled = signal(false);

  protected onInput(event: Event): void {
    this.value.update(value => ({ ...value, text: (event.target as HTMLInputElement).value }));
    this.onChange(this.value());
  }

  writeValue(value: PfSearchValue | null): void {
    this.value.set(value || { text: '', field: null });
  }

  registerOnChange(fn: (value: PfSearchValue) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.isDisabled.set(isDisabled);
  }

  private onChange: (value: PfSearchValue) => void = () => undefined;
  protected onTouched: () => void = () => undefined;
}
