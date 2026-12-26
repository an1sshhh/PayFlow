import { Component, OnInit, ChangeDetectorRef, inject } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { VmsTableComponent, TableColumn } from '../shared/components/data-components/vms-table/vms-table.component';
import { VmsInputComponent } from '../shared/components/forms-components/vms-input/vms-input.component';
import { VmsButtonComponent } from '../shared/components/forms-components/vms-button/vms-button.component';
import { VmsPaginationComponent } from '../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { ApiService } from '../shared/services/api.service';

interface BinListData {
  _id: string;
  digits: number;
  type: string;
  brand: string;
  bank?: string;
  updatedAt: string;
}

interface FilterModel {
  model: string;
  filters: any;
  sortby: string;
  page: number;
  pagesize: number;
  sortdirection: number;
  fields: string[];
}

@Component({
  selector: 'app-bin-list',
  imports: [
    FormsModule,
    VmsTableComponent,
    VmsInputComponent,
    VmsButtonComponent,
    VmsPaginationComponent
],
  templateUrl: './bin-list.component.html',
  styleUrl: './bin-list.component.scss'
})
export class BinListComponent implements OnInit {
  private readonly apiService = inject(ApiService);
  private readonly cd = inject(ChangeDetectorRef);

  paginator = {
    page: 1,
    pageSize: 10,
    total: 0
  };

  items: BinListData[] = [];
  isLoading = true;

  filtermodel: FilterModel = {
    model: "binlist",
    filters: {},
    sortby: "updatedAt",
    page: 0,
    pagesize: 10,
    sortdirection: -1,
    fields: ['digits', 'type', 'brand', 'bank', 'updatedAt']
  };

  filters = {
    digits: "",
    brand: "",
    type: ""
  };

  initdone = false;

  // Table configuration
  tableColumns: TableColumn[] = [
    { key: 'digits', label: 'Digits' },
    { key: 'type', label: 'Type' },
    { key: 'brand', label: 'Brand' },
    { key: 'bank', label: 'Bank' }
  ];

  tableData: any[] = [];

  ngOnInit(): void {
    this.filterdata();
  }

  search() {
    this.resetPagination();
    this.filterdata();
  }

  private resetPagination(): void {
    this.paginator.page = 1;
    this.filtermodel.page = 0;
  }

  filterdata() {
    this.buildFilters();

    this.isLoading = true;
    this.apiService.post('/base/filter', this.filtermodel).subscribe({
      next: (res: any) => {
        this.handleFilterSuccess(res);
      },
      error: (error) => {
        this.handleFilterError(error);
      }
    });
  }

  private buildFilters(): void {
    this.filtermodel.filters = {};

    // Handle digits filter - convert to number if it's a valid number
    if (this.filters.digits !== "") {
      this.addDigitsFilter();
    }

    if (this.filters.brand !== "") {
      this.filtermodel.filters["brand"] = "/" + this.filters.brand + "/";
    }
    if (this.filters.type !== "") {
      this.filtermodel.filters["type"] = "/" + this.filters.type + "/";
    }
  }

  private addDigitsFilter(): void {
    try {
      // If it's a valid number, use it directly, otherwise parse as JSON like the old code
      const digitsValue = isNaN(Number(this.filters.digits)) ?
        JSON.parse(this.filters.digits) :
        Number(this.filters.digits);
      this.filtermodel.filters["digits"] = digitsValue;
    } catch (error) {
      console.error('Invalid digits format:', error);
      // If parsing fails, use the value as-is
      this.filtermodel.filters["digits"] = this.filters.digits;
    }
  }

  private handleFilterSuccess(res: any): void {
    this.initdone = true;
    this.isLoading = false;

    // Handle different response structures - following old code pattern
    this.items = res.data.items || [];
    this.paginator.total = res.pagination.totalItems || 0;

    this.transformDataForDisplay();
    this.cd.detectChanges();
  }

  private handleFilterError(error: any): void {
    console.error('Error fetching bin list data:', error);
    this.isLoading = false;
    this.cd.detectChanges();
  }

  transformDataForDisplay() {
    this.tableData = this.items.map(bin => ({
      ...bin,
      digits: bin.digits || 'NA',
      type: bin.type || 'NA',
      brand: bin.brand || 'NA',
      bank: bin.bank || 'NA' // NOSONAR
    }));
  }

  onPageChange(event: any) {
    this.handlePaginationChange(event, false);
  }

  // Alternative pagination method following old code pattern
  paginate(event: any) {
    this.handlePaginationChange(event, true);
  }

  private handlePaginationChange(event: any, convertTo1Based: boolean): void {
    if (this.initdone) {
      this.filtermodel.page = event.page;
      this.filtermodel.pagesize = event.pageSize;
      this.paginator.page = convertTo1Based ? event.page + 1 : event.page;
      this.paginator.pageSize = event.pageSize;
      this.filterdata();
    }
  }

  onSort(event: any) {
    this.handleSortChange(event.column, event.direction);
  }

  // Alternative sort method following old code pattern
  sort(event: any) {
    this.handleSortChange(event, undefined); // NOSONAR
  }

  private handleSortChange(sortBy: string, direction?: number): void {
    this.filtermodel.sortby = sortBy;
    if (direction !== undefined) {
      this.filtermodel.sortdirection = direction;
    }
    this.filterdata();
  }

  resetFilters() {
    this.filters.digits = "";
    this.filters.type = "";
    this.filters.brand = "";
    this.resetPagination();
    this.filterdata();
  }

  onDigitsChange(value: string) {
    this.updateFilter('digits', value);
  }

  onTypeChange(value: string) {
    this.updateFilter('type', value);
  }

  onBrandChange(value: string) {
    this.updateFilter('brand', value);
  }

  private updateFilter(field: keyof typeof this.filters, value: string): void {
    this.filters[field] = value;
  }
}
