import { Component, Input, forwardRef, OnInit, HostListener, ViewChild, ElementRef, input, viewChild, ChangeDetectionStrategy, ChangeDetectorRef, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { AbstractControl, ControlValueAccessor, FormsModule, NG_VALIDATORS, NG_VALUE_ACCESSOR, ReactiveFormsModule, ValidationErrors } from '@angular/forms';
import { DateRange, MatDatepickerModule, MatCalendar } from '@angular/material/datepicker';
import { MAT_DATE_LOCALE } from '@angular/material/core';
import { MatMomentDateModule } from '@angular/material-moment-adapter';
import moment from 'moment';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-date-filter',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, FormsModule, MatCalendar, MatMomentDateModule, MatDatepickerModule],
  templateUrl: './vms-date-filter.component.html',
  styleUrls: ['./vms-date-filter.component.css'],
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => VmsDateFilterComponent),
      multi: true
    },
    {
      provide: NG_VALIDATORS,
      multi: true,
      useExisting: VmsDateFilterComponent
    },
    { provide: MAT_DATE_LOCALE, useValue: 'en-GB' },
  ]
})
export class VmsDateFilterComponent implements ControlValueAccessor, OnInit {
  readonly dropdownMenu = viewChild<ElementRef>('dropdownMenu'); // NOSONAR
  // TODO: Skipped for migration because:
  //  Query type is too complex to automatically migrate.
  // TODO: Skipped for migration because:
  //  Query type is too complex to automatically migrate.
  @ViewChild('dropdown') dropdown: ElementRef | undefined | null; // NOSONAR
  readonly calendar = viewChild(MatCalendar); // NOSONAR
  readonly isSideViewYearVisible = input(false); // NOSONAR
  readonly displayType = input<'flat' | 'dropdown'>('flat'); // NOSONAR

  readonly customClass = input<string | undefined>(''); // NOSONAR
  readonly label = input<string | undefined>(''); // NOSONAR
  // For merchant and outlet module we are handling some code different way to avoid error
  // search for byPassError variable in the code to understand the changes
  readonly byPassError = input(false); // NOSONAR
  readonly minDate = input<Date | null>(null); // NOSONAR
  readonly maxDate = input<Date | null>(new Date()); // Default to today's date to prevent future date selection // NOSONAR
  readonly showCount = input(false); // NOSONAR
  readonly type = input<'date' | 'date-time' | 'month'>('date'); // NOSONAR
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (range/selectedDate/selectedDateRange/sideViewSelectedOption form the
  //  component's own working state, extensively rewritten by its side-view
  //  presets and date-selection handlers throughout this file.)
  @Input() range: boolean = false; // NOSONAR
  readonly errorMsg = input(""); // NOSONAR
  readonly showAuditButton = input(false); // NOSONAR
  readonly styleType = input<'default' | 'material'>('default'); // NOSONAR
  readonly displayDateFormat = input('' // NOSONAR
); // NOSONAR
  readonly autoOpen = input<boolean>(false); // New property to control auto-opening // NOSONAR
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() selectedDate?: Date | null = new Date(); // NOSONAR
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() selectedDateRange?: DateRange<any> | null; // NOSONAR
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() sideViewSelectedOption: 'today' | 'yesterday' | 'last_7_days' | 'last_30_days' | 'custom' | null = null; // NOSONAR
  readonly isSideViewVisible = input(true // NOSONAR
); // NOSONAR
  readonly allowSameDateRange = input(false); // Allow selecting same date for from and to // NOSONAR
  displayLabel = ''; // NOSONAR
  isVisible = false; // NOSONAR
  selectedStartTime: Date = new Date(); // NOSONAR
  selectedEndTime: Date = new Date(); // NOSONAR
  finalSelectedDate: any = null; // NOSONAR
  defaultSideView: any = 'today'; // NOSONAR
  isOpen = false; // NOSONAR
  control?: AbstractControl; // NOSONAR
  error: boolean = false; // NOSONAR
  sideViewLabels = { // NOSONAR
    'today': 'Today',
    'yesterday': 'Yesterday',
    'last_7_days': 'Last 7 days',
    'last_30_days': 'Last 30 days',
    'custom': 'Custom dates',
  };
  isDropdownOpen = false; // NOSONAR
  smallNum = null; // NOSONAR
  private readonly cdr = inject(ChangeDetectorRef);

  @HostListener('document:click', ['$event'])
  onClick(event: MouseEvent) { // NOSONAR
    // Don't close dropdown if autoOpen is true
    if (this.autoOpen()) {
      return;
    }
    const clickedInside = this.dropdown?.nativeElement.contains(event.target);

    const clickedElement = event.target as HTMLElement;
    const classNames = clickedElement.classList;
    const classArray = Array.from(classNames);
    const hasMatFocusIndicator = classArray.includes('mat-focus-indicator'); // NOSONAR

    if (!clickedInside && !hasMatFocusIndicator) {
      this.isDropdownOpen = false;
    }

  }

  constructor() {
    this.resetTime(this.selectedStartTime)
    this.resetTime(this.selectedEndTime)
  }

  onChange = (value: any) => { }; // NOSONAR
  onTouched = () => { }; // NOSONAR

  ngOnInit() { // NOSONAR
    // If finalSelectedDate exists, restore the state
    if (this.finalSelectedDate?.start && this.finalSelectedDate?.end) {
      // Check if it's a predefined date range
      const isToday = moment(this.finalSelectedDate.start).isSame(moment(), 'day') && // NOSONAR
        moment(this.finalSelectedDate.end).isSame(moment(), 'day');
      const isYesterday = moment(this.finalSelectedDate.start).isSame(moment().subtract(1, 'day'), 'day') && // NOSONAR
        moment(this.finalSelectedDate.end).isSame(moment().subtract(1, 'day'), 'day');
      const isLast7Days = moment(this.finalSelectedDate.start).isSame(moment().subtract(6, 'day'), 'day') && // NOSONAR
        moment(this.finalSelectedDate.end).isSame(moment(), 'day');
      const isLast30Days = moment(this.finalSelectedDate.start).isSame(moment().subtract(29, 'day'), 'day') && // NOSONAR
        moment(this.finalSelectedDate.end).isSame(moment(), 'day');

      // Set the appropriate option based on the date range
      if (isToday) {
        this.sideViewSelectedOption = 'today';
        this.defaultSideView = 'today';
        this.range = false;
      } else if (isYesterday) {
        this.sideViewSelectedOption = 'yesterday';
        this.defaultSideView = 'yesterday';
        this.range = false;
      } else if (isLast7Days) {
        this.sideViewSelectedOption = 'last_7_days';
        this.defaultSideView = 'last_7_days';
        this.range = true;
      } else if (isLast30Days) {
        this.sideViewSelectedOption = 'last_30_days';
        this.defaultSideView = 'last_30_days';
        this.range = true;
      } else {
        // It's a custom date - restore custom state
        this.sideViewSelectedOption = 'custom';
        this.defaultSideView = 'custom';
        this.range = true;
        this.selectedDateRange = new DateRange(
          moment(this.finalSelectedDate.start),
          moment(this.finalSelectedDate.end)
        );
        this.displayLabel = `${moment(this.finalSelectedDate.start).format('DD/MM/YYYY')} to ${moment(this.finalSelectedDate.end).format('DD/MM/YYYY')}`;
      }
    } else {
      // No previous selection - use default or provided sideViewSelectedOption
      this.defaultSideView = this.sideViewSelectedOption ?? 'today';
    }

    if (this.sideViewSelectedOption) {
      this.displayLabel = this.sideViewLabels[this.sideViewSelectedOption] || this.sideViewSelectedOption;
    }

    // Auto-open the datepicker if autoOpen is true
    if (this.autoOpen()) {
      this.isOpen = true;
      this.isDropdownOpen = true;
      setTimeout(() => {
        this.checkAndAdjustElementPosition();
        this.cdr.markForCheck();
      }, 0);
    }
  }

  sideViewOptionSelected(option: any) { // NOSONAR
    this.sideViewSelectedOption = option

    if (option === 'today') { // NOSONAR
      this.range = false
      this.selectedDate = new Date()
      this.selectedDateRange = undefined
      this.done()
    } else if (option === 'yesterday') { // NOSONAR
      this.range = false
      this.selectedDate = moment().subtract(1, 'day').toDate(); // NOSONAR
      this.selectedDateRange = undefined
      this.done()
    } else if (option === 'last_7_days') { // NOSONAR
      this.range = true
      this.selectedDate = undefined
      this.setDateRange('last_7_days')
      this.done()
    } else if (option === 'last_30_days') { // NOSONAR
      this.range = true
      this.selectedDate = undefined
      this.setDateRange('last_30_days')
      this.done()
    } else if (option === 'custom') { // NOSONAR
      this.range = true
      this.selectedDate = undefined

      // If there's a previously applied custom date range, restore it to show in calendar
      if (this.finalSelectedDate?.start && this.finalSelectedDate?.end) {
        // Convert Date objects to moment objects properly
        const startDate = moment(this.finalSelectedDate.start);
        const endDate = moment(this.finalSelectedDate.end);

        // Ensure the dates are valid before creating DateRange
        if (startDate.isValid() && endDate.isValid()) {
          this.selectedDateRange = new DateRange(startDate, endDate);
        } else {
          this.selectedDateRange = undefined;
        }
      } else {
        this.selectedDateRange = undefined;
      }
      // Don't call done() - let user see the calendar with previous selection or make new selection
    }
  }

  setDateRange(options: string) {
    if (options == 'last_7_days') { // NOSONAR
      this.selectedDateRange = new DateRange(
        moment().subtract(6, 'day'), // NOSONAR
        moment()
      )
    }
    if (options == 'last_30_days') { // NOSONAR
      this.selectedDateRange = new DateRange(
        moment().subtract(29, 'day'), // NOSONAR
        moment()
      )
    }
  }

  validate(control: AbstractControl): ValidationErrors | null {
    this.control = control
    return null
  }

  hasError(): boolean {
    if (!this.control) {
      return this.error;
    }

    if (!this.control.touched) {
      return false
    }

    return !this.control.valid
  }

  setValue(value: any) { // NOSONAR
    if (value && (value.start != value.end)) { // NOSONAR
      this.range = true;
      this.selectedDateRange = new DateRange(
        moment(value.start, 'DD/MM/YYYY'), // NOSONAR
        moment(value.end, 'DD/MM/YYYY') // NOSONAR
      );
    } else if (value && (value.start == value.end)) { // NOSONAR
      this.range = false;
      this.selectedDate = moment(value.start, "DD/MM/YYYY").toDate(); // NOSONAR
    } else {
      this.selectedDate = null;
      this.selectedDateRange = null;
    }
    if (this.finalSelectedDate) {
      if (this.range) {
        this.updateTime(this.finalSelectedDate.start, this.selectedStartTime);
        this.updateTime(this.finalSelectedDate.end, this.selectedEndTime);
      } else {
        this.updateTime(this.finalSelectedDate, this.selectedStartTime);
      }
    } else {
      this.resetTime(this.selectedStartTime);
      this.resetTime(this.selectedEndTime);
    }
  }

  dateUpdated(date: Date) {
    if (this.isSideViewVisible() && this.sideViewSelectedOption !== 'custom') return;
    this.selectedDate = moment(date).toDate();
  }

  dateRangeUpdated(date: any) {
    if (this.isSideViewVisible() && this.sideViewSelectedOption !== 'custom') return;
    
    // Check if end date selection is valid based on allowSameDateRange flag
    const isValidEndDate = this.allowSameDateRange() 
      ? date >= this.selectedDateRange?.start  // Allow same date if flag is true
      : date > this.selectedDateRange?.start;   // Require different date if flag is false
    
    if (this.selectedDateRange?.start && isValidEndDate && !this.selectedDateRange?.end) {
      this.selectedDateRange = new DateRange(
        this.selectedDateRange.start,
        date
      );
      // Both dates selected, auto-apply
      this.done();
    } else {
      this.selectedDateRange = new DateRange(date, null);
      // First date selected, don't apply yet - wait for end date
    }
  }

  getStartDate() {
    if (!this.range) {
      if (!this.selectedDate) return '';
      else return moment(this.selectedDate).format('DD/MM/YYYY');
    }
    if (this.selectedDateRange?.start) {
      let date = moment(this.selectedDateRange.start).toDate();
      if (this.type() == 'date') {
        this.resetTime(date);
        return moment(date).format('DD/MM/YYYY');
      } else if (this.type() == 'date-time') {
        this.updateTime(this.selectedStartTime, date);
        return moment(date).format('DD/MM/YYYY HH:mm');
      } else if (this.type() == 'month') {
        return moment(date).format('MM/YYYY');
      }
    }
    return "";
  }

  getEndDate() {
    if (!this.range) {
      if (!this.selectedDate) return '';
      else return moment(this.selectedDate).format('DD/MM/YYYY');
    }
    if (this.selectedDateRange?.end) {
      let date = moment(this.selectedDateRange.end).toDate();
      if (this.type() == 'date') {
        this.resetTime(date);
        return moment(date).format('DD/MM/YYYY');
      } else if (this.type() == 'date-time') {
        this.updateTime(this.selectedEndTime, date);
        return moment(date).format('DD/MM/YYYY HH:mm');
      } else if (this.type() == 'month') {
        return moment(date).format('MM/YYYY');
      }
    }
    return "";
  }

  getSelectedDate() { // NOSONAR
    if (!this.finalSelectedDate) return "";
    if (this.sideViewSelectedOption === 'today') {
      return 'Today';
    } else if (this.sideViewSelectedOption === 'yesterday') {
      return 'Yesterday';
    } else if (this.sideViewSelectedOption === 'last_7_days') {
      return 'Last 7 days';
    } else if (this.sideViewSelectedOption === 'last_30_days') {
      return 'Last 30 days';
    }

    let format = "";
    const displayDateFormat = this.displayDateFormat();
    const displayDateFormatValue = this.displayDateFormat();
    const displayDateFormatVal = this.displayDateFormat();
    if (this.type() == 'date')
      format = displayDateFormat ? displayDateFormat : 'DD/MM/YYYY';
    else if (this.type() == 'date-time')
      format = displayDateFormatValue ? displayDateFormatValue : 'DD/MM/YYYY HH:mm';
    else if (this.type() == 'month')
      format = displayDateFormatVal ? displayDateFormatVal : 'MM/YYYY';

    if (this.range) {
      let start = moment(this.finalSelectedDate.start).format(format);
      let end = moment(this.finalSelectedDate.end).format(format);
      return `${start} to ${end}`;
    } else {
      return moment(this.finalSelectedDate).format(format);
    }
  }

  updateTime(sourceDate: Date, destinationDate: Date) {
    destinationDate.setHours(moment(sourceDate).hours());
    destinationDate.setMinutes(moment(sourceDate).minutes());
    destinationDate.setSeconds(0);
  }

  resetTime(date: Date) {
    date.setHours(0);
    date.setMinutes(0);
    date.setSeconds(0);
    date.setMilliseconds(0);
    return date;
  } 

  setEndOfDay(date: Date) {
    date.setHours(23);
    date.setMinutes(59);
    date.setSeconds(59);
    date.setMilliseconds(999);
    return date;
  }

  done() { // NOSONAR
    if (!this.getStartDate() || !this.getEndDate()) {
      return;
    }
    this.markAsTouched();
    if (this.range) {
      if (!this.selectedDateRange?.end)
        this.selectedDateRange = new DateRange(
          this.selectedDateRange?.start || null,
          this.selectedDateRange?.start || null
        )

      if (this.selectedDateRange?.start && this.selectedDateRange?.end) {
        let { start, end } = this.selectedDateRange;
        this.finalSelectedDate = { start: start.toDate(), end: end.toDate() };
      }
      if (this.type() == 'date') {
        if (this.byPassError()) {
          this.finalSelectedDate.start = this.resetTime(moment(this.finalSelectedDate.start).toDate());
          this.finalSelectedDate.end = this.setEndOfDay(moment(this.finalSelectedDate.end).toDate());
        } else {
          this.finalSelectedDate.start = this.resetTime(this.finalSelectedDate.start)
          this.finalSelectedDate.end = this.setEndOfDay(this.finalSelectedDate.end)
        }

      } else {
        this.updateTime(this.selectedStartTime, this.finalSelectedDate.start)
        this.updateTime(this.selectedEndTime, this.finalSelectedDate.end)
      }
    } else {
      this.finalSelectedDate = this.selectedDate
      if (this.type() == 'date') {
        this.finalSelectedDate = this.resetTime(this.finalSelectedDate)
      } else {
        this.updateTime(this.selectedStartTime, this.finalSelectedDate)
      }
    }
    if (this.control) {
      this.onChange({ start: this.getStartDate(), end: this.getEndDate() });
    }
    this.displayLabel = this.getSelectedDate()
    this.isOpen = !this.isOpen
    this.isDropdownOpen = !this.isDropdownOpen
    this.isVisible = false
  }

  cancel() {
    this.selectedDate = null
    this.selectedDateRange = null
    this.finalSelectedDate = null
    this.displayLabel = ''
    this.sideViewSelectedOption = this.defaultSideView
    this.onChange(null)
    this.isOpen = !this.isOpen
    this.isDropdownOpen = !this.isDropdownOpen
    const calendar = this.calendar();
    if (calendar) {
      calendar.activeDate = new Date();
    }
  }

  isDisable() {
    if (this.range && this.selectedDateRange?.start) {
      return false;
    }

    if (!this.range && this.selectedDate) {
      return false;
    }

    return true;
  }

  monthSelected(event: any) {
    if (this.range) {
      this.selectedDateRange = new DateRange(event.from, event.to)
    } else {
      this.selectedDate = event
    }
  }

  clearDates() {
    this.selectedDate = null
    this.selectedDateRange = null
    this.finalSelectedDate = null
    this.displayLabel = ''
    this.sideViewSelectedOption = this.defaultSideView



    this.isOpen = !this.isOpen
    this.isDropdownOpen = !this.isDropdownOpen
  }

  private checkAndAdjustElementPosition() {

    this.isVisible = true

    const mainElement = this.dropdown?.nativeElement as HTMLElement
    const mainRect = mainElement.getBoundingClientRect()

    const element = this.dropdownMenu()?.nativeElement as HTMLElement;
    const rect = element.getBoundingClientRect();

    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;

    if (rect.x + rect.width + 120 > viewportWidth) {
      element.style.left = `${viewportWidth - (rect.x + rect.width + 120 + 20)}px`
    }
    if (mainRect.y + mainRect.height + rect.height > viewportHeight) {
      element.style.top = `${viewportHeight - (mainRect.y + mainRect.height + rect.height + 20)}px`
    } else {
      element.style.top = '100%'
    }
  }

  registerOnChange(fn: (value: any) => void): void {
    this.onChange = fn;
  };

  writeValue(value: any) {
    this.finalSelectedDate = value
    this.setValue(value)

    // If value exists and has start/end dates, check if it matches predefined ranges
    if (value?.start && value?.end) {
      // Check if it's a predefined date range
      const startMoment = moment(value.start, 'DD/MM/YYYY');
      const endMoment = moment(value.end, 'DD/MM/YYYY');

      const isToday = startMoment.isSame(moment(), 'day') && endMoment.isSame(moment(), 'day');
      const isYesterday = startMoment.isSame(moment().subtract(1, 'day'), 'day') &&
        endMoment.isSame(moment().subtract(1, 'day'), 'day');
      const isLast7Days = startMoment.isSame(moment().subtract(6, 'day'), 'day') &&
        endMoment.isSame(moment(), 'day');
      const isLast30Days = startMoment.isSame(moment().subtract(29, 'day'), 'day') &&
        endMoment.isSame(moment(), 'day');

      // Set the appropriate sideViewSelectedOption based on the date range
      if (isToday) {
        this.sideViewSelectedOption = 'today';
        this.defaultSideView = 'today';
        this.range = false;
      } else if (isYesterday) {
        this.sideViewSelectedOption = 'yesterday';
        this.defaultSideView = 'yesterday';
        this.range = false;
      } else if (isLast7Days) {
        this.sideViewSelectedOption = 'last_7_days';
        this.defaultSideView = 'last_7_days';
        this.range = true;
      } else if (isLast30Days) {
        this.sideViewSelectedOption = 'last_30_days';
        this.defaultSideView = 'last_30_days';
        this.range = true;
      } else {
        // It's a custom date range
        this.sideViewSelectedOption = 'custom';
        this.defaultSideView = 'custom';
        this.range = true;
      }
    } else {
      // No value - default to today
      this.sideViewSelectedOption = this.sideViewSelectedOption ?? 'today';
      this.defaultSideView = this.sideViewSelectedOption;
    }

    this.displayLabel = this.getSelectedDate();
    this.cdr.markForCheck();
  }

  registerOnTouched(onTouched: any): void {
    this.onTouched = onTouched
  }

  markAsTouched() {
    if (this.control)
      this.onTouched();
  }
}