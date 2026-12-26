import { Component, OnInit, ChangeDetectorRef, inject, CUSTOM_ELEMENTS_SCHEMA, viewChild } from "@angular/core";

import { VmsTableComponent } from "../../shared/components/data-components/vms-table/vms-table.component";
import { VmsPaginationComponent } from "../../shared/components/navigation-components/vms-pagination/vms-pagination.component";
import { VmsButtonComponent } from "../../shared/components/forms-components/vms-button/vms-button.component";
import { ApiService } from "../../shared/services/api.service";
import { environment } from "../../../environments/environment";
import { Router, RouterOutlet } from "@angular/router";
import { FormsModule } from "@angular/forms";
import { VmsInputComponent } from "../../shared/components/forms-components/vms-input/vms-input.component";
import { VmsModalComponent } from "../../shared/components/layout-components/vms-modal/vms-modal.component";
import { VmsCardComponent } from "../../shared/components/layout-components/vms-card/vms-card.component";
import { VmsFiltersComponent, FilterList } from "../../shared/components/navigation-components/vms-filters/vms-filters.component";
import { TransactionViewComponent } from "./transaction-view/transaction-view.component";

@Component({
  selector: "app-transactions",
  standalone: true,
  imports: [
    VmsTableComponent,
    VmsPaginationComponent,
    VmsButtonComponent,
    VmsInputComponent,
    RouterOutlet,
    FormsModule,
    VmsModalComponent,
    VmsCardComponent,
    VmsFiltersComponent,
    TransactionViewComponent
],
  templateUrl: "./payout-transactions.component.html",
  styleUrl: "./payout-transactions.component.scss",
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
})
export class PayoutTransactionsComponent implements OnInit {
  private readonly router = inject(Router);
  private readonly ApiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);

  readonly vmsFilters = viewChild(VmsFiltersComponent);

  API_URL = environment.apiUrl;

  items: any[] = [];
  allFilteredItems: any[] = []; // Store all filtered items for status cards
  isLoading = true;

  totalRecords = 0;
  pageSize = 10;
  currentPage = 1;

  column: any[] = [
    {
      key: "card",
      label: "",
      cellTemplate: "cardTemplate",
    },
    { key: "transaction_id", label: "Transaction ID", width: "120px" },
    { key: "order_id", label: "Order ID", width: "120px" },
    {
      key: "initiated_on",
      label: "Initiated On",
      width: "180px",
      type: "date",
    },
    { key: "merchant_name", label: "Merchant Name", width: "200px" },
    { key: "acquirer_name", label: "Acquirer Name", width: "200px" },
    { key: "currency", label: "Currency", width: "100px" },
    { key: "amount", label: "Amount", width: "100px", type: "number" },
    {
      key: 'status', label: 'Status', type: 'badge',
      width: "120px",
      badgeMapping: {
        colors: {
          CREATED: "grey",
          Created: "grey",
          CAPTURED: "green",
          Captured: "green",
          FAILED: "red",
          Fail: "red",
          FAIL: "red",
          INPROGRESS: "orange",
          Inprogress: "orange",
          REFUNDED: "blue",
          Refunded: "blue",
          CANCELLED: "darkred",
          Cancelled: "darkred",
          PENDING: "purple",
          Pending: "purple",
          REFUND_PENDING: "purple",
          Refund_Pending: "purple",
          PARTIAL_REFUNDED: "purple",
          Partial_Refunded: "purple",
        },
      },
    }];

  merchants: { mid: string; name: string }[] = [];
  acquirers: { code: string; name: string }[] = [];
  whitelabels: { app_name: string }[] = [];
  statuscodes: { abbreviation: string; desc: string }[] = [];

  // Filter list for VMS filters component
  filterList: FilterList[] = [];

  // Search popup state
  isSearchPopupOpen = false;
  private readonly statusMapping = [
    { code: 'CREATED', displayName: 'Created' },
    { code: 'PENDING', displayName: 'Pending' },
    { code: 'ACCEPTED', displayName: 'Accepted' },
    { code: 'SUCCESS', displayName: 'Success' },
    { code: 'FAIL', displayName: 'Fail' }
  ];

  ngOnInit(): void {
    this.resetToDefaultState();

    this.initializeFilterList();

    this.filterdata(true);

    this.ApiService.get(`${this.API_URL}/merchant/merchant/getMerchantList`).subscribe({
      next: (res: any) => {
        this.merchants = res.data ?? [];
        this.cdr.detectChanges();
        this.initializeFilterList();


      },
      error: (error) => {
        console.error("Error fetching merchant data:", error);
        this.merchants = [];
        this.cdr.detectChanges();
      }
    });


    this.ApiService.post(this.API_URL + '/base/list', { model: 'acquirer', fields: ['code', 'name'] }).subscribe({
      next: (res: any) => {
        this.acquirers = res.data.items ?? [];
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error("Error fetching acquirer data:", err);
        this.acquirers = [];
        this.cdr.detectChanges();
      }
    });

    this.ApiService.post(this.API_URL + '/base/list', { model: 'status_codes', fields: ['abbreviation', 'desc'] }).subscribe({
      next: (res: any) => {
        this.statuscodes = res.data.items ?? [];
        this.cdr.detectChanges();
        this.initializeFilterList();
      },
      error: (err) => {
        console.error("Error fetching status codes data:", err);
        this.statuscodes = [];
        this.cdr.detectChanges();
      }
    });
  }

  // Initialize filter list for VMS filters component
  initializeFilterList(): void {
    this.filterList = [
      {
        label: 'Status',
        key: 'status',
        config: { type: 'select', enableSearch: true, isMulti: false },
        data: this.statuscodes.map((status, index) => ({
          id: index + 1,
          itemName: status.desc,
          value: status.abbreviation
        }))
      },
      {
        label: 'Merchant',
        key: 'merchant',
        config: { type: 'select', enableSearch: true, isMulti: false },
        data: this.merchants.map((merchant, index) => ({
          id: index + 1,
          itemName: merchant.name
        }))
      },
      {
        label: 'Acquirer',
        key: 'acquirer',
        config: { type: 'select', enableSearch: true, isMulti: false },
        data: this.acquirers.map((acquirer, index) => ({
          id: index + 1,
          itemName: acquirer.name
        }))
      },
      {
        label: 'Date',
        key: 'date',
        config: { type: 'date' },
        data: []
      }
    ];
  }

  // Handle filter changes from VMS filters component
  onApplyFilter(filterData: any): void {
    if (filterData.status) {
      this.filters.status =
        typeof filterData.status === "object"
          ? this.statuscodes[filterData.status.id - 1]?.abbreviation ?? ""
          : filterData.status;
    } else {
      this.filters.status = "";
    }
    if (filterData.merchant) {
      this.filters.merchant = typeof filterData.merchant === 'object' ? filterData.merchant.itemName ?? filterData.merchant.id : filterData.merchant;
    } else {
      this.filters.merchant = "";
    }
    if (filterData.acquirer) {
      this.filters.acquirer = typeof filterData.acquirer === 'object' ? filterData.acquirer.itemName ?? filterData.acquirer.id : filterData.acquirer;
    } else {
      this.filters.acquirer = "";
    }
    if (filterData?.date?.start && filterData?.date?.end) {
      // Handle date filter - convert from DD/MM/YYYY to YYYY-MM-DD format
      this.selectedDate = "custom";

      // Convert date format from DD/MM/YYYY to YYYY-MM-DD
      const convertDateFormat = (dateStr: string) => {
        const parts = dateStr.split('/');
        if (parts.length === 3) {
          return `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
        }
        return dateStr;
      };

      this.startDate = convertDateFormat(filterData.date.start);
      this.endDate = convertDateFormat(filterData.date.end);
    }
    // Apply the filter and reset to first page
    this.filterdata(true);
    this.cdr.detectChanges();
  }

  // Open search popup
  openSearchPopup(): void {
    this.isSearchPopupOpen = true;
  }

  // Close search popup
  closeSearchPopup(): void {
    this.isSearchPopupOpen = false;
  }

  // Handle search from popup
  onSearchFromPopup(searchData: any): void {
    // Update filters with search data
    Object.keys(searchData).forEach(key => {
      if (searchData[key]) {
        this.filters[key] = searchData[key];
      }
    });

    // Apply filters and close popup
    this.filterdata(true);
    this.closeSearchPopup();
  }

  getAllData() {
    this.isLoading = true;
    const requestBody = {
      model: "order_model",
      filters: {},
      sortby: "createdAt",
      page: this.currentPage - 1,
      pagesize: this.pageSize,
      sortdirection: -1,
      fields: [],
      csv: "",
    };
    this.ApiService.post(this.API_URL + "/base/filter", requestBody).subscribe({
      next: (res: any) => {
        this.isLoading = false;
        this.items = (res.data["items"] ?? []).map((item: any) => ({
          id: item.id ?? item._id ?? item.trans_id,
          transaction_id: item.trans_id,
          order_id: item.reference_id,
          customer_mobile: item.phonenumber,
          initiated_on: item.createdAt,
          merchant_name: item.merchant?.name ?? "",
          acquirer_name: item.acquirer_name,
          currency: item.curr_code,
          amount: (item.amount / 100).toLocaleString(),
          status: item.status,
        }));

        // Try different possible locations for total records
        this.totalRecords = res.total ?? res.data?.total ?? res.totalRecords ?? res.data?.totalRecords ?? 0;

        // If no total is provided but we have items, estimate total based on current page
        if (this.totalRecords === 0 && this.items.length > 0) {
          // If we got a full page of data, assume there might be more
          if (this.items.length === this.pageSize) {
            this.totalRecords = (this.currentPage * this.pageSize) + 1; // At least one more page
          } else {
            // If we got less than a full page, this is likely the last page
            this.totalRecords = ((this.currentPage - 1) * this.pageSize) + this.items.length;
          }
        }

        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error("Error fetching all filtered data for status cards:", err);
        this.isLoading = false;
        this.cdr.detectChanges();
      },
    });
  }

  // Method to load only table data for pagination (doesn't affect status cards)
  loadTableDataOnly() {
    const apiUrl = `${this.API_URL}/base/filter`;

    // Update pagination in filter model
    this.filtermodel.page = this.currentPage - 1;
    this.filtermodel.pagesize = this.pageSize;

    this.isLoading = true;
    this.ApiService.post(apiUrl, this.filtermodel).subscribe( // NOSONAR
      (res: any) => {
        this.isLoading = false;
        this.items = (res.data["items"] ?? []).map((item: any) => ({
          id: item.id ?? item._id ?? item.trans_id,
          transaction_id: item.trans_id,
          order_id: item.merchant_order_token,
          customer_mobile: item.phonenumber,
          initiated_on: item.createdAt,
          merchant_name: item.merchant?.name ?? "",
          acquirer_name: item.acquirer_name,
          currency: item.curr_code,
          amount: (item.amount / 100).toLocaleString(),
          status: item.status,
        }));

        // Handle total records dynamically
        const apiTotal = res.total ?? res.data?.total ?? res.totalRecords ?? res.data?.totalRecords ?? 0;

        if (apiTotal > 0) {
          // Use actual total from API
          this.totalRecords = apiTotal;
        } else {
          // API doesn't provide total - use dynamic estimation
          if (this.items.length === this.pageSize) { // NOSONAR
            // Got full page - there might be more data
            const estimatedMinimum = this.currentPage * this.pageSize;
            this.totalRecords = Math.max(this.totalRecords, estimatedMinimum + this.pageSize);
          } else if (this.items.length < this.pageSize) {
            // Got partial page - this is the final page
            this.totalRecords = ((this.currentPage - 1) * this.pageSize) + this.items.length;
          }
        }

        this.cdr.detectChanges();
      },
      (err) => {
        console.error("Error loading table data:", err);
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    );
  }

  onPageClick(event: { page: number; pageSize: number }) {
    this.currentPage = event.page;
    this.pageSize = event.pageSize;
    this.loadTableDataOnly();
    this.cdr.detectChanges(); // Only load table data, don't update status cards
  }

  // Method to reset pagination to page 1
  private resetPagination() {
    this.currentPage = 1;
    this.totalRecords = 0; // Reset total to allow re-estimation
    this.cdr.detectChanges(); // Trigger change detection to update pagination component
  }

  onButtonClick(label: string) {
    this.selectedDate = label.toLowerCase().replace(/\s+/g, "");
    this.filterdata(true); // This will refresh both table and status cards
  }

  onCardAction(row: any) {
    alert("Clicked");
  }

  showModal = false;
  modalMessage = "";

  private showErrorMessage(message: string): void {
    this.modalMessage = message;
    this.showModal = true;
    setTimeout(() => {
      this.showModal = false;
    }, 5000);
  }

  rowSelected(_event: any) { } //NOSONAR
  allRowsSelected(_event: any) { } //NOSONAR
  actionClicked(event: any) { } // NOSONAR
  emitAttribute(_event: any) { } //NOSONAR
  iconClick(_event: any) { } //NOSONAR

  selectedDate = "today";
  startDate: string = new Date().toISOString().split('T')[0];
  endDate: string = new Date().toISOString().split('T')[0];
  filters: any = {
    status: "",
    merchant: "",
    acquirer: "",
    trans_id: "",
    merchant_order_token: "",
    amount: "",
    customer_mobile: "",
    transaction_id: "",
    order_id: "",
    phone: ""
  };
  filtermodel: any = {
    model: "payout_order",
    filters: {},
    sortby: "createdAt",
    page: 0,
    pagesize: 10,
    sortdirection: -1,
    fields: [],
    csv: "",
  };

  showCustomDatePicker = false;
  customDate = "";
  showMoreFields = false;

  filterdata(resetPage = true) {
    const apiUrl = `${this.API_URL}/base/filter`;

    if (resetPage) {
      this.resetPagination();
    }

    this.filtermodel.page = this.currentPage - 1;
    this.filtermodel.pagesize = this.pageSize;

    this.applyDateFilters();
    this.applyAdditionalFilters();

    if (resetPage) {
      this.fetchAllFilteredDataForStatusCards();
    }

    this.isLoading = true;
    this.ApiService.post(apiUrl, this.filtermodel).subscribe( // NOSONAR
      (res: any) => {
        this.handleFilterResponse(res);
      },
      (err) => {
        console.error("Error loading table data:", err);
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    );
  }

  private applyDateFilters(): void {
    const isDateFilter = ["today", "yesterday", "last7days", "thismonth", "lastmonth", "custom"].includes(this.selectedDate);

    if (isDateFilter) {
      this.filtermodel.filters = this.getDateFilterConfig();
    } else {
      this.filtermodel.filters = {};
    }
  }

  private getDateFilterConfig(): any {
    const dateFilters: { [key: string]: () => any } = {
      today: () => ({
        createdAt: {
          $gte: new Date().toISOString().split('T')[0],
        },
      }),
      yesterday: () => {
        const yesterday = new Date();
        yesterday.setDate(yesterday.getDate() - 1);
        const yesterdayStart = new Date(yesterday.getFullYear(), yesterday.getMonth(), yesterday.getDate());
        const yesterdayEnd = new Date(yesterday.getFullYear(), yesterday.getMonth(), yesterday.getDate(), 23, 59, 59);
        return {
          createdAt: {
            $gte: yesterdayStart.toISOString().split('T')[0],
            $lte: yesterdayEnd.toISOString().split('T')[0],
          },
        };
      },
      last7days: () => {
        const today = new Date();
        const sevenDaysAgo = new Date();
        sevenDaysAgo.setDate(today.getDate() - 7);
        return {
          createdAt: {
            $gte: sevenDaysAgo.toISOString().split('T')[0],
            $lte: today.toISOString().split('T')[0],
          },
        };
      },
      thismonth: () => {
        const today = new Date();
        const startOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);
        return {
          createdAt: {
            $gte: startOfMonth.toISOString().split('T')[0],
            $lte: today.toISOString().split('T')[0],
          },
        };
      },
      lastmonth: () => {
        const today = new Date();
        const lastMonth = new Date(today.getFullYear(), today.getMonth() - 1, 1);
        const lastMonthEnd = new Date(today.getFullYear(), today.getMonth(), 0);
        return {
          createdAt: {
            $gte: lastMonth.toISOString().split('T')[0],
            $lte: lastMonthEnd.toISOString().split('T')[0],
          },
        };
      },
      custom: () => ({
        createdAt: {
          $gte: this.startDate,
          $lte: this.endDate,
        },
      }),
    };

    return dateFilters[this.selectedDate]?.() || {};
  }

  private applyAdditionalFilters(): void {
    if (this.filters.status) {
      this.filtermodel.filters["status"] = this.filters.status;
    }
    if (this.filters.merchant) {
      this.filtermodel.filters["merchant.name"] = this.filters.merchant;
    }
    if (this.filters.acquirer) {
      this.filtermodel.filters["acquirer_name"] = this.filters.acquirer;
    }
    if (this.filters.trans_id) {
      this.filtermodel.filters["trans_id"] = this.filters.trans_id;
    }
    if (this.filters.merchant_order_token || this.filters.order_id) {
      const orderValue = this.filters.order_id || this.filters.merchant_order_token;
      this.filtermodel.filters["merchant_order_token"] = orderValue;
    }
    if (this.filters.amount) {
      this.applyAmountFilter();
    }
    if (this.filters.customer_mobile) {
      this.filtermodel.filters["phonenumber"] = this.filters.customer_mobile;
    }
    if (this.filters.phone) {
      this.filtermodel.filters["phonenumber"] = this.filters.phone;
    }
    if (this.filters.transaction_id) {
      this.filtermodel.filters["transaction_id"] = this.filters.transaction_id;
    }
  }

  private applyAmountFilter(): void {
    if (/^-?\d+(\.\d+)?$/.test(this.filters.amount.trim())) {
      const amount = parseFloat(this.filters.amount);
      if (!isNaN(amount) && isFinite(amount)) {
        this.filtermodel.filters["amount"] = amount * 100;
      } else {
        delete this.filtermodel.filters["amount"];
      }
    } else {
      delete this.filtermodel.filters["amount"];
    }
  }

  private handleFilterResponse(res: any): void {
    this.isLoading = false;
    this.items = (res.data["items"] || []).map((item: any) => ({
      id: item.id || item._id || item.trans_id,
      transaction_id: item.trans_id,
      order_id: item.merchant_order_token,
      customer_mobile: item.phonenumber,
      initiated_on: item.createdAt,
      merchant_name: item.merchant?.name || "",
      acquirer_name: item.acquirer_name,
      currency: item.curr_code,
      amount: (item.amount / 100).toLocaleString(),
      status: item.status,
    }));

    this.updateTotalRecords(res);
    this.cdr.detectChanges();
  }

  private updateTotalRecords(res: any): void {
    const apiTotal = res.total || res.data?.total || res.totalRecords || res.data?.totalRecords || 0;

    if (apiTotal > 0) {
      this.totalRecords = apiTotal;
    } else {
      if (this.items.length === this.pageSize) { // NOSONAR
        const estimatedMinimum = this.currentPage * this.pageSize;
        this.totalRecords = Math.max(this.totalRecords, estimatedMinimum + this.pageSize);
      } else if (this.items.length < this.pageSize) {
        this.totalRecords = ((this.currentPage - 1) * this.pageSize) + this.items.length;
      }
    }
  }

  onCustomDateApply() {
    this.selectedDate = "custom";
    this.filterdata(true); // This will refresh both table and status cards
  }

  selectionChange(event: any) { } // NOSONAR

  resetFilters() {
    // Use the same reset logic
    this.resetToDefaultState();

    // Also clear VMS Filters dropdown/date selections in the UI
    this.vmsFilters()?.resetFilters();

    // Fallback: force re-render of filters to guarantee UI reset
    const currentFilterList = [...this.filterList];
    this.filterList = [];
    this.cdr.detectChanges();
    setTimeout(() => {
      this.filterList = currentFilterList;
      this.cdr.detectChanges();
    }, 0);

    this.filterdata(true);
  }

  selectedRuleId: number | null = null;
  selectedRuleData: any = null;

  isEditModalOpen = false;

  onEditRule(event: any): void {
    this.selectedRuleId = event.row.id as number;
    this.selectedRuleData = event.row;
    this.isEditModalOpen = true;

    this.fetchCompleteTransactionData(event.row.id);
  }//actionClicked is an output function

  fetchCompleteTransactionData(id: string): void {
    const endpoint = `${this.API_URL}/base/find/data/byid`;
    const body = { id, model: "order_model" };

    this.ApiService.post(endpoint, body).subscribe({
      next: (response: any) => {
        // Update with complete data from API
        this.selectedRuleData = response.data || response;
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error("Error fetching complete transaction data:", err);
        // Keep using row data as fallback
      }
    });
  }


  onCloseModal(): void {
    this.isEditModalOpen = false;
    this.selectedRuleData = null;
    this.selectedRuleId = null;
  }


  // Method to get count for each status
  getStatusCount(statusCode: string): number {
    if (!this.allFilteredItems || this.allFilteredItems.length === 0) {
      return 0;
    }
    return this.allFilteredItems.filter(item => item.status === statusCode).length;
  }

  // Method to get total amount for each status
  getStatusAmount(statusCode: string): number {
    if (!this.allFilteredItems || this.allFilteredItems.length === 0) {
      return 0;
    }
    return this.allFilteredItems
      .filter(item => item.status === statusCode)
      .reduce((total, item) => {
        // Remove commas and convert to number
        const amount = typeof item.amount === 'string' ?
          parseFloat(item.amount.replace(/,/g, '')) : item.amount;
        return total + (isNaN(amount) ? 0 : amount);
      }, 0);
  }

  // Get all status cards data
  getStatusCards() {
    return this.statusMapping.map(status => ({
      abbreviation: status.code,
      desc: status.displayName,
      count: this.getStatusCount(status.code),
      amount: this.getStatusAmount(status.code)
    }));
  }

  // Method to fetch ALL filtered data for status cards (without pagination)
  fetchAllFilteredDataForStatusCards() {
    const apiUrl = `${this.API_URL}/base/filter`;

    // Create a copy of filter model but fetch ALL records (no pagination limit)
    const allDataModel = {
      ...this.filtermodel,
      page: 0,
      pagesize: 999999, // Large number to get all records
    };

    this.ApiService.post(apiUrl, allDataModel).subscribe({
      next: (res: any) => {
        // Store all filtered items for status card calculations
        this.allFilteredItems = (res.data["items"] || []).map((item: any) => ({
          id: item.id || item._id || item.trans_id,
          transaction_id: item.trans_id,
          order_id: item.merchant_order_token,
          customer_mobile: item.phonenumber,
          initiated_on: item.createdAt,
          merchant_name: item.merchant?.name || "",
          acquirer_name: item.acquirer_name,
          currency: item.curr_code,
          amount: (item.amount / 100).toLocaleString(),
          status: item.status,
        }));
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error("Error fetching all filtered data for status cards:", err);
      }
    });
  }

  // Add a new method to reset to default state
  private resetToDefaultState(): void {
    // Reset filters
    this.filters = {
      status: "",
      merchant: "",
      acquirer: "",
      trans_id: "",
      merchant_order_token: "",
      amount: "",
      customer_mobile: "",
      transaction_id: "",
      order_id: "",
      phone: ""
    };

    // Reset date filters to today
    this.selectedDate = "today";
    this.startDate = new Date().toISOString().split('T')[0];
    this.endDate = new Date().toISOString().split('T')[0];

    // Reset pagination
    this.currentPage = 1;
    this.totalRecords = 0;

    // Clear previous data
    this.items = [];
    this.allFilteredItems = [];

    // Reset modal states
    this.showCustomDatePicker = false;
    this.showMoreFields = false;
    this.isSearchPopupOpen = false;
    this.cdr.detectChanges();
  }
}