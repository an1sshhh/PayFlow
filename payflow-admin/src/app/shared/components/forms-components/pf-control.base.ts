import { Directive, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { ControlValueAccessor, NgControl, Validators } from '@angular/forms';

import { validationMessage } from '../../utils/form.util';
import { uniqueId } from '../../utils/object.util';

/**
 * Shared behaviour of every pf- form control (pf-input, pf-select, pf-multi-select,
 * pf-checkbox, pf-switch, pf-text-area, pf-date-picker, pf-search-bar).
 *
 * - Works with Reactive Forms (`formControlName` / `[formControl]`): the control registers
 *   itself as the value accessor, so no NG_VALUE_ACCESSOR provider is needed.
 * - Works without forms too: `[value]="status" (valueChange)="status = $event"`.
 * - Shows the first validation message of its control once it is touched (or the `error`
 *   input, which wins), including `server` errors put there by `applyServerIssues`.
 */
@Directive()
export abstract class PfControlBase<T> implements ControlValueAccessor {
  /** Visible label; also the field name used in validation messages. */
  readonly label = input<string>('');
  /** Helper text shown under the control while there is no error. */
  readonly hint = input<string>('');
  readonly placeholder = input<string>('');
  /**
   * Accessible name when there is no visible `label` (filters in a header, controls in a table
   * cell). Falls back to the placeholder; ignored while a visible label is shown.
   */
  readonly ariaLabel = input<string>('');
  /** Shows the required marker. Also derived from `Validators.required` on the bound control. */
  readonly required = input<boolean>(false);
  /** Disables the control when it is not bound to a form control (forms use `control.disable()`). */
  readonly disabled = input<boolean>(false);
  readonly readonly = input<boolean>(false);
  /** Explicit error message; wins over the bound control's validation errors. */
  readonly error = input<string>('');
  /** Overrides per validator key: `{ pattern: 'Use 4 digits.' }`. */
  readonly errorMessages = input<Record<string, string>>({});
  /** DOM id of the native control; generated when empty. */
  readonly fieldId = input<string>('');
  /** Value when the control is used without a form. */
  readonly value = input<T | undefined>(undefined);

  /** Emits every value the user picks or types. */
  readonly valueChange = output<T>();
  /** Emits when the control loses focus. */
  readonly blurred = output<void>();

  /**
   * The label as shown: a trailing colon is dropped ("From Date:" reads "From Date"), because
   * field labels never end in a colon and the label is also used in validation messages.
   */
  protected readonly fieldLabel = computed(() => this.label().trim().replace(/\s*:$/, ''));

  /** `aria-label` of the native control: null with a visible label, else ariaLabel or placeholder. */
  protected readonly accessibleName = computed<string | null>(() =>
    this.label() ? null : this.ariaLabel() || this.placeholder() || null,
  );

  protected readonly ngControl = inject(NgControl, { self: true, optional: true });
  protected readonly current = linkedSignal<T>(() => {
    const value = this.value();
    return value === undefined ? this.emptyValue() : value;
  });
  private readonly formDisabled = signal(false);
  protected readonly isDisabled = computed(() => this.disabled() || this.formDisabled());

  private readonly generatedId = uniqueId('pf-field');
  protected readonly controlId = computed(() => this.fieldId() || this.generatedId);
  protected readonly hintId = computed(() => `${this.controlId()}-hint`);
  protected readonly errorId = computed(() => `${this.controlId()}-error`);

  private notifyChange: (value: T) => void = () => undefined;
  private notifyTouched: () => void = () => undefined;

  constructor() {
    if (this.ngControl) {
      this.ngControl.valueAccessor = this;
    }
  }

  /** The value of an empty control ('' for text, null for a select, [] for a multi-select). */
  protected abstract emptyValue(): T;

  /** Validation message to show, or ''. Evaluated on every change detection cycle. */
  get errorText(): string {
    const explicit = this.error();
    if (explicit) {
      return explicit;
    }
    const control = this.ngControl?.control;
    if (!control || !control.invalid || !control.touched) {
      return '';
    }
    return validationMessage(control.errors, this.fieldLabel() || 'This field', this.errorMessages());
  }

  get isRequired(): boolean {
    return this.required() || (this.ngControl?.control?.hasValidator(Validators.required) ?? false);
  }

  /** `aria-describedby` of the native control: the error when there is one, else the hint. */
  get describedBy(): string | null {
    if (this.errorText) {
      return this.errorId();
    }
    return this.hint() ? this.hintId() : null;
  }

  writeValue(value: T | null | undefined): void {
    this.current.set(value === null || value === undefined ? this.emptyValue() : value);
  }

  registerOnChange(fn: (value: T) => void): void {
    this.notifyChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.notifyTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.formDisabled.set(isDisabled);
  }

  /** Call when the user changes the value. */
  protected updateValue(value: T): void {
    this.current.set(value);
    this.notifyChange(value);
    this.valueChange.emit(value);
  }

  /** Call when the native control loses focus. */
  protected markTouched(): void {
    this.notifyTouched();
    this.blurred.emit();
  }
}
