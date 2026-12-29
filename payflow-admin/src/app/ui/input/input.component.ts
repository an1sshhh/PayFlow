import { NgClass, NgStyle } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, Input, OnDestroy, forwardRef, input, output, signal, viewChild } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import { PfFieldRef } from '../field/field-ref';
import { PfFieldShellComponent } from '../field/field-shell.component';
import { rejectedText } from './input-validation';

/**
 * Single-line text or number field.
 *
 *   <pf-input label="Amount" type="number" [(ngModel)]="amount" [errorMessage]="amountError" />
 *
 * A number field emits numbers, and an emptied one emits 0. A digitOnly field emits text.
 */
@Component({
  selector: 'pf-input',
  standalone: true,
  imports: [NgClass, NgStyle, PfFieldShellComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './input.component.html',
  styleUrl: './input.component.scss',
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => PfInputComponent), multi: true }],
})
export class PfInputComponent implements ControlValueAccessor, OnDestroy {
  readonly type = input<'text' | 'number' | 'email' | 'password' | 'url' | 'time' | 'datetime-local'>('text');
  readonly label = input<string>('');
  readonly placeholder = input<string>('');
  readonly required = input<boolean>(false);
  readonly readonly = input<boolean>(false);
  readonly maxLength = input<number | null>(null);
  /** Number fields only: a larger entry becomes 0. */
  readonly max = input<number | null>(null);
  readonly errorMessage = input<string>('');
  readonly inputStyles = input<Record<string, string>>({});
  readonly labelStyles = input<Record<string, string>>({});
  readonly inputClass = input<string>('');
  readonly labelClass = input<string>('');
  readonly autocomplete = input<string>('off');
  readonly name = input<string>('');
  /** Drops everything but digits and emits the result as text. */
  readonly digitOnly = input<boolean>(false);
  /** With digitOnly: "007" becomes "7". Leave off where a leading zero counts, such as card BINs. */
  readonly stripLeadingZeros = input<boolean>(false);
  /** With digitOnly: an edit that would go above this is refused and the last value stays. */
  readonly maxValue = input<number | null>(null);
  /** Milliseconds `debouncedValueChange` waits. */
  readonly debounceTime = input<number>(0);
  readonly rightText = input<string>('');
  readonly rightTextStyles = input<Record<string, string>>({});
  readonly rightTextClass = input<string>('');
  readonly isLoading = input<boolean>(false);
  readonly width = input<string>('350px');
  /** Text fields only: refuses script-like text and unusual characters as they are typed or pasted. */
  readonly enableValidation = input<boolean>(false);
  /** Regular expressions that are refused as well. */
  readonly customValidationPatterns = input<string[]>([]);
  readonly validationErrorMessage = input<string>('Invalid input detected. Please remove special characters or scripts.');

  readonly valueChange = output<string | number>();
  readonly debouncedValueChange = output<string | number>();
  readonly inputBlur = output<Event>();
  readonly inputFocus = output<Event>();
  readonly inputKeydown = output<KeyboardEvent>();
  readonly inputPaste = output<ClipboardEvent>();
  readonly validationErrorEvent = output<string>();

  readonly inputRef = viewChild.required<ElementRef<HTMLInputElement>>('control');

  private readonly currentValue = signal<string | number>('');
  private readonly isDisabled = signal(false);

  @Input()
  get value(): string | number {
    return this.currentValue();
  }
  set value(value: string | number) {
    this.currentValue.set(value);
  }

  @Input()
  get disabled(): boolean {
    return this.isDisabled();
  }
  set disabled(disabled: boolean) {
    this.isDisabled.set(disabled);
  }

  protected readonly field = new PfFieldRef('input', this.label, this.errorMessage);

  private onChange: (value: string | number) => void = () => undefined;
  private onTouched: () => void = () => undefined;
  private debounceTimer?: ReturnType<typeof setTimeout>;

  protected onInput(event: Event): void {
    const target = event.target as HTMLInputElement;
    const value = this.digitOnly() ? this.readDigits(target) : this.readValue(target);
    if (value === null) this.restore(target);
    else this.commit(value);
  }

  protected onBlur(event: Event): void {
    const target = event.target as HTMLInputElement;
    if (this.type() === 'number' && this.isOverMax(Number(target.value))) {
      target.value = '0';
      this.currentValue.set(0);
      this.valueChange.emit(0);
      this.onChange(0);
    }
    this.onTouched();
    this.inputBlur.emit(event);
  }

  /** The wheel must scroll the page, not change the amount in a focused number field (VP-3526). */
  protected onWheel(event: WheelEvent): void {
    const target = event.target as HTMLInputElement;
    if (this.type() === 'number' && document.activeElement === target) target.blur();
  }

  protected onPaste(event: ClipboardEvent): void {
    if (this.isRefused(event.clipboardData?.getData('text') || '')) event.preventDefault();
    else this.inputPaste.emit(event);
  }

  writeValue(value: string | number | null | undefined): void {
    this.currentValue.set(value ?? '');
  }

  registerOnChange(fn: (value: string | number) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.isDisabled.set(isDisabled);
  }

  /** The digits typed, or null when they go over the cap. */
  private readDigits(target: HTMLInputElement): string | null {
    let digits = target.value.replace(/\D+/g, '');
    if (this.stripLeadingZeros() && digits.length > 1) digits = digits.replace(/^0+/, '') || '0';

    const cap = this.maxValue();
    if (cap !== null && digits !== '' && Number(digits) > cap) return null;
    if (target.value !== digits) target.value = digits;
    return digits;
  }

  /** The value typed, or null when the text is not allowed. */
  private readValue(target: HTMLInputElement): string | number | null {
    if (this.type() === 'number') {
      const value = Number(target.value);
      if (!this.isOverMax(value)) return value;
      target.value = '0';
      return 0;
    }
    return this.isRefused(target.value) ? null : target.value;
  }

  private commit(value: string | number): void {
    this.currentValue.set(value);
    this.valueChange.emit(value);
    this.onChange(value);

    clearTimeout(this.debounceTimer);
    if (this.debounceTime() > 0) {
      this.debounceTimer = setTimeout(() => this.debouncedValueChange.emit(value), this.debounceTime());
    } else {
      this.debouncedValueChange.emit(value);
    }
  }

  private restore(target: HTMLInputElement): void {
    target.value = String(this.currentValue() ?? '');
  }

  private isOverMax(value: number): boolean {
    const max = this.max();
    return max !== null && value > max;
  }

  private isRefused(text: string): boolean {
    if (!this.enableValidation() || this.type() !== 'text') return false;
    const reason = rejectedText(text, this.customValidationPatterns() ?? []);
    if (reason) this.validationErrorEvent.emit(this.validationErrorMessage() || reason);
    return !!reason;
  }

  ngOnDestroy(): void {
    clearTimeout(this.debounceTimer);
  }
}
