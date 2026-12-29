import { Component, OnInit, ChangeDetectorRef, inject } from '@angular/core';

import { PfPaginationComponent, PfTableComponent, TableColumn, PfPillFilter, PfPillValue, PfFilterPillsComponent } from '../ui';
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
  imports: [PfFilterPillsComponent, PfPaginationComponent, PfTableComponent],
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

  /** What is applied. The pills hold the text that is still being typed. */
  filters = {
    digits: "",
    brand: "",
    type: ""
  };

  readonly pills: PfPillFilter[] = [
    { key: 'digits', label: 'Digits', placeholder: '411111' },
    { key: 'type', label: 'Type' },
    { key: 'brand', label: 'Brand' },
  ];

  initdone = false;

  // Table configuration
  tableColumns: TableColumn[] = [
    { key: 'digits', label: 'Digits' },
    { key: 'type', label: 'Type', card: 'summary' },
    { key: 'brand', label: 'Brand', card: 'summary' },
    { key: 'bank', label: 'Bank', card: 'summary' }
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
      id: bin._id,
      digits: bin.digits || 'NA',
      type: bin.type || 'NA',
      brand: bin.brand || 'NA',
      bank: bin.bank || 'NA' // NOSONAR
    }));
  }

  onPageChange(event: { page: number; pageSize: number }): void {
    if (this.initdone) {
      this.filtermodel.page = event.page;
      this.filtermodel.pagesize = event.pageSize;
      this.paginator.page = event.page;
      this.paginator.pageSize = event.pageSize;
      this.filterdata();
    }
  }

  resetFilters() {
    this.filters = { digits: "", type: "", brand: "" };
    this.resetPagination();
    this.filterdata();
  }

  onFilter({ key, value }: { key: string; value: PfPillValue }): void {
    this.filters = { ...this.filters, [key]: value };
    this.search();
  }
}
