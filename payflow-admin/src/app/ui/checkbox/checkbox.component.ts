import { NgClass, NgStyle } from '@angular/common';
import { ChangeDetectionStrategy, Component, Input, forwardRef, input, output, signal } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import { PfFieldRef } from '../field/field-ref';

/**
 * Checkbox with an optional label.
 *
 *   <pf-checkbox label="Daily" [(ngModel)]="daily" />
 *   <pf-checkbox label="CSV" [checked]="csv" (onValueChange)="csv = $event" />
 */
@Component({
  selector: 'pf-checkbox',
  standalone: true,
  imports: [NgClass, NgStyle],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './checkbox.component.html',
  styleUrl: './checkbox.component.scss',
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => PfCheckboxComponent), multi: true }],
})
export class PfCheckboxComponent implements ControlValueAccessor {
  readonly label = input<string>('');
  readonly readonly = input<boolean>(false);
  readonly required = input<boolean>(false);
  readonly value = input<unknown>('');
  readonly name = input<string>('');
  /** Id of the box itself. Falls back to the name, then the form control name. */
  readonly id = input<string>('');
  readonly formControlName = input<string>('');
  readonly color = input<string>('');
  readonly size = input<'small' | 'medium' | 'large'>('medium');
  readonly labelPosition = input<'left' | 'right'>('right');
  readonly inputStyles = input<Record<string, string>>({});
  readonly labelStyles = input<Record<string, string>>({});
  readonly inputClass = input<string>('');
  readonly labelClass = input<string>('');
  readonly errorMessage = input<string>('');

  // eslint-disable-next-line @angular-eslint/no-output-on-prefix -- pages bind this name
  readonly onValueChange = output<boolean>();

  private readonly isChecked = signal(false);
  private readonly isDisabled = signal(false);

  @Input()
  get checked(): boolean {
    return this.isChecked();
  }
  set checked(checked: boolean) {
    this.isChecked.set(checked);
  }

  @Input()
  get disabled(): boolean {
    return this.isDisabled();
  }
  set disabled(disabled: boolean) {
    this.isDisabled.set(disabled);
  }

  protected readonly field = new PfFieldRef('checkbox', this.label, this.errorMessage);

  private onChange: (checked: boolean) => void = () => undefined;
  private onTouched: () => void = () => undefined;

  protected onNativeChange(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this.isChecked.set(checked);
    this.onChange(checked);
    this.onTouched();
    this.onValueChange.emit(checked);
  }

  /** The browser ignores `readonly` on a checkbox, so stop the tick before it shows. */
  protected onClick(event: Event): void {
    if (this.readonly()) event.preventDefault();
  }

  writeValue(checked: boolean): void {
    this.isChecked.set(checked);
  }

  registerOnChange(fn: (checked: boolean) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.isDisabled.set(isDisabled);
  }
}
