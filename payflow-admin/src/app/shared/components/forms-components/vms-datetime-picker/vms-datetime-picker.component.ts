import { Component, Input, forwardRef, OnInit, input, output, ChangeDetectionStrategy, ChangeDetectorRef, inject } from '@angular/core';

import { ControlValueAccessor, NG_VALUE_ACCESSOR, FormsModule } from '@angular/forms';

type TimeFormat = '12h' | '24h';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-datetime-picker',
  standalone: true,
  imports: [FormsModule],
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => VmsDatetimePickerComponent),
      multi: true
    }
  ],
  template: `
    <div class="vms-datetime-picker" [class.disabled]="disabled" [class.focused]="isFocused">
      <!-- Label -->
      @if (label()) {
        <label class="datetime-label" [for]="inputId">
          {{ label() }}
          @if (required()) {
            <span class="required-indicator">*</span>
          }
        </label>
      }

      <!-- DateTime Input Container -->
      <div class="datetime-input-container">
        <!-- Date Input -->
        <div class="date-section">
          <input
            [id]="inputId"
            type="date"
            class="date-input"
            [value]="dateValue"
            [disabled]="disabled"
            [min]="minDate()"
            [max]="maxDate()"
            (input)="onDateChange($event)"
            (focus)="onFocus()"
            (blur)="onBlur()"
            [attr.aria-label]="label() + ' date'"
            [attr.aria-describedby]="helpTextId"
            />
          <div class="input-icon date-icon">📅</div>
        </div>

        <!-- Time Input -->
        <div class="time-section">
          <input
            type="time"
            class="time-input"
            [value]="timeValue"
            [disabled]="disabled"
            [step]="showSeconds() ? 1 : 60"
            (input)="onTimeChange($event)"
            (focus)="onFocus()"
            (blur)="onBlur()"
            [attr.aria-label]="label() + ' time'"
            />
          <div class="input-icon time-icon">🕐</div>
        </div>

        <!-- Clear Button -->
        @if (value && !disabled && clearable()) {
          <button
            type="button"
            class="clear-btn"
            (click)="clear()"
            [attr.aria-label]="'Clear ' + label()">
            ✕
          </button>
        }
      </div>

      <!-- Now Button -->
      @if (showNowButton() && !disabled) {
        <button
          type="button"
          class="now-btn"
          (click)="setNow()"
          [attr.aria-label]="'Set current date and time'">
          Now
        </button>
      }

      <!-- Help Text -->
      @if (helpText()) {
        <div [id]="helpTextId" class="help-text">
          {{ helpText() }}
        </div>
      }

      <!-- Error Message -->
      @if (errorMessage()) {
        <div class="error-message" role="alert">
          {{ errorMessage() }}
        </div>
      }

      <!-- Format Examples -->
      @if (showExamples()) {
        <div class="format-examples">
          <small>
            Example: {{ getExampleFormat() }}
          </small>
        </div>
      }
    </div>
    `,
  styleUrls: ['./vms-datetime-picker.component.scss']
})
export class VmsDatetimePickerComponent implements OnInit, ControlValueAccessor {
  readonly label = input<string>('');
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (ControlValueAccessor: value is mutated internally via writeValue(),
  //  clear(), setNow(), and updateValue().)
  @Input() value: Date | string | null = null;
  readonly showSeconds = input<boolean>(false);
  readonly timeFormat = input<TimeFormat>('24h');
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (ControlValueAccessor: disabled is mutated internally via setDisabledState().)
  @Input() disabled: boolean = false;
  readonly required = input<boolean>(false);
  readonly clearable = input<boolean>(true);
  readonly showNowButton = input<boolean>(true);
  readonly showExamples = input<boolean>(false);
  readonly minDate = input<string>('');
  readonly maxDate = input<string>('');
  readonly helpText = input<string>('');
  readonly errorMessage = input<string>('');

  readonly datetimeChange = output<Date>(); //NOSONAR
  readonly valueChange = output<Date>(); //NOSONAR
  readonly focus = output<void>(); //NOSONAR
  readonly blur = output<void>(); //NOSONAR

  // Component state
  inputId: string = `vms-datetime-${Math.random().toString(36).substr(2, 9)}`; // NOSONAR
  helpTextId: string = `${this.inputId}-help`;
  isFocused: boolean = false;
  dateValue: string = '';
  timeValue: string = '';

  // ControlValueAccessor
  private onChange = (value: Date | null) => {};
  private onTouched = () => {};
  private readonly cdr = inject(ChangeDetectorRef);

  ngOnInit(): void {
    this.updateInputValues();
  }

  // ControlValueAccessor implementation
  writeValue(value: Date | string | null): void {
    this.value = value;
    this.updateInputValues();
    this.cdr.markForCheck();
  }

  registerOnChange(fn: (value: Date | null) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.disabled = isDisabled;
    this.cdr.markForCheck();
  }

  // Event handlers
  onDateChange(event: Event): void {
    const target = event.target as HTMLInputElement;
    this.dateValue = target.value;
    this.updateValue();
  }

  onTimeChange(event: Event): void {
    const target = event.target as HTMLInputElement;
    this.timeValue = target.value;
    this.updateValue();
  }

  onFocus(): void {
    this.isFocused = true;
    this.focus.emit();
  }

  onBlur(): void {
    this.isFocused = false;
    this.onTouched();
    this.blur.emit();
  }

  clear(): void {
    this.dateValue = '';
    this.timeValue = '';
    this.value = null;
    this.onChange(null);
    this.datetimeChange.emit(null!);
    this.valueChange.emit(null!);
  }

  setNow(): void {
    const now = new Date();
    this.value = now;
    this.updateInputValues();
    this.updateValue();
  }

  // Private methods
  private updateInputValues(): void {
    if (!this.value) {
      this.dateValue = '';
      this.timeValue = '';
      return;
    }

    const date = this.value instanceof Date ? this.value : new Date(this.value);
    
    if (!isNaN(date.getTime())) {
      // Format date as YYYY-MM-DD
      this.dateValue = date.toISOString().split('T')[0];
      
      // Format time based on showSeconds and timeFormat
      this.timeValue = this.formatTime(date);
    }
  }

  private updateValue(): void {
    if (!this.dateValue || !this.timeValue) {
      this.value = null;
      this.onChange(null);
      this.datetimeChange.emit(null!);
      this.valueChange.emit(null!);
      return;
    }

    const dateTimeString = `${this.dateValue}T${this.timeValue}`;
    const date = new Date(dateTimeString);

    if (!isNaN(date.getTime())) {
      this.value = date;
      this.onChange(date);
      this.datetimeChange.emit(date);
      this.valueChange.emit(date);
    }
  }

  private formatTime(date: Date): string {
    const hours = date.getHours();
    const minutes = date.getMinutes();
    const seconds = date.getSeconds();

    let timeString = '';

    if (this.timeFormat() === '12h') {
      const ampm = hours >= 12 ? 'PM' : 'AM';  // NOSONAR
      const displayHours = hours % 12 || 12;
      timeString = `${displayHours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}`;
    } else {
      timeString = `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}`;
    }

    if (this.showSeconds()) {
      timeString += `:${seconds.toString().padStart(2, '0')}`;
    }

    return timeString;
  }

  getExampleFormat(): string {
    const now = new Date();
    const dateExample = now.toLocaleDateString('en-CA'); // YYYY-MM-DD format
    const timeExample = this.formatTime(now);
    return `${dateExample} ${timeExample}`;
  }

  // Validation helpers
  isValidDate(dateString: string): boolean {
    const date = new Date(dateString);
    return !isNaN(date.getTime());
  }

  isValidTime(timeString: string): boolean {
    const timeRegex = this.showSeconds() 
      ? /^([0-1]?[0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]$/ // NOSONAR
      : /^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/;   // NOSONAR
    return timeRegex.test(timeString);
  }

  // Accessibility helpers
  getAriaLabel(): string {
    const formatInfo = this.timeFormat() === '12h' ? '12-hour' : '24-hour';
    const secondsInfo = this.showSeconds() ? 'with seconds' : '';
    return `${this.label()} date and time picker, ${formatInfo} format ${secondsInfo}`.trim();
  }

  getPlaceholder(): string {
    const dateFormat = 'YYYY-MM-DD';
    const timeFormat = this.timeFormat() === '12h' 
      ? (this.showSeconds() ? 'HH:MM:SS AM/PM' : 'HH:MM AM/PM') // NOSONAR
      : (this.showSeconds() ? 'HH:MM:SS' : 'HH:MM'); // NOSONAR
    return `${dateFormat} ${timeFormat}`;
  }
}
