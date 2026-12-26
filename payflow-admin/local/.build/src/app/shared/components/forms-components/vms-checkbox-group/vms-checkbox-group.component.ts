import { Component, Input, forwardRef, OnInit, OnChanges, SimpleChanges, input, output, ChangeDetectionStrategy, ChangeDetectorRef, inject } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR, FormControl, FormArray } from '@angular/forms';

import { VmsCheckboxComponent } from '../vms-checkbox/vms-checkbox.component';

export interface CheckboxOption {
  [key: string]: any;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-checkbox-group',
  standalone: true,
  imports: [VmsCheckboxComponent],
  templateUrl: './vms-checkbox-group.component.html',
  styleUrls: ['./vms-checkbox-group.component.scss'],
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => VmsCheckboxGroupComponent),
      multi: true
    }
  ]
})
export class VmsCheckboxGroupComponent implements ControlValueAccessor, OnInit, OnChanges {
  readonly label = input<string>('');
  readonly options = input<CheckboxOption[]>([]);
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (ControlValueAccessor + two-way [(selectedValues)]: writeValue(),
  //  onCheckboxChange(), selectAll(), and clearAll() all mutate this directly.)
  @Input() selectedValues: unknown[] = [];
  readonly formControlName = input<string>('');
  readonly formArray = input<FormArray | null>(null);
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (ControlValueAccessor: disabled is mutated internally via setDisabledState().)
  @Input() disabled: boolean = false;
  readonly readonly = input<boolean>(false);
  readonly required = input<boolean>(false);
  readonly layout = input<'horizontal' | 'vertical'>('vertical');
  readonly valueKey = input<string>('value');
  readonly labelKey = input<string>('label');
  readonly name = input<string>('');
  readonly hint = input<string>('');
  readonly checkboxClass = input<string>('');
  readonly labelClass = input<string>('');
  readonly id = input<string>('');
  readonly errorMessage = input<string>('');

  readonly change = output<unknown[]>(); //NOSONAR
  readonly selectedValuesChange = output<unknown[]>(); //NOSONAR
  readonly selectionChange = output<{
    option: CheckboxOption;
    checked: boolean;
}>(); //NOSONAR

  private onChange = (value: unknown[]) => {};
  private onTouched = () => {};
  private _groupId: string = '';
  private readonly cdr = inject(ChangeDetectorRef);

  ngOnInit(): void {  //NOSONAR
    // No need to set id here, getGroupId() will handle it
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['selectedValues'] && this.selectedValues) {
      this.onChange(this.selectedValues);
    }
  }

  get isDisabled(): boolean {
    return this.disabled;
  }

  get isRequired(): boolean {
    return this.required();
  }

  get hasError(): boolean {
    return this.errorMessage() !== '';
  }

  get computedErrorMessage(): string {
    return this.errorMessage();
  }

  isOptionSelected(option: CheckboxOption): boolean {
    if (!this.selectedValues) return false;
    const optionValue = this.getOptionValue(option);
    return this.selectedValues.includes(optionValue);
  }

  getOptionValue(option: CheckboxOption): unknown {
    return option[this.valueKey()];
  }

  getOptionLabel(option: CheckboxOption): string {
    return option[this.labelKey()] || option[this.valueKey()] || '';
  }

  onCheckboxChange(option: CheckboxOption, checked: boolean): void {
    if (this.isDisabled || this.readonly()) return;

    const optionValue = this.getOptionValue(option);
    let newSelectedValues = [...(this.selectedValues || [])];

    if (checked) {
      if (!newSelectedValues.includes(optionValue)) {
        newSelectedValues.push(optionValue);
      }
    } else {
      newSelectedValues = newSelectedValues.filter(value => value !== optionValue);
    }

    this.selectedValues = newSelectedValues;
    this.onChange(this.selectedValues);
    this.onTouched();
    this.change.emit(this.selectedValues);
    this.selectedValuesChange.emit(this.selectedValues);
    this.selectionChange.emit({ option, checked });

    // Update FormArray if provided
    if (this.formArray()) {
      this.updateFormArray(newSelectedValues);
    }
  }

  private updateFormArray(values: unknown[]): void {
    const formArray = this.formArray();
    if (!formArray) return;

    // Clear existing controls
    while (formArray.length) {
      formArray.removeAt(0);
    }

    // Add new controls
    values.forEach(value => {
      this.formArray()!.push(new FormControl(value));
    });
  }

  selectAll(): void {
    if (this.isDisabled || this.readonly()) return;

    const allValues = this.options().map(option => this.getOptionValue(option));
    this.selectedValues = [...allValues];
    this.onChange(this.selectedValues);
    this.onTouched();
    this.change.emit(this.selectedValues);
    this.selectedValuesChange.emit(this.selectedValues);

    if (this.formArray()) {
      this.updateFormArray(this.selectedValues);
    }
  }

  clearAll(): void {
    if (this.isDisabled || this.readonly()) return;

    this.selectedValues = [];
    this.onChange(this.selectedValues);
    this.onTouched();
    this.change.emit(this.selectedValues);
    this.selectedValuesChange.emit(this.selectedValues);

    if (this.formArray()) {
      this.updateFormArray(this.selectedValues);
    }
  }

  getGroupId(): string {
    if (!this._groupId) {
      this._groupId = this.id() || this.name() || 'vms-checkbox-group-' + Math.random().toString(36).substr(2, 9); // NOSONAR
    }
    return this._groupId;
  }

  getCheckboxId(option: CheckboxOption, index: number): string {
    const baseId = this.getGroupId();
    const optionValue = this.getOptionValue(option);
    return `${baseId}-option-${index}-${optionValue}`;
  }

  // ControlValueAccessor implementation
  writeValue(value: unknown[]): void {
    this.selectedValues = value || [];
    this.cdr.markForCheck();
  }

  registerOnChange(fn: (value: unknown[]) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.disabled = isDisabled;
    this.cdr.markForCheck();
  }
}
