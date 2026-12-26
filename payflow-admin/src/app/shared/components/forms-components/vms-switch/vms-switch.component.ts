import { Component, Input, forwardRef, input, output, ChangeDetectionStrategy, ChangeDetectorRef, inject } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import { CommonModule } from '@angular/common';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-switch',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './vms-switch.component.html',
  styleUrls: ['./vms-switch.component.scss'],
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => VmsSwitchComponent),
      multi: true
    }
  ]
})
export class VmsSwitchComponent implements ControlValueAccessor {
  readonly label = input<string>('');
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (ControlValueAccessor: checked is mutated internally via writeValue(),
  //  onSwitchChange(), and onSwitchClick().)
  @Input() checked: boolean = false;
  readonly formControlName = input<string>('');
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (ControlValueAccessor: disabled is mutated internally via setDisabledState().)
  @Input() disabled: boolean = false;
  readonly readonly = input<boolean>(false);
  readonly required = input<boolean>(false);
  readonly onLabel = input<string>('');
  readonly offLabel = input<string>('');
  readonly color = input<string>('');
  readonly size = input<'small' | 'medium' | 'large'>('medium');
  readonly labelPosition = input<'left' | 'right' | 'top'>('right');
  readonly hint = input<string>('');
  readonly inputClass = input<string>('');
  readonly labelClass = input<string>('');
  readonly inputStyles = input<any>({});
  readonly labelStyles = input<any>({});
  readonly colorMode = input<'default' | 'status' | 'downtime'>('default'); // New color mode option

  readonly change = output<boolean>(); //NOSONAR

  // Generate unique ID for the component
  uniqueId: string = `vms-switch-${Math.random().toString(36).substr(2, 9)}`; // NOSONAR

  private onChange = (value: boolean) => { };
  private onTouched = () => { };
  private readonly cdr = inject(ChangeDetectorRef);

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

  onSwitchChange(event: Event): void {
    if (this.disabled || this.readonly()) {
      return;
    }

    const target = event.target as HTMLInputElement;
    const newValue = target.checked;

    // Update the checked state
    this.checked = newValue;

    // Call the form control callbacks
    this.onChange(newValue);
    this.onTouched();

    // Emit the change event
    this.change.emit(newValue);
  }

  onSwitchClick(): void {
    if (this.disabled || this.readonly()) {
      return;
    }

    // Toggle the checked state
    this.checked = !this.checked;

    // Call the form control callbacks
    this.onChange(this.checked);
    this.onTouched();

    // Emit the change event
    this.change.emit(this.checked);
  }

  // Get the display label based on current state
  get displayLabel(): string {
    const onLabel = this.onLabel();
    const offLabel = this.offLabel();
    if (onLabel && offLabel) {
      return this.checked ? onLabel : offLabel;
    }
    return this.label();
  }

  get switchClasses(): string {
    const classes = ['vms-switch'];
    classes.push(`vms-switch--${this.size()}`);
    if (this.disabled) classes.push('vms-switch--disabled');
    if (this.readonly()) classes.push('vms-switch--readonly');
    const inputClass = this.inputClass();
    if (inputClass) classes.push(inputClass);
    return classes.join(' ');
  }

  get switchStyles(): any {
    let checkedColor = this.color();
    let uncheckedColor = '#ccc'; // Default unchecked color

    // Handle different color modes
    const colorMode = this.colorMode();
    if (colorMode === 'status') {
      // Green when checked (active/enabled), red when unchecked (inactive/disabled)
      checkedColor = '#4CAF50';
      uncheckedColor = '#375a81';
    } else if (colorMode === 'downtime') {
      // For downtime mode: 
      // - checked = true = UP/operational = GREEN
      // - checked = false = DOWN/in downtime = RED
      checkedColor = '#4CAF50';
      uncheckedColor = '#375a81';
    }

    const baseStyles: Record<string, string> = {};
    if (checkedColor) {
      baseStyles['--switch-color'] = checkedColor;
    }
    if (uncheckedColor) {
      baseStyles['--switch-color-unchecked'] = uncheckedColor;
    }

    return { ...baseStyles, ...this.inputStyles() };
  }

  get combinedLabelStyles(): Record<string, string | number> {
    return this.labelStyles() || {};
  }

  get wrapperClasses(): string {
    const classes = ['vms-switch-wrapper'];
    classes.push(`vms-switch-wrapper--${this.labelPosition()}`);
    return classes.join(' ');
  }

  get labelClasses(): string {
    const classes = ['vms-switch-label'];
    const labelClass = this.labelClass();
    if (labelClass) classes.push(labelClass);
    return classes.join(' ');
  }
}