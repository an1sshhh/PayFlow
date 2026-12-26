import { VmsTableComponent } from '../shared/components/data-components/vms-table/vms-table.component';
import { VmsPaginationComponent } from '../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { VmsButtonComponent } from '../shared/components/forms-components/vms-button/vms-button.component';
import { VmsInputComponent } from '../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent } from '../shared/components/forms-components/vms-select/vms-select.component';
import { OnInit, ChangeDetectorRef, inject, Component } from "@angular/core";

import { ApiService } from "../shared/services/api.service";
import { environment } from "../../environments/environment";
import { Subject, takeUntil } from 'rxjs';
import { SimpleAccessService } from '../shared/services/simpleaccess.service';

import { FormsModule } from "@angular/forms";
import { VmsModalComponent } from '../shared/components/layout-components/vms-modal/vms-modal.component';
import { AddResellerComponent } from './add-reseller/add-reseller.component';
import { EditResellerComponent } from './edit-reseller/edit-reseller.component';
import { VmsSpinnerComponent } from '../shared/components/ui-components/vms-spinner/vms-spinner.component';
import { VmsToastComponent } from '../shared/components/notification-components/vms-toast/vms-toast.component';

@Component({
  selector: 'app-reseller',
  imports: [VmsTableComponent, VmsPaginationComponent, VmsButtonComponent, FormsModule, VmsModalComponent, AddResellerComponent, VmsToastComponent, EditResellerComponent, VmsInputComponent, VmsSelectComponent, VmsSpinnerComponent],
  templateUrl: './reseller.component.html',
  styleUrls: ['./reseller.component.scss']
})
export class ResellerComponent implements OnInit {

  columns: any[] = [
    { key: 'rid', label: 'Reseller ID', width: '120px' },
    { key: 'name', descp_key: 'email', label: 'Reseller Name', width: '200px' },
    {
      key: 'status',
      label: 'Status',
      width: '120px',
      type: 'badge',
      badgeMapping: {
        colors: {
          'Approved': 'green',
          'Suspended': 'red',
          'Registered': 'orange',
          'Rejected': 'red'
        }
      }
    },
  ];

  items: any[] = [];
  isLoading = true;
  totalRecords = 0;
  totalPages = 0;
  currentPage = 1;
  activeTabId = 1;
  filtermodel: any = {
    "model": "reseller",
    "filters": {},
    "sortby": "updatedAt",
    "page": 0,
    "pagesize": 10,
    "sortdirection": -1,
    "fields": ["rid", "name", "contact", "status", "createdAt"]
  };
  filters = {
    rid: "",
    name: "",
    contact: "",
    status: ""
  };

  statusOptions = [
    { id: '', itemName: 'All Status' },
    { id: 'A', itemName: 'Approved' },
    { id: 'S', itemName: 'Suspended' },
    { id: 'N', itemName: 'Registered' },
    { id: 'R', itemName: 'Rejected' },
  ];

  statusMapping: { [key: string]: string } = {
    'A': 'Approved',
    'S': 'Suspended',
    'N': 'Registered',
    'R': 'Rejected'
  };
  roles: any[] = [];
  initdone = false;
  editAccess = false;

  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);

  constructor(private readonly apiService: ApiService, private readonly cd: ChangeDetectorRef) {

  }

  ngOnInit(): void {
    this.simpleAccessService.getData("Reseller Management", "Reseller List").pipe(takeUntil(this.destroy$)).subscribe(data => {
      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
    });
    this.loadData();
  }

  loadData() {
    this.apiService.post(environment.apiUrl + '/base/filter', this.filtermodel).subscribe({
      next: (res: any) => {
        if (res.status && res.data && res.pagination) {
          // Use the new API response structure
          this.items = this.transformStatusForDisplay(res.data.items);
          this.totalRecords = res.pagination.totalItems;
          this.totalPages = res.pagination.totalPages;
          this.currentPage = res.pagination.currentPage;
        } else {
          // Fallback for old API structure
          this.items = this.transformStatusForDisplay(res.data.items || []);
          this.totalRecords = res.data.total || 0;
          this.totalPages = Math.ceil(this.totalRecords / this.filtermodel.pagesize);
        }
        this.isLoading = false;
        this.initdone = true;
        this.cd.detectChanges();
      },
      error: (err) => {
        console.error('Error loading reseller data:', err);
        this.isLoading = false;
        this.cd.detectChanges();
      }
    });
  }

  paginate(event: any) {
    if (this.initdone) {
      this.isLoading = true; // Show loading during pagination
      this.filtermodel.page = event.page; // Convert to 0-based indexing for API
      this.filtermodel.pagesize = event.pageSize;
      this.currentPage = event.page;
      this.loadData();
    }
  }
  filterdata() {
    this.isLoading = true; // Show loading during filtering
    this.filtermodel.page = 0; // Reset to first page when filtering
    this.currentPage = 1;

    const filters: any = {};
    if (this.filters.status && this.filters.status.trim() !== "") {
      filters["status"] = this.filters.status.trim();
    }
    if (this.filters.rid && this.filters.rid.trim() !== "") {
      filters["rid"] = this.filters.rid.trim();
    }
    if (this.filters.name && this.filters.name.trim() !== "") {
      filters["name"] = this.filters.name.trim();
    }
    this.filtermodel.filters = filters;

    this.apiService.post(environment.apiUrl + '/base/filter', this.filtermodel).subscribe({
      next: (res: any) => {
        this.initdone = true;
        this.isLoading = false;
        if (res.status && res.data && res.pagination) {
          // Use the new API response structure
          this.items = this.transformStatusForDisplay(res.data.items);
          this.totalRecords = res.pagination.totalItems;
          this.totalPages = res.pagination.totalPages;
          this.currentPage = res.pagination.currentPage;
        } else {
          // Fallback for old API structure
          this.items = this.transformStatusForDisplay(res.data.items || []);
          this.totalRecords = res.data.total || 0;
          this.totalPages = Math.ceil(this.totalRecords / this.filtermodel.pagesize);
        }
        this.cd.detectChanges();
      },
      error: (err) => {
        console.error('Error filtering reseller data:', err);
        this.isLoading = false;
        this.cd.detectChanges();
      }
    });
  }

  resetFilters() {
    this.filters = { rid: "", name: "", contact: "", status: "" };
    this.filtermodel.filters = {};
    this.filtermodel.page = 0;
    this.currentPage = 1;
    this.isLoading = true; // Show loading during reset
    this.loadData();
  }

  getSelectedStatus() {
    return this.statusOptions.find(option => option.id === this.filters.status) || this.statusOptions[0];
  }

  onStatusChange(selectedOption: any) {
    this.filters.status = selectedOption.id;
    this.filterdata();
    this.cd.detectChanges();
  }

  transformStatusForDisplay(items: any[]): any[] {
    return items.map(item => ({
      ...item,
      status: this.statusMapping[item.status] || item.status
    }));
  }

  modalMode: 'add' | 'edit' = 'add';

  addNewReseller() {
    this.modalTitle = 'Add New Reseller';
    this.selectedRuleId = null;
    this.selectedRuleData = null;
    this.modalMode = 'add';
    this.modalKey++; // Increment key to force component reset
    this.isEditModalOpen = true;
  }



  isEditModalOpen = false;
  modalTitle = '';
  selectedRuleId: any = null;
  selectedRuleData: any = null;
  modalKey: number = 0; // Unique key to force modal reset

  onEditRule(event: any): void {
    this.selectedRuleId = event.row._id;
    this.modalTitle = 'Edit Reseller';
    this.modalMode = 'edit';
    this.isEditModalOpen = true;

    // Call API to get full reseller data by _id
    this.apiService.get(environment.apiUrl + '/reseller/reseller/byid/' + this.selectedRuleId)
      .subscribe({
        next: (res: any) => {
          if (res) {
            this.selectedRuleData = res;
          } else {
            this.selectedRuleData = { ...event.row };
          }
          this.cd.detectChanges();
        },
        error: (err) => {
          console.error('Error fetching reseller data for edit:', err);
          // fallback to row data if API fails
          this.selectedRuleData = { ...event.row };
          this.cd.detectChanges();
        }
      });
  }
  onCloseModal(success?: boolean): void {
    this.isEditModalOpen = false;
    this.selectedRuleData = null;
    this.selectedRuleId = null;
    this.modalTitle = '';
    this.modalMode = 'add';
      // Show success toast if operation was successful
  if (success) {
    this.showSuccessToast('Reseller updated successfully');
  }
    this.loadData(); // Refresh data after modal close
  }

  private showSuccessToast(message: string): void {
  this.toastMessage = message;
  this.toastType = 'success';
  this.showToast = true;
  this.cd.detectChanges();
}

onToastClosed(): void {
  this.showToast = false;
}

}

