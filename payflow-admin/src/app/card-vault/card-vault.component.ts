import { Component, OnInit, ChangeDetectorRef, inject } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { VmsTableComponent, TableColumn } from '../shared/components/data-components/vms-table/vms-table.component';
import { VmsInputComponent } from '../shared/components/forms-components/vms-input/vms-input.component';
import { VmsButtonComponent } from '../shared/components/forms-components/vms-button/vms-button.component';
import { VmsPaginationComponent } from '../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { ApiService } from '../shared/services/api.service';
import { environment } from '../../environments/environment';
import * as CryptoJS from 'crypto-js';
import { CASE5 , CASE6 } from '../shared/view_service';


interface CardVaultData {
  _id: string;
  card_type: string;
  card_no: string;
  expiry_month: string;
  expiry_year: string;
  name_on_card: string;
  customer_token?: string;
  card_token?: string;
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
  selector: 'app-card-vault',
  imports: [
    FormsModule,
    VmsTableComponent,
    VmsInputComponent,
    VmsButtonComponent,
    VmsPaginationComponent
],
  templateUrl: './card-vault.component.html',
  styleUrl: './card-vault.component.scss'
})
export class CardVaultComponent implements OnInit {
  private readonly apiService = inject(ApiService);
  private readonly cd = inject(ChangeDetectorRef);

  // Pagination properties to match vms-pagination component (1-based)
  paginator = {
    page: 0,
    pageSize: 10,
    total: 0
  };

  // Pagination state management
  totalRecords = 0;
  totalPages = 0;
  currentPage = 1;

  items: CardVaultData[] = [];
  isLoading = true;

  filtermodel: FilterModel = {
    model: "customer_card",
    filters: {},
    sortby: "_id",
    page: 0,
    pagesize: 10,
    sortdirection: -1,
    fields: []
  };

  filters = {
    cardtype: "",
    customername: ""
  };

  initdone = false;

  // Table configuration
  tableColumns: TableColumn[] = [
    { key: 'card_type', label: 'Card Type' },
    { key: 'card_no', label: 'Card Number' },
    { key: 'expiry_month', label: 'Expiry Month' },
    { key: 'expiry_year', label: 'Expiry Year' },
    { key: 'name_on_card', label: 'Customer Name' }
  ];

  tableData: any[] = [];

  ngOnInit(): void {
    this.filterdata();
  }

  filterdata(resetPage = false) {
    this.isLoading = true;

    // Reset to page 1 if this is a filter change
    if (resetPage) {
      this.currentPage = 1;
    }

    this.filtermodel.filters = {};

    // Only add card type filter to backend request
    if (this.filters.cardtype !== "") {
      this.filtermodel.filters["card_type"] = "/" + this.filters.cardtype + "/";
    }
    
    this.filtermodel.page = this.currentPage - 1;
    this.filtermodel.pagesize = this.paginator.pageSize;

    this.apiService.post('/base/filter', this.filtermodel).subscribe({
      next: (res: any) => {
        this.initdone = true;
        this.isLoading = false;

        // Handle response structure similar to business-type component
        if (res.status && res.data && res.pagination) {
          this.items = res.data.items || [];
          this.totalRecords = res.pagination.totalItems || 0;
          this.totalPages = res.pagination.totalPages || 0;
          this.currentPage = res.pagination.currentPage || 1;
          this.paginator.total = res.pagination.totalItems || 0;
        } else {
          // Handle old response structure
          this.items = res.data?.items || [];
          this.paginator.total = res.data?.total || 0;
          this.totalRecords = this.paginator.total;
          this.totalPages = Math.ceil(this.totalRecords / this.filtermodel.pagesize);
        }

        // Apply client-side name filter if searching by customer name
        if (this.filters.customername !== "") {
          this.applyClientSideNameFilter();
        } else {
          this.transformDataForDisplay();
        }
        
        this.cd.detectChanges();
      },
      error: (error) => {
        console.error('Error fetching card vault data:', error);
        this.isLoading = false;
        this.initdone = true;
        this.items = [];
        this.paginator.total = 0;
        this.totalRecords = 0;
        this.totalPages = 0;
        this.cd.detectChanges();
      }
    });
  }

  // Client-side filter for encrypted customer name field
  applyClientSideNameFilter() {
    const searchTerm = this.filters.customername.toLowerCase();
    
    // Filter items by decrypting name_on_card and comparing
    const filteredItems = this.items.filter(card => {
      const decryptedName = this.decryptData(card.name_on_card).toLowerCase();
      return decryptedName.includes(searchTerm);
    });

    // Update items and pagination for filtered results
    this.items = filteredItems;
    this.totalRecords = filteredItems.length;
    this.totalPages = Math.ceil(this.totalRecords / this.filtermodel.pagesize);
    this.paginator.total = filteredItems.length;

    this.transformDataForDisplay();
  }

  transformDataForDisplay() {
    this.tableData = this.items.map(card => ({
      ...card,
      card_type: card.card_type ? card.card_type.toString() : 'NA',
      card_no: card.card_no || 'NA',
      expiry_month: this.decryptData(card.expiry_month),
      expiry_year: this.decryptData(card.expiry_year),
      name_on_card: this.decryptData(card.name_on_card)
    }));
  }

  decryptData(data: string): string {
    try {
      if (!data) return 'NA';

      // Implement decryption following old code logic exactly
      const bytes = CryptoJS.AES.decrypt(data, CryptoJS.AES.decrypt(CASE5, CASE6).toString(CryptoJS.enc.Utf8));
      return bytes.toString(CryptoJS.enc.Utf8).replace(/"/g, "");
    } catch (error) {
      console.error('Error decrypting data:', error);
      return 'NA';
    }
  }

  onPageChange(event: { page: number, pageSize: number }) {
    if (this.initdone) {
      this.currentPage = event.page;
      this.paginator.pageSize = event.pageSize;
      this.filterdata();
    }
  }

  onSort(event: any) {
    this.filtermodel.sortby = event.column;
    this.filtermodel.sortdirection = event.direction;
    this.filterdata();
  }

  resetFilters() {
    this.filters.cardtype = "";
    this.filters.customername = "";
    this.currentPage = 1;
    this.filterdata();
  }

  onCardTypeChange(value: string) {
    this.filters.cardtype = value;
    this.filterdata(true); // Reset to page 1 on filter change
  }

  onCustomerNameChange(value: string) {
    this.filters.customername = value;
    this.filterdata(true); // Reset to page 1 on filter change
  }
}
