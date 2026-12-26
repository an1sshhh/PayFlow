import { Component, Input, forwardRef, OnInit, OnChanges, SimpleChanges, input, output, ChangeDetectionStrategy, ChangeDetectorRef, inject } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import { CommonModule } from '@angular/common';

export interface RadioOption {
  [key: string]: any;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-radio-group',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './vms-radio-group.component.html',
  styleUrls: ['./vms-radio-group.component.scss'],
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => VmsRadioGroupComponent),
      multi: true
    }
  ]
})
export class VmsRadioGroupComponent implements ControlValueAccessor, OnInit, OnChanges {
  readonly label = input<string>('');
  readonly options = input<RadioOption[]>([]);
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (ControlValueAccessor + two-way [(selectedValue)]: writeValue() and
  //  onRadioChange() mutate this directly.)
  @Input() selectedValue: any = null;
  readonly formControlName = input<string>('');
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (ControlValueAccessor: disabled is mutated internally via setDisabledState().)
  @Input() disabled: boolean = false;
  readonly readonly = input<boolean>(false);
  readonly required = input<boolean>(false);
  readonly layout = input<'horizontal' | 'vertical'>('vertical');
  readonly valueKey = input<string>('value');
  readonly labelKey = input<string>('label');
  readonly errorMessage = input<string>('');
  readonly name = input<string>('');
  readonly hint = input<string>('');
  readonly radioStyles = input<{
    [key: string]: string;
}>({});
  readonly labelStyles = input<{
    [key: string]: string;
}>({});
  readonly radioClass = input<string>('');
  readonly labelClass = input<string>('');
  readonly id = input<string>('');

  readonly change = output<any>(); //NOSONAR
  readonly selectionChange = output<{
    option: RadioOption;
    value: any;
}>(); //NOSONAR
  readonly selectedValueChange = output<any>(); //NOSONAR

  private onChange = (value: any) => {};
  private onTouched = () => {};
  private _groupId: string = '';
  private _programmaticChange = false;
  private readonly cdr = inject(ChangeDetectorRef);

  ngOnInit(): void { //NOSONAR
    // Initialize group ID if needed
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['selectedValue'] && !changes['selectedValue'].isFirstChange()) {
      // Only call onChange if this is not a programmatic change from within the component
      if (!this._programmaticChange) {
        this.onChange(this.selectedValue);
      }
      this._programmaticChange = false;
    }
  }

  get isDisabled(): boolean {
    return this.disabled;
  }

  get isRequired(): boolean {
    return this.required();
  }

  getGroupId(): string {
    if (!this._groupId) {
      this._groupId = this.id() || this.name() || 'vms-radio-group-' + Math.random().toString(36).substr(2, 9); // NOSONAR
    }
    return this._groupId;
  }

  getRadioId(option: RadioOption, index: number): string {
    const baseId = this.getGroupId();
    const optionValue = this.getOptionValue(option);
    return `${baseId}-option-${index}-${optionValue}`;
  }

  getOptionValue(option: RadioOption): any {
    return option[this.valueKey()];
  }

  getOptionLabel(option: RadioOption): string {
    return option[this.labelKey()];
  }

  isOptionSelected(option: RadioOption): boolean {
    return this.selectedValue === this.getOptionValue(option);
  }

  onRadioChange(option: RadioOption, event: Event): void {
    if (this.disabled || this.readonly()) {
      return;
    }

    const target = event.target as HTMLInputElement;
    if (target.checked) {
      const value = this.getOptionValue(option);
      
      // Only emit if the value has actually changed
      if (this.selectedValue !== value) {
        this._programmaticChange = true;
        this.selectedValue = value;
        this.onChange(value);
        this.onTouched();
        this.change.emit(value);
        this.selectedValueChange.emit(value);
        this.selectionChange.emit({option, value});
      }
    }
  }

  // ControlValueAccessor implementation
  writeValue(value: any): void {
    this._programmaticChange = true;
    this.selectedValue = value;
    this.cdr.markForCheck();
  }

  registerOnChange(fn: (value: any) => void): void {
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
