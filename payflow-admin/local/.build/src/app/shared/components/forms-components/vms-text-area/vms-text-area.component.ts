import { Component, Input, forwardRef, input, output, ChangeDetectionStrategy, ChangeDetectorRef, inject } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import { CommonModule } from '@angular/common';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-text-area',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './vms-text-area.component.html',
  styleUrls: ['./vms-text-area.component.scss'],
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => VmsTextAreaComponent),
      multi: true
    }
  ]
})
export class VmsTextAreaComponent implements ControlValueAccessor {
  readonly label = input<string>('');
  readonly placeholder = input('');
  readonly formControlName = input<string>('');
  readonly rows = input<number>(3);
  readonly cols = input<number>(50);
  readonly maxlength = input<number | null>(null);
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (ControlValueAccessor: disabled is mutated internally via setDisabledState().)
  @Input() disabled: boolean = false;
  readonly readonly = input<boolean>(false);
  readonly required = input<boolean>(false);
  readonly errorMessage = input<string>('');
  readonly autoResize = input<boolean>(false);
  readonly inputStyles = input<{
    [key: string]: string;
}>({});
  readonly labelStyles = input<{
    [key: string]: string;
}>({});
  readonly inputClass = input<string>('');
  readonly labelClass = input<string>('');
  readonly autocomplete = input<string>('off');
  readonly width = input<string>('350px');

  /** Output Events */

  /** Emitted when the textarea value changes through user input */
  readonly inputChange = output<string>();//NOSONAR

  /** Emitted when the textarea gains focus */
  readonly focus = output<Event>();//NOSONAR

  /** Emitted when the textarea loses focus */
  readonly blur = output<Event>();//NOSONAR

  /** Emitted when a key is released in the textarea */
  readonly keyup = output<KeyboardEvent>();//NOSONAR

  /** Emitted when a key is pressed in the textarea */
  readonly keydown = output<KeyboardEvent>();//NOSONAR 

  /** Emitted when the textarea value changes (including programmatic changes) */
  readonly valueChange = output<string>();//NOSONAR

  /** Emitted when the textarea is auto-resized, contains height information */
  readonly textareaResize = output<{
    height: number;
    scrollHeight: number;
}>(); //NOSONAR

  // Generate unique ID for accessibility
  private _uniqueId = `vms-textarea-${Math.random().toString(36).substr(2, 9)}`; // NOSONAR

  private _value: string = '';
  private onChange = (value: string) => { };
  private onTouched = () => { };
  private readonly cdr = inject(ChangeDetectorRef);

  get inputValue(): string {
    return this._value;
  }

  set inputValue(value: string) {
    this._value = value;
    this.onChange(value);
    this.valueChange.emit(value);
  }

  // ControlValueAccessor implementation
  writeValue(value: string): void {
    this._value = value || '';
    this.cdr.markForCheck();
  }

  registerOnChange(fn: (value: string) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.disabled = isDisabled;
    this.cdr.markForCheck();
  }

  onInput(event: Event): void {
    const target = event.target as HTMLTextAreaElement;
    this.inputValue = target.value;
    this.inputChange.emit(target.value);

    // Handle auto-resize functionality
    if (this.autoResize()) {
      this.handleAutoResize(target);
    }
  }

  onBlur(event: Event): void {
    this.onTouched();
    this.blur.emit(event);
  }

  onFocus(event: Event): void {
    this.focus.emit(event);
  }

  onKeyUp(event: KeyboardEvent): void {
    this.keyup.emit(event);
  }

  onKeyDown(event: KeyboardEvent): void {
    this.keydown.emit(event);
  }

  private handleAutoResize(textarea: HTMLTextAreaElement): void {
    textarea.style.height = 'auto';
    textarea.style.height = textarea.scrollHeight + 'px';

    // Emit resize event with dimensions
    this.textareaResize.emit({
      height: textarea.offsetHeight,
      scrollHeight: textarea.scrollHeight
    });
  }

  get uniqueId(): string {
    return this._uniqueId;
  }

  get hasError(): boolean {
    return !!this.errorMessage();
  }

  get textareaClasses(): string {
    let classes = 'vms-textarea';
    const inputClass = this.inputClass();
    if (inputClass) {
      classes += ` ${inputClass}`;
    }
    if (this.hasError) {
      classes += ' vms-textarea-error';
    }
    if (this.disabled) {
      classes += ' vms-textarea-disabled';
    }
    if (this.readonly()) {
      classes += ' vms-textarea-readonly';
    }
    return classes;
  }

  get labelClasses(): string {
    let classes = 'vms-input-label';
    const labelClass = this.labelClass();
    if (labelClass) {
      classes += ` ${labelClass}`;
    }
    return classes;
  }
}
