import { MatMomentDateModule } from '@angular/material-moment-adapter';
import { CommonModule } from '@angular/common';
import { ControlValueAccessor, FormsModule, NG_VALUE_ACCESSOR, ReactiveFormsModule } from '@angular/forms';
import { MAT_DATE_LOCALE } from '@angular/material/core';
import { MatCalendar } from '@angular/material/datepicker';
import { Component, forwardRef, OnInit, HostListener, OnDestroy, input, ChangeDetectionStrategy, ChangeDetectorRef, inject } from '@angular/core';
import moment from 'moment';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-date-picker',
  imports: [CommonModule, ReactiveFormsModule, FormsModule, MatCalendar, MatMomentDateModule],
  templateUrl: './vms-date-picker.component.html',
  styleUrl: './vms-date-picker.component.css',
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => VmsDatePickerComponent),
      multi: true
    },
    { provide: MAT_DATE_LOCALE, useValue: 'en-GB' },
  ]
})
export class VmsDatePickerComponent implements ControlValueAccessor, OnInit, OnDestroy {
  private static idCounter = 0; //NOSONAR
  private static instances: VmsDatePickerComponent[] = []; //NOSONAR

  value: any = '';
  fc_disabled: boolean = false;
  readonly minDate = input<Date | null>(null);
  readonly maxDate = input<Date | null>(new Date()); // Default to today to block future dates
  readonly placeholder = input<string>('Select date');
  readonly required = input<boolean>(false);
  readonly disabled = input<boolean>(false);
  readonly label = input<string>('');
  readonly errorMessage = input<string>("Please select a valid date");
  readonly format = input<string>('DD/MM/YYYY');
  readonly inputStyles = input<{
    [key: string]: string;
}>({});
  readonly labelStyles = input<{
    [key: string]: string;
}>({});
  readonly inputClass = input<string>('');
  readonly labelClass = input<string>('');
  readonly range = input<boolean>(false);
  readonly type = input<'date' | 'datetime' | 'month'>('date');
  selectedDate?: Date | null = null;
  dropdownVisible: boolean = false;
  inputId = `vms-date-picker-${++VmsDatePickerComponent.idCounter}-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`; // NOSONAR

  // Add validation state tracking
  private touched = false;
  private hasError = false;
  private readonly cdr = inject(ChangeDetectorRef);

  @HostListener('focusout', ['$event'])
  onComponentBlur(event: FocusEvent) {
    this.touched = true;
    this.validateInput();
    this.onTouched();
    // Only close dropdown if focus moves outside the component
    const currentTarget = event.currentTarget as HTMLElement;
    const relatedTarget = event.relatedTarget as HTMLElement | null;
    if (!relatedTarget || !currentTarget.contains(relatedTarget)) {  //NOSONAR
    }
  }

  // Close dropdown when clicking outside
  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent) {
    const target = event.target as HTMLElement;
    const container = target.closest('.vms-input-container');

    // If click is outside this date picker container, close dropdown
    if (!container?.querySelector(`#${this.inputId}`) === null) { // NOSONAR
      this.dropdownVisible = false;
    }
  }

  constructor() { }; // NOSONAR

  ngOnInit() {
    // Add this instance to the static array
    VmsDatePickerComponent.instances.push(this);
  }

  ngOnDestroy() {
    // Remove this instance from the static array
    const index = VmsDatePickerComponent.instances.indexOf(this);
    if (index > -1) {
      VmsDatePickerComponent.instances.splice(index, 1);
    }
  }

  // Add validation method
  private validateInput(): void {
    if (this.required() && !this.selectedDate) {
      this.hasError = true;
    } else {
      this.hasError = false;
    }
  }

  // Add method to check if error should be shown
  shouldShowError(): boolean {
    return this.touched && this.hasError;
  }

  dateUpdated(date: any) {

    this.selectedDate = moment(date).toDate();

    // Reset error state when a valid date is selected
    this.hasError = false;

    // Instead of formatting to string, emit the Date object directly
    // This is more consistent with Angular form controls
    this.onChange(this.selectedDate);
    this.onTouched();
    this.dropdownVisible = false;

    // Also update the display value
    this.value = moment(date).format(this.format());
    
    // Trigger change detection to ensure UI updates
    this.cdr.markForCheck();

  }

  onFocus(event: any) {
    if (this.disabled() || this.fc_disabled) return;

    // Close all other date pickers before opening this one
    if (!this.dropdownVisible) {
      VmsDatePickerComponent.instances.forEach(instance => {
        if (instance !== this) {
          instance.dropdownVisible = false;
        }
      });
    }

    this.dropdownVisible = !this.dropdownVisible;
    
    // If opening, adjust calendar position after rendering
    if (this.dropdownVisible) {
      setTimeout(() => this.adjustCalendarPosition(), 100);
    }
  }

  private adjustCalendarPosition(): void {
    const calendarElement = document.querySelector(`.dropdown-menu-calendar[style*="display"]`) as HTMLElement;
    if (!calendarElement) return;

    const rect = calendarElement.getBoundingClientRect();
    
    // If calendar extends beyond right edge of viewport (20px margin)
    if (rect.right > window.innerWidth - 20) {
      calendarElement.style.left = 'auto';
      calendarElement.style.right = '0';
    } else {
      calendarElement.style.left = '0';
      calendarElement.style.right = 'auto';
    }
  }

  onChange = (value: any) => { };

  onTouched = () => { };

  writeValue(value: any): void {
 
    if (value) {
      // Handle both Date objects and string values
      if (value instanceof Date) {
        this.selectedDate = value;
        this.value = moment(value).format(this.format());
      } else if (typeof value === 'string' && value.trim()) {
        // Try parsing with the specified format first (strict mode)
        const parsedDate = moment(value, this.format(), true);
        if (parsedDate.isValid()) {
          this.selectedDate = parsedDate.toDate();
          this.value = value;
        } else {
          // Try parsing as ISO string (YYYY-MM-DD)
          const isoDate = moment(value, 'YYYY-MM-DD', true);
          if (isoDate.isValid()) {
            this.selectedDate = isoDate.toDate();
            this.value = isoDate.format(this.format());
          } else {
            // Last resort: try moment's lenient parsing
            const lenientDate = moment(value);
            if (lenientDate.isValid()) {
              this.selectedDate = lenientDate.toDate();
              this.value = lenientDate.format(this.format());
            } else {
              this.selectedDate = null;
              this.value = '';
            }
          }
        }
      } else {
        this.selectedDate = null;
        this.value = '';
      }
    } else {
      this.selectedDate = null;
      this.value = '';
    }

    // Reset touched and error state when value is set programmatically
    this.touched = false;
    this.hasError = false;

    this.cdr.markForCheck();
  }

  registerOnChange(fn: any): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: any): void {
    this.onTouched = fn;
  }

  setDisabledState?(isDisabled: boolean): void {
    this.fc_disabled = isDisabled;
    this.cdr.markForCheck();
  }

  getInputClasses(): string {
    let classes = ['vms-input'];
    const inputClass = this.inputClass();
    if (inputClass) {
      classes.push(inputClass);
    }
    if (this.shouldShowError()) {
      classes.push('vms-input-error');
    }
    return classes.join(' ');
  }

  getLabelClasses(): string {
    let classes = ['vms-input-label'];
    const labelClass = this.labelClass();
    if (labelClass) {
      classes.push(labelClass);
    }
    if (this.disabled() || this.fc_disabled) {
      classes.push('disabled');
    }
    return classes.join(' ');
  }
}

