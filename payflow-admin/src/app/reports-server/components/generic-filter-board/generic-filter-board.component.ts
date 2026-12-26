import { Component, OnInit, input, output, viewChild } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';

// VMS Components
import { VmsDatePickerComponent } from '../../../shared/components/forms-components/vms-date-picker/vms-date-picker.component';
import { VmsSelectComponent, VmsSelectOption } from '../../../shared/components/forms-components/vms-select/vms-select.component';

export interface FilterConfig {
  label: string;
  key: string;
  type: 'date' | 'select' | 'text';
  options?: VmsSelectOption[];
  placeholder?: string;
  showSearch?: boolean;
}

@Component({
  selector: 'app-generic-filter-board',
  standalone: true,
  imports: [
    FormsModule,
    VmsDatePickerComponent,
    VmsSelectComponent
],
  templateUrl: './generic-filter-board.component.html',
  styleUrls: ['./generic-filter-board.component.scss'],
  providers: [DatePipe]
})
export class GenericFilterBoardComponent implements OnInit {
  readonly filters = input<FilterConfig[]>([]);
  readonly reportTitle = input<string>('Report');
  readonly isLoading = input<boolean>(false);
  
  readonly onFilter = output<any>();
  readonly onReset = output<void>();
  readonly onExport = output<'pdf' | 'csv' | 'excel'>();

  readonly fromDatePicker = viewChild<VmsDatePickerComponent>('fromDatePicker');
  readonly toDatePicker = viewChild<VmsDatePickerComponent>('toDatePicker');

  filterValues: any = {};
  selectedOptions: { [key: string]: VmsSelectOption } = {};
  maxDate: Date = new Date();

  constructor(private datePipe: DatePipe) {}

  ngOnInit(): void {
    // Initialize filter values
    this.filters().forEach(filter => {
      if (filter.type === 'date') {
        this.filterValues[filter.key] = this.datePipe.transform(new Date(), 'yyyy-MM-dd') ?? '';
      } else if (filter.type === 'select') {
        this.filterValues[filter.key] = '';
        this.selectedOptions[filter.key] = filter.options?.[0] || { id: '', itemName: 'All' };
      } else {
        this.filterValues[filter.key] = '';
      }
    });
  }

  onDateChange(key: string, date: any): void {
    this.filterValues[key] = this.datePipe.transform(date, 'yyyy-MM-dd') ?? this.filterValues[key];
  }

  onSelectChange(key: string, value: VmsSelectOption | string): void {
    const id = typeof value === 'string' ? value : value?.id as string;
    this.filterValues[key] = id || '';
    
    const filter = this.filters().find(f => f.key === key);
    if (filter && filter.options) {
      this.selectedOptions[key] = filter.options.find(opt => String(opt.id) === String(id)) || filter.options[0];
    }
  }

  applyFilters(): void {
    this.onFilter.emit(this.filterValues);
  }

  resetFilters(): void {
    this.filters().forEach(filter => {
      if (filter.type === 'date') {
        this.filterValues[filter.key] = this.datePipe.transform(new Date(), 'yyyy-MM-dd') ?? '';
      } else {
        this.filterValues[filter.key] = '';
        if (filter.type === 'select' && filter.options) {
          this.selectedOptions[filter.key] = filter.options[0];
        }
      }
    });
    // TODO: The 'emit' function requires a mandatory void argument
    this.onReset.emit();
  }

  exportReport(format: 'pdf' | 'csv' | 'excel'): void {
    this.onExport.emit(format);
  }

  closeDatePickers(): void {
    const fromDatePicker = this.fromDatePicker();
    if (fromDatePicker) fromDatePicker.dropdownVisible = false;
    const toDatePicker = this.toDatePicker();
    if (toDatePicker) toDatePicker.dropdownVisible = false;
  }
}
