import { VmsSelectComponent } from './../../forms-components/vms-select/vms-select.component';
import { VmsButtonComponent } from './../../forms-components/vms-button/vms-button.component';

import { Component, Input, OnInit, OnDestroy, ElementRef, input, output } from '@angular/core';
import { CdkDragDrop, moveItemInArray, DragDropModule } from '@angular/cdk/drag-drop';

export interface SortColumn {
  key: string;
  label: string;
  type: 'string' | 'number' | 'date';
}

export interface SortItem {
  column: any;
  order: any;
  id: string;
}

export interface SortOption {
  value: string;
  label: string;
}

@Component({
  selector: 'vms-sort-by',
  standalone: true,
  imports: [VmsButtonComponent, VmsSelectComponent, DragDropModule],
  templateUrl: './vms-sort-by.component.html',
  styleUrl: './vms-sort-by.component.css'
})
export class VmsSortByComponent implements OnInit, OnDestroy {
  private _columns: SortColumn[] = []; // NOSONAR
  // TODO: Skipped for migration because:
  //  Accessor inputs cannot be migrated as they are too complex.
  //  (The setter has side effects — computing mappedColumns/maxSortItems —
  //  and the getter returns a different shape than the setter accepts.
  //  A signal input would need a computed() derived value instead, which
  //  requires touching every read site; left as-is to avoid behavior risk.)
  @Input()
  set columns(value: SortColumn[]) {
    this._columns = value || []; // NOSONAR
    this.mappedColumns = this._columns.map(col => ({
      id: col.key,
      itemName: col.label
    }));
    this.maxSortItems = this.mappedColumns.length;
  }
  get columns(): { id: string; itemName: string }[] { // NOSONAR
    return this.mappedColumns;
  }

  mappedColumns: { id: string; itemName: string }[] = []; // NOSONAR
  maxSortItems: number = 0; // NOSONAR
  readonly defaultSort = input<SortItem[]>([]); // NOSONAR
  readonly sortApplied = output<any>(); // NOSONAR
  readonly sortCancelled = output<void>(); // NOSONAR

  isDropdownOpen = false; // NOSONAR
  sortItems: SortItem[] = []; // NOSONAR
  private clickOutsideListener?: any; // NOSONAR

  private readonly sortOptions = {
    string: [
      { id: 'asc', itemName: 'A to Z' },
      { id: 'desc', itemName: 'Z to A' }
    ],
    number: [
      { id: 'desc', itemName: 'Highest First' },
      { id: 'asc', itemName: 'Lowest First' }
    ],
    date: [
      { id: 'desc', itemName: 'Newest First' },
      { id: 'asc', itemName: 'Oldest First' }
    ]
  };

  constructor(private readonly elementRef: ElementRef) { }

  ngOnInit(): void {
    this.initializeSortItems();
    this.setupClickOutsideListener();
  }

  ngOnDestroy(): void {
    if (this.clickOutsideListener) {
      document.removeEventListener('click', this.clickOutsideListener);
    }
  }

  private initializeSortItems(): void {
    const defaultSort = this.defaultSort();
    if (defaultSort && defaultSort.length > 0) {
      this.sortItems = [...defaultSort];
    } else {
      this.sortItems = [this.createNewSortItem()];
    }
  }

  private setupClickOutsideListener(): void {
    this.clickOutsideListener = (event: Event) => {
      const target = event.target as HTMLElement;
      const isCdkBackdrop = target.classList.contains('cdk-overlay-backdrop') ||
        target.closest('.cdk-overlay-backdrop') || target.classList.contains('remove_sort_item');
      if (!this.elementRef.nativeElement.contains(target) && !isCdkBackdrop && this.isDropdownOpen) {
        this.closeDropdown();
      }
    };

    document.addEventListener('click', this.clickOutsideListener);
  }

  toggleDropdown(): void {
    this.isDropdownOpen = !this.isDropdownOpen;
  }

  closeDropdown(): void {
    this.isDropdownOpen = false;
  }

  addSortItem(): void {
    if (this.sortItems.length < this.maxSortItems) {
      this.sortItems.push(this.createNewSortItem());
    }
  }

  removeSortItem(index: number): void {
    if (this.sortItems.length > 1) {
      this.sortItems.splice(index, 1);
    }
  }

  getAvailableColumns(currentIndex: number): { id: string; itemName: string }[] {
    const selectedColumnIds = this.sortItems
      .map((item, index) => index !== currentIndex && item.column?.id ? item.column.id : null)
      .filter(id => id !== null);

    return this.mappedColumns.filter(col => !selectedColumnIds.includes(col.id));
  }

  onColumnChange(index: number, columnKey: any): void { // NOSONAR
    this.sortItems[index].column = columnKey;
    const column = this._columns.find(col => col.key === columnKey.id);
    if (column) {
      this.sortItems[index].order = this.getSortOptions(columnKey)[0]; // NOSONAR
    }
  }

  onOrderChange(index: number, columnKey: any) { // NOSONAR
    this.sortItems[index].order = columnKey;
  }

  getSortOptions(columnKey: any) { // NOSONAR
    const column = this._columns.find(col => col.key === columnKey.id);
    if (!column?.type) {
      return []; // NOSONAR
    }
    return this.sortOptions[column.type] || []; // NOSONAR
  }

  private createNewSortItem(): SortItem {
    return {
      column: '',
      order: '',
      id: this.generateId()
    };
  }

  private generateId(): string {
    return Math.random().toString(36).substr(2, 9); // NOSONAR
  }

  drop(event: CdkDragDrop<SortItem[]>): void {
    moveItemInArray(this.sortItems, event.previousIndex, event.currentIndex);
  }

  trackBySortItem(index: number, item: SortItem): string {
    return item.id;
  }

  isValidSort(): boolean {
    return this.sortItems.every(item => item.column && item.order);
  }

  applySorting(): void {
    if (this.isValidSort()) {
     

      const validSortItems = this.sortItems.map(item => {
        let { column, order } = item;
        return {
          column: column.id,
          order: order.id
        };
      }).filter(item => item.column && item.order);
      this.sortApplied.emit(validSortItems);
      this.closeDropdown();
    }
  }

  cancel(): void {
    this.initializeSortItems();
    // TODO: The 'emit' function requires a mandatory void argument
    this.sortCancelled.emit();
    this.closeDropdown();
  }

  reset() {
    this.initializeSortItems();
    this.sortApplied.emit([]);
  }
}
