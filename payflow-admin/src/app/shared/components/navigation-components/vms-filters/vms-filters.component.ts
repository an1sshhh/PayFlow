import { VmsButtonComponent } from '../../forms-components/vms-button/vms-button.component';
import { Component, Input, OnChanges, OnInit, ChangeDetectorRef, output } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { CommonModule } from '@angular/common';
import { FilterDropdownComponent, DropdownItem } from '../filter-dropdown/filter-dropdown.component';
import { DialogService } from '../../../services/dialog.service';
import { VmsDateFilterComponent } from '../vms-date-filter/vms-date-filter.component';

export interface FilterList {
  label: string;
  key: string;
  icon?: string;
  config?: {
    get?: string;
    enableSearch?: boolean;
    isMulti?: boolean;
    type?: 'select' | 'date';
    maxDate?: Date;
    minDate?: Date;
    range?: boolean;
    allowSameDateRange?: boolean;
  };
  data: DropdownItem[];
}
@Component({
  selector: 'vms-filters',
  standalone: true,
  imports: [CommonModule, FilterDropdownComponent, ReactiveFormsModule, VmsButtonComponent, VmsDateFilterComponent],
  templateUrl: './vms-filters.component.html',
  styleUrl: './vms-filters.component.css'
})
export class VmsFiltersComponent implements OnChanges, OnInit {
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() filterList: FilterList[] = []; // NOSONAR
  filterValue: any = {}; // NOSONAR
  tabs: { label: string; icon?: string }[] = []; // NOSONAR
  activeTab: string = ''; // NOSONAR
  filterForm: FormGroup; // NOSONAR
  dialogRef: any; // NOSONAR
  orignalFormValue: any; // NOSONAR
  readonly emitFilter = output<any>(); // NOSONAR
  readonly today = new Date();
  constructor(
    private readonly cdr: ChangeDetectorRef,
    private readonly dialogService: DialogService
  ) {
    this.filterForm = new FormGroup({});
  }

  // Helper method to safely get FormControl
  getFormControl(key: string): FormControl {
    return this.filterForm.get(key) as FormControl;
  }

  // Helper method to safely get boolean values with defaults
  getIsMulti(item: FilterList): boolean {
    return item?.config?.isMulti ?? false;
  }

  getEnableSearch(item: FilterList): boolean {
    return item?.config?.enableSearch ?? false;
  }

  ngOnInit() { // NOSONAR
  }

  ngOnChanges() {
    if (this.filterList && this.filterList.length > 0) { // NOSONAR
      this.tabs = [...this.filterList.map(item => { return { label: item.label, icon: item.icon } })];
      this.activeTab = this.tabs[0].label; // NOSONAR
      this.initializeForm(this.filterList);
    }
  }

  openAllFilersModal(modal: any) { // NOSONAR
    this.orignalFormValue = this.filterForm.value; // Store the original form value
    this.dialogRef = this.dialogService.open(modal, {}, { width: '550px' }); // NOSONAR
    this.dialogRef.afterClosed().subscribe((result: any) => { // NOSONAR
      if (!result) {
        this.filterForm.patchValue(this.orignalFormValue);
      }
    });
  }

  setTab(tab: string) {
    this.activeTab = tab;
  }

  initializeSampleData() { // NOSONAR
    this.filterList = [
      {
        label: 'Status', key: 'status', config: { type: 'select', get: 'itemName', enableSearch: true, isMulti: true },
        data: [{ id: 1, itemName: 'Active' }, { id: 2, itemName: 'Inactive' }, { id: 3, itemName: 'Pending' }] // NOSONAR
      },
      {
        label: 'Gender', key: 'gender', config: { type: 'select', get: 'id', enableSearch: false, isMulti: true },
        data: [{ id: 4, itemName: 'Male' }, { id: 5, itemName: 'Female' }, { id: 6, itemName: 'Other' }] // NOSONAR
      },
      {
        label: 'User Type', key: 'userType', config: { type: 'select', isMulti: true },
        data: [{ id: 5, itemName: 'Admin' }, { id: 6, itemName: 'User' }, { id: 7, itemName: 'Guest' }] // NOSONAR
      },
      {
        label: 'Designation', key: 'designation', config: { type: 'select', isMulti: true },
        data: [{ id: 5, itemName: 'Manager' }, { id: 6, itemName: 'Employee' }, { id: 7, itemName: 'Intern' }] // NOSONAR
      },
      {
        label: 'Date', key: 'date', config: { type: 'date', get: 'itemName', enableSearch: true, isMulti: true },
        data: [] // NOSONAR
      },
    ];
    this.initializeForm(this.filterList);
    this.tabs = [...this.filterList.map(item => { return { label: item.label, icon: item.icon } })];
    this.activeTab = this.tabs[0].label; // NOSONAR
  }

  initializeForm(data: FilterList[]) {
    const formGroup: any = {}; // NOSONAR
    data.forEach(filter => {
      if (filter.config?.isMulti) {
        formGroup[filter.key] = new FormControl([]); // NOSONAR
      } else {
        formGroup[filter.key] = new FormControl(null);
      }
    });
    this.filterForm = new FormGroup(formGroup);
  }

  applyfilter(selectedItem: any[], filter: any, type = 'dropdown') { // NOSONAR
    // Trigger change detection by updating the form control explicitly
    if (this.filterForm?.get(filter.key)) {
      this.filterForm.get(filter.key)?.updateValueAndValidity();
    }

    // Refresh all form controls to ensure UI is updated
    this.refreshFormControls();
    if (type == 'dropdown') { // NOSONAR
      this.emitFilter.emit(this.filterForm.value);
    }
    // Trigger change detection manually
    this.cdr.detectChanges();
  }

  refreshFormControls() {
    // Force update all form controls to ensure UI reflects current values
    Object.keys(this.filterForm.controls).forEach(key => {
      const control = this.filterForm.get(key);
      if (control) {
        control.markAsDirty();
        control.updateValueAndValidity();
      }
    });
    this.cdr.markForCheck();
  }

  onAllFilterApply() {
    const formValue = this.filterForm.value;
    this.emitFilter.emit(formValue);
    this.dialogRef.close("apply");
  }

  closeModal() {
    if (this.dialogRef) {
      this.dialogRef.close("close");
      this.filterForm.patchValue(this.orignalFormValue); // Reset to original values
    }
  }

  // Public method to clear all filters programmatically
  resetFilters(): void {
    if (!this.filterForm) return;

    // Set each control explicitly so valueChanges fire in child controls
    this.filterList.forEach(item => {
      const ctrl = this.filterForm.get(item.key);
      const cleared = item.config?.isMulti ? [] : null;
      ctrl?.setValue(cleared, { emitEvent: true });
    });

    this.refreshFormControls();

    // Emit cleared state so parent can react if needed
    this.emitFilter.emit(this.filterForm.value);

    // Ensure UI refreshes
    this.cdr.detectChanges();
  }
}
