import { NG_VALUE_ACCESSOR, ControlValueAccessor } from '@angular/forms';
import { DateRange } from '@angular/material/datepicker';
import { Component, OnInit, forwardRef, input, ChangeDetectionStrategy, ChangeDetectorRef, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import moment from 'moment';
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-month-picker',
  imports: [CommonModule],
  templateUrl: './vms-month-picker.component.html',
  styleUrl: './vms-month-picker.component.css',
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => VmsMonthPickerComponent),
      multi: true
    },
  ]
})
export class VmsMonthPickerComponent implements ControlValueAccessor, OnInit {
  private static idCounter = 0;
  readonly range = input<boolean>(true);
  readonly selectedMonth = input<Date>();
  readonly selectedMonthRange = input<DateRange<Date>>();

  readonly placeholder = input<string>('Select Month');
  readonly required = input<boolean>(false);
  readonly disabled = input<boolean>(false);
  readonly label = input<string>('Month');
  readonly errorMessage = input<string>("");
  readonly inputStyles = input<{ [key: string]: string }>({});
  readonly labelStyles = input<{ [key: string]: string }>({});
  readonly inputClass = input<string>('');
  readonly labelClass = input<string>('');
  readonly displayFormat = input<string>('MMM YYYY');
  currentYearIndex!: number;
  dropdownVisible: boolean = false;
  years!: Array<number>;
  months!: Array<string>;
  monthsData!: Array<{
    monthName: string;
    monthYear: number;
    isInRange: boolean;
    isLowerEdge: boolean;
    isUpperEdge: boolean;
  }>;
  rangeIndexes!: Array<any>; // array of number
  monthViewSlicesIndexes!: Array<number>;
  monthDataSlice!: Array<{
    monthName: string;
    monthYear: number;
    isInRange: boolean;
    isLowerEdge: boolean;
    isUpperEdge: boolean;
  }>;
  globalIndexOffset!: number;
  fc_disabled: boolean = false;
  value: any = '';
  inputId = `vms-date-picker-${++VmsMonthPickerComponent.idCounter}-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`; // NOSONAR
  private readonly cdr = inject(ChangeDetectorRef);

  constructor() { }

  ngOnInit() {
    this.initYearLabels();
    this.initMonthLabels();
    this.initViewSlices();
    this.initMonthsData();
    this.initRangeIndexes();
    this.currentYearIndex = this.years.findIndex(
      year => year === new Date().getFullYear()
    );
    this.sliceDataIntoView();
  }

  onClick(indexClicked: number) {
    this.value = '';
    if (!this.range()) {
      this.rangeIndexes[0] = this.globalIndexOffset + indexClicked;
      let fromMonthYear = this.monthsData[this.rangeIndexes[0]];
      let fromMonth = parseInt(moment().month(fromMonthYear.monthName).format("M")) - 1
      let from = moment([fromMonthYear.monthYear, fromMonth, 1]).toDate()
      this.onChange(from);
      this.onTouched();
      this.value = moment(from).format(this.displayFormat());
      return;
    }
    if (this.rangeIndexes[0] === null) {
      this.rangeIndexes[0] = this.globalIndexOffset + indexClicked;
      this.rangeIndexes[1] = null;
    } else if (this.rangeIndexes[1] === null) {
      this.rangeIndexes[1] = this.globalIndexOffset + indexClicked;
      this.rangeIndexes.sort((a, b) => a - b);
      this.monthsData.forEach((month, index) => {
        if (this.rangeIndexes[0] <= index && index <= this.rangeIndexes[1]) {
          month.isInRange = true;
        }
        if (this.rangeIndexes[0] === index) {
          month.isLowerEdge = true;
        }
        if (this.rangeIndexes[1] === index) {
          month.isUpperEdge = true;
        }
      });
      let fromMonthYear = this.monthsData[this.rangeIndexes[0]];
      let toMonthYear = this.monthsData[this.rangeIndexes[1]];
      let fromMonth = parseInt(moment().month(fromMonthYear.monthName).format("M")) - 1
      let toMonth = parseInt(moment().month(toMonthYear.monthName).format("M")) - 1
      let from = moment([fromMonthYear.monthYear, fromMonth, 1]).toDate()
      let to = moment([toMonthYear.monthYear, toMonth, 1]).toDate()
      let dateRange = { from, to };
      this.value = `${moment(from).format(this.displayFormat())} - ${moment(to).format(this.displayFormat())}`;
      this.onChange(dateRange);
      this.onTouched();
    } else {
      this.initRangeIndexes();
      this.initMonthsData();
      this.onClick(indexClicked);
      this.sliceDataIntoView();
    }
    this.dropdownVisible = false;
  }

  onChange = (value: any) => { };

  onTouched = () => { };

  writeValue(value: any): void {
    this.value = value;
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

  initYearLabels() {
    const currentYear = new Date().getFullYear();
    const range = (start: any, stop: any, step: any) =>
      Array.from(
        { length: (stop - start) / step + 1 },
        (_, i) => start + i * step
      );
    this.years = range(currentYear - 100, currentYear + 100, 1);
  }

  initMonthLabels() {
    this.months = new Array(12).fill(0).map((_, i) => {
      return new Date(`${i + 1}/1`).toLocaleDateString(undefined, {
        month: "short"
      });
    });
  }

  initViewSlices() {
    this.monthViewSlicesIndexes = [];
    this.years.forEach((year, index) => {
      if (index === 0) {
        this.monthViewSlicesIndexes.push(0);
      } else if (index === 1) {
        this.monthViewSlicesIndexes.push(6);
      } else
        this.monthViewSlicesIndexes.push(
          this.monthViewSlicesIndexes[index - 1] + 12
        );
    });
  }

  initRangeIndexes() {
    this.rangeIndexes = [null, null];
  }

  initMonthsData() {
    this.monthsData = new Array();
    this.years.forEach(year => {
      this.months.forEach(month => {
        this.monthsData.push({
          monthName: month,
          monthYear: year,
          isInRange: false,
          isLowerEdge: false,
          isUpperEdge: false
        });
      });
    });
  }

  sliceDataIntoView() {
    this.globalIndexOffset = this.monthViewSlicesIndexes[this.currentYearIndex];
    this.monthDataSlice = this.monthsData.slice(
      this.globalIndexOffset,
      this.globalIndexOffset + 24
    );
  }

  incrementYear() {
    if (this.currentYearIndex !== this.years.length - 1) {
      this.currentYearIndex++;
      this.sliceDataIntoView();
    }
  }

  decrementYear() {
    if (this.currentYearIndex !== 0) {
      this.currentYearIndex--;
      this.sliceDataIntoView();
    }
  }

  onFocus(event: any) {
    if (this.disabled() || this.fc_disabled) return;
    this.dropdownVisible = !this.dropdownVisible;
  }


  getInputClasses(): string {
    let classes = ['vms-input'];
    if (this.inputClass()) {
      classes.push(this.inputClass());
    }
    if (this.errorMessage()) {
      classes.push('vms-input-error');
    }
    return classes.join(' ');
  }

  getLabelClasses(): string {
    let classes = ['vms-input-label'];
    if (this.labelClass()) {
      classes.push(this.labelClass());
    }
    return classes.join(' ');
  }
}