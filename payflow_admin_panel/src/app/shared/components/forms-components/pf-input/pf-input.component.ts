import { Component, computed, input, output, signal } from '@angular/core';

import { PfIconComponent, IconName } from '../../ui-components/pf-icon/pf-icon.component';
import { PfValidationMessageComponent } from '../pf-validation-message/pf-validation-message.component';
import { PfControlBase } from '../pf-control.base';

export type PfInputType = 'text' | 'email' | 'password' | 'number' | 'url' | 'tel' | 'search';
export type PfInputValue = string | number | null;

/**
 * Text / number input with label, hint, validation message, optional prefix icon or text,
 * suffix text and a show/hide toggle for passwords.
 *
 *   <pf-input formControlName="email" label="Email" type="email" autocomplete="email"></pf-input>
 *   <pf-input formControlName="amount" label="Amount" type="number" prefixText="₹" [step]="0.01"></pf-input>
 *
 * `type="number"` emits numbers (or null when empty); every other type emits strings.
 */
@Component({
  selector: 'pf-input',
  standalone: true,
  imports: [PfIconComponent, PfValidationMessageComponent],
  templateUrl: './pf-input.component.html',
  styleUrls: ['./pf-input.component.scss'],
})
export class PfInputComponent extends PfControlBase<PfInputValue> {
  readonly type = input<PfInputType>('text');
  readonly size = input<'sm' | 'md'>('md');
  readonly prefixIcon = input<IconName | null>(null);
  readonly prefixText = input<string>('');
  readonly suffixText = input<string>('');
  readonly autocomplete = input<string>('off');
  readonly inputmode = input<string>('');
  readonly maxLength = input<number | null>(null);
  readonly min = input<number | null>(null);
  readonly max = input<number | null>(null);
  readonly step = input<number | null>(null);
  readonly monospace = input<boolean>(false);
  readonly autofocus = input<boolean>(false);

  /** Emits when Enter is pressed inside the input. */
  readonly enterPressed = output<void>();

  protected readonly revealed = signal(false);
  protected readonly effectiveType = computed(() =>
    this.type() === 'password' && this.revealed() ? 'text' : this.type(),
  );
  protected readonly displayValue = computed(() => {
    const value = this.current();
    return value === null || value === undefined ? '' : String(value);
  });

  protected emptyValue(): PfInputValue {
    return this.type() === 'number' ? null : '';
  }

  protected onInput(event: Event): void {
    const raw = (event.target as HTMLInputElement).value;
    if (this.type() === 'number') {
      const parsed = raw.trim() === '' ? null : Number(raw);
      this.updateValue(parsed === null || Number.isNaN(parsed) ? null : parsed);
      return;
    }
    this.updateValue(raw);
  }

  protected onBlur(): void {
    this.markTouched();
  }

  protected toggleReveal(): void {
    this.revealed.update((revealed) => !revealed);
  }
}
