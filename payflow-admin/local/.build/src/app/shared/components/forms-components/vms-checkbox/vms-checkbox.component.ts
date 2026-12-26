import { Component, Input, forwardRef, input, output, ChangeDetectionStrategy, ChangeDetectorRef, inject } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import { CommonModule } from '@angular/common';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-checkbox',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './vms-checkbox.component.html',
  styleUrls: ['./vms-checkbox.component.scss'],
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => VmsCheckboxComponent),
      multi: true
    }
  ]
})
export class VmsCheckboxComponent implements ControlValueAccessor {
  readonly label = input<string>('');
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (ControlValueAccessor: checked is mutated internally via writeValue()
  //  and onCheckboxChange(), so it cannot be a read-only signal input.)
  @Input() checked: boolean = false;
  readonly formControlName = input<string>('');
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (ControlValueAccessor: disabled is mutated internally via setDisabledState().)
  @Input() disabled: boolean = false;
  readonly readonly = input<boolean>(false);
  readonly required = input<boolean>(false);
  readonly value = input<any>('');
  readonly name = input<string>('');
  readonly id = input<string>('');
  readonly color = input<string>('');
  readonly size = input<'small' | 'medium' | 'large'>('medium');
  readonly labelPosition = input<'left' | 'right'>('right');
  readonly inputStyles = input<{
    [key: string]: string;
}>({});
  readonly labelStyles = input<{
    [key: string]: string;
}>({});
  readonly inputClass = input<string>('');
  readonly labelClass = input<string>('');
  readonly errorMessage = input<string>('');

  readonly onValueChange = output<boolean>(); //NOSONAR

  private onChange = (value: boolean) => {};
  private onTouched = () => {};
  private _checkboxId: string = '';
  private readonly cdr = inject(ChangeDetectorRef);

  get isChecked(): boolean {
    return this.checked;
  }

  onCheckboxChange(event: Event): void {
    if (this.disabled || this.readonly()) {
      return;
    }

    const target = event.target as HTMLInputElement;
    this.checked = target.checked;
    this.onChange(this.checked);
    this.onTouched();
    this.onValueChange.emit(this.checked);
  }

  // ControlValueAccessor implementation
  writeValue(value: boolean): void {
    this.checked = value;
    this.cdr.markForCheck();
  }

  registerOnChange(fn: (value: boolean) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.disabled = isDisabled;
    this.cdr.markForCheck();
  }

  getSizeClass(): string {
    return `checkbox-${this.size()}`;
  }

  getCheckboxColor(): string {
    return this.color() || '#1A5FBE'
  }

  getCheckboxId(): string {
    if (!this._checkboxId) {
      this._checkboxId = this.id() || this.name() || this.formControlName() || 'vms-checkbox-' + Math.random().toString(36).substr(2, 9); // NOSONAR
    }
    return this._checkboxId;
  }
}
