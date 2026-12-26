import { CommonModule } from '@angular/common';
import { Component, Input, OnInit, OnDestroy, OnChanges, forwardRef, SimpleChanges, input, output } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR, FormControl, FormsModule, ReactiveFormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { VmsDateFilterComponent } from '../vms-date-filter/vms-date-filter.component';

export interface DropdownItem {
  id: string | number;
  itemName: string | number;
}

@Component({
  selector: 'filter-dropdown',
  standalone: true,
  imports: [CommonModule, FormsModule, ReactiveFormsModule, VmsDateFilterComponent],
  templateUrl: './filter-dropdown.component.html',
  styleUrl: './filter-dropdown.component.css',
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => FilterDropdownComponent),
      multi: true
    }
  ]
})
export class FilterDropdownComponent implements OnInit, OnDestroy, OnChanges, ControlValueAccessor {
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (this.data is reassigned in place, e.g. this.data = this.data.map(...).)
  @Input() data: DropdownItem[] = []; // NOSONAR
  readonly type = input<'dropdown' | 'flat'>('dropdown'); // NOSONAR
  readonly label = input<string>(''); // NOSONAR
  readonly customClass = input<string>(''); // NOSONAR
  readonly isMulti = input<boolean>(false); // NOSONAR
  readonly enableSearch = input<boolean>(false); // NOSONAR
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (ngOnChanges reassigns this from changes['control'].currentValue.)
  @Input() control: FormControl = new FormControl(); // NOSONAR
  readonly config = input<any>({}); // NOSONAR
  readonly onApply = output<any>(); // NOSONAR
  readonly today = new Date();

  // Internal state
  isOpen: boolean = false; // NOSONAR
  searchText: string = ''; // NOSONAR
  filteredData: DropdownItem[] = []; // NOSONAR
  tempSelectedItems: (string | number)[] = []; // NOSONAR
  isSelectAll: boolean = false; // NOSONAR
  isIndeterminate: boolean = false; // NOSONAR

  // ControlValueAccessor properties
  private currentValue: any = null; // NOSONAR
  private pendingValue: any = null; // Store value until data is ready // NOSONAR
  private onChange = (value: any) => { }; // NOSONAR
  private onTouched = () => { }; // NOSONAR
  isDisabled = false; // NOSONAR

  private controlSubscription: Subscription = new Subscription(); // NOSONAR

  ngOnInit() {
    this.normalizeData();
    this.filteredData = [...this.data];
    this.initializeSelection();
    // Sync with any pending value from writeValue
    if (this.pendingValue !== null) {
      this.syncSelectionWithValue(this.pendingValue);
      this.pendingValue = null;
    }

    // Always subscribe to control changes if a control is provided
    if (this.control) {
      this.subscribeToControlChanges();
    }
  }

  ngOnChanges(changes: SimpleChanges) {
    // Handle data changes from parent component
    if (changes['data'] && this.data) {
      this.normalizeData();
      this.filteredData = [...this.data];
      // Re-sync selection with current value after data changes
      if (this.currentValue !== null) {
        this.syncSelectionWithValue(this.currentValue);
      }
    }

    // Handle control changes
    if (changes['control']?.currentValue) {
      this.controlSubscription.unsubscribe();
      this.control = changes['control'].currentValue;
      this.subscribeToControlChanges();

      // Sync with new control value
      if (this.control.value !== undefined) {
        this.syncSelectionWithValue(this.control.value);
      }
    }
  }

  private normalizeData() {
    // Normalize data to ensure consistent id property
    if (!this.data || !Array.isArray(this.data)) {
      console.warn('FilterDropdown: Data is not an array or is null/undefined'); // NOSONAR
      this.data = []; // NOSONAR
      return;
    }

    this.data = this.data.map(item => {
      if (!item) return { id: 0, itemName: '' }; // NOSONAR

      // Use lowercase 'id' only
      const id = (item as any).id || (item as any).Id || 0; // NOSONAR
      return {
        id: id,
        itemName: item.itemName || (item as any).name || '' // NOSONAR
      };
    });
  }

  ngOnDestroy() {
    this.controlSubscription.unsubscribe();
  }

  // ControlValueAccessor implementation
  writeValue(value: any): void { // NOSONAR
    this.currentValue = value;
    // If data is not ready yet, store the value to sync later
    if (!this.data || this.data.length === 0) { // NOSONAR
      this.pendingValue = value;
      return;
    }

    this.syncSelectionWithValue(value);
  }

  registerOnChange(fn: any): void { // NOSONAR
    this.onChange = fn;
  }

  registerOnTouched(fn: any): void { // NOSONAR
    this.onTouched = fn;
  }

  setDisabledState?(isDisabled: boolean): void {
    this.isDisabled = isDisabled;
  }

  private subscribeToControlChanges() {
    this.controlSubscription = this.control.valueChanges.subscribe(value => {
      this.syncSelectionWithValue(value);
    });
  }

  private initializeSelection() {
    // Initialize from control value if available, otherwise from currentValue
    let initialValue = this.currentValue;

    if (this.control?.value != null) {
      initialValue = this.control.value;
    }
    this.syncSelectionWithValue(initialValue);
  }

  private syncSelectionWithValue(value: any) { // NOSONAR
    // Ensure data is available before syncing
    if (!this.data || this.data.length === 0) { // NOSONAR
      this.pendingValue = value;
      return;
    }

    let newTempSelectedItems: number[] = []; // NOSONAR

    if (this.isMulti()) {
      // Handle array of objects or array of IDs
      if (Array.isArray(value)) {
        newTempSelectedItems = value.map(item => {
          if (typeof item === 'object' && item !== null) { // NOSONAR
            return item.id || (item as any).Id || 0; // NOSONAR
          }
          return item;
        });
      } else {
        newTempSelectedItems = []; // NOSONAR
      }
    } else {
      // Handle single object or single ID
      if (value !== null && value !== undefined) { // NOSONAR
        if (typeof value === 'object') {
          newTempSelectedItems = [value.id || (value as any).Id || 0]; // NOSONAR
        } else {
          newTempSelectedItems = [value];
        }
      } else {
        newTempSelectedItems = []; // NOSONAR
      }
    }

    // Only update if there's a change to avoid unnecessary updates
    if (JSON.stringify(this.tempSelectedItems) !== JSON.stringify(newTempSelectedItems)) {
      this.tempSelectedItems = newTempSelectedItems;
      this.updateSelectAllState();
    }
  }

  toggleDropdown() {
    if (this.isDisabled) return;

    this.isOpen = !this.isOpen;
    if (this.isOpen) {
      this.searchText = '';
      this.normalizeData(); // Ensure data is normalized
      this.filteredData = [...this.data];
      this.onTouched(); // Mark as touched when opened
    }
  }

  onSearch() {
    if (this.searchText.trim() === '') {
      this.filteredData = [...this.data];
    } else {
      this.filteredData = this.data.filter(item =>
        item.itemName.toString().toLowerCase().includes(this.searchText.toLowerCase())
      );
    }
  }

  onItemSelect(itemId: string | number) {
    if (this.isDisabled) return;

    if (this.isMulti()) {
      const index = this.tempSelectedItems.indexOf(itemId);
      if (index > -1) { // NOSONAR
        this.tempSelectedItems.splice(index, 1); // NOSONAR
      } else {
        this.tempSelectedItems.push(itemId);
      }
      this.updateSelectAllState();
    } else {
      this.tempSelectedItems = [itemId];
    }
    // Selecting an option only stages the choice locally.
    // The value is committed (and emitted to the parent) only when
    // the user explicitly clicks the "Apply" button, for both
    // single-select (radio) and multi-select (checkbox) dropdowns.
    // "flat" dropdowns are the exception: they apply immediately on click.
    if (this.type() == 'flat') { // NOSONAR
      this.onApplySelection();
    }
  }

  onSelectAll() {
    if (this.isDisabled) return;

    if (this.isSelectAll) {
      this.tempSelectedItems = [];
    } else {
      this.tempSelectedItems = this.data.map(item => item.id);
    }
    this.updateSelectAllState();
  }

  private updateSelectAllState() {
    if (!this.isMulti()) return;

    const totalItems = this.data.length;
    const selectedCount = this.tempSelectedItems.length;

    this.isSelectAll = selectedCount === totalItems;
    this.isIndeterminate = selectedCount > 0 && selectedCount < totalItems;
  }

  isItemSelected(itemId: string | number): boolean {
    return this.tempSelectedItems.includes(itemId);
  }

  onApplySelection() {
    if (this.isDisabled) return;

    let selectedValue: any; // NOSONAR

    if (this.isMulti()) {
      selectedValue = this.tempSelectedItems.map(id => {
        const item = this.data.find(d => d.id === id);
        return item ? { id: item.id, itemName: item.itemName } : null;
      }).filter(item => item !== null);
    } else {
      if (this.tempSelectedItems.length > 0) { // NOSONAR
        const item = this.data.find(d => d.id === this.tempSelectedItems[0]); // NOSONAR
        selectedValue = item ? { id: item.id, itemName: item.itemName } : null;
      } else {
        selectedValue = null;
      }
    }
    const valueChanged = JSON.stringify(this.currentValue) !== JSON.stringify(selectedValue);
    if (valueChanged) {
      this.currentValue = selectedValue;
      this.onChange(selectedValue);
      if (this.control && JSON.stringify(this.control.value) !== JSON.stringify(selectedValue)) {
        this.control.setValue(selectedValue, { emitEvent: false }); // NOSONAR
      }
    }
    this.onApply.emit(selectedValue);
    this.isOpen = false;
  }

  onDateChange(event: any) { // NOSONAR
    console.log(event); // NOSONAR
    this.isOpen = false;
  }

  // True only when the filter actually holds a value (selections or date); gates the Reset button
  get hasFilterValue(): boolean { // NOSONAR
    if (this.config().type === 'date') {
      return !!this.control?.value;
    }
    return this.tempSelectedItems.length > 0; // NOSONAR
  }

  onReset() {
    if (this.isDisabled) return;
    // Nothing to reset: don't touch control or emit onApply (avoids hitting the API)
    if (!this.hasFilterValue) {
      this.isOpen = false;
      return;
    }
    if (this.config().type === 'date') {
      this.control.setValue(null);
    }
    this.tempSelectedItems = [];
    this.updateSelectAllState();
    const resetValue = this.isMulti() ? [] : null;
    // Check if value has actually changed to avoid unnecessary updates
    const valueChanged = JSON.stringify(this.currentValue) !== JSON.stringify(resetValue);

    if (valueChanged) {
      this.currentValue = resetValue;
      // Notify parent component through ControlValueAccessor
      this.onChange(resetValue);

      // Update control if provided
      if (this.control && JSON.stringify(this.control.value) !== JSON.stringify(resetValue)) {
        this.control.setValue(resetValue, { emitEvent: false }); // Don't emit event to avoid loop
      }
    }
    // Always emit the apply event
    this.onApply.emit(resetValue);

    this.isOpen = false;
  }

  getSelectedItem(itemId: string | number): string | number {
    return this.data.find(item => item.id === itemId)?.itemName ?? '';
  }

  getDisplayText(): string {
    if (this.tempSelectedItems.length === 0) {
      return this.isMulti() ? 'Select items...' : 'Select item...';
    }

    if (this.isMulti()) {
      if (this.tempSelectedItems.length === 1) {
        const item = this.data.find(d => d.id === this.tempSelectedItems[0]);
        return item ? item.itemName.toString() : '1 item selected';
      } else {
        return `${this.tempSelectedItems.length} items selected`;
      }
    } else {
      const item = this.data.find(d => d.id === this.tempSelectedItems[0]);
      return item ? item.itemName.toString() : 'Select item...';
    }
  }

  getSmallNum(): string {
    if (this.config().type === 'date') {
      return this.control.value ? '1' : '';
    }
    if (this.tempSelectedItems.length === 0) {
      return '';
    }

    if (this.isMulti()) {
      return this.tempSelectedItems.length.toString();
    } else {
      return this.tempSelectedItems.length > 0 ? '1' : '';
    }
  }
}
