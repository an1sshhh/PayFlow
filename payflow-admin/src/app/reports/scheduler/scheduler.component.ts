import {
  ChangeDetectorRef,
  Component,
  ElementRef,
  OnInit,
  OnDestroy,
  inject
} from '@angular/core';

import { FormsModule } from '@angular/forms';
import { catchError, first, takeUntil } from 'rxjs/operators';
import { of, Observable, Subject } from 'rxjs';

// VMS Components
import { VmsButtonComponent } from '../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsCardComponent } from '../../shared/components/layout-components/vms-card/vms-card.component';
import { VmsSelectComponent, VmsSelectOption } from '../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsInputComponent } from '../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsPaginationComponent } from '../../shared/components/navigation-components/vms-pagination/vms-pagination.component';

// Local Components
import { ViewSchedulerModalComponent } from './components/view-scheduler-modal/view-scheduler-modal.component';
import { ViewLogsComponent } from './components/view-logs/view-logs.component';
import { InstantComponent } from './components/instant/instant.component';
import { LogsComponent } from './components/logs/logs.component';

// Services
import { ApiService } from '../../shared/services/api.service';
import { AuthService } from '../../shared/services/auth.service';
import { environment } from '../../../environments/environment';
import { SimpleAccessService } from '../../shared/services/simpleaccess.service';
import { VmsSpinnerComponent } from '../../shared/components/ui-components/vms-spinner/vms-spinner.component';
import { VmsToastComponent } from '../../shared/components/notification-components/vms-toast/vms-toast.component';

// Interfaces
interface SchedulerItem {
  merchant: string;
  email: string;
  status: string;
  id: string;
}

interface MerchantOption {
  id: string;
  name: string;
}

interface UserModel {
  id?: string;
  name?: string;
  email?: string;
  role?: string;
}

@Component({
  selector: 'app-scheduler',
  standalone: true,
  imports: [
    FormsModule,
    VmsButtonComponent,
    VmsCardComponent,
    VmsSelectComponent,
    VmsInputComponent,
    VmsPaginationComponent,
    ViewSchedulerModalComponent,
    ViewLogsComponent,
    InstantComponent,
    LogsComponent,
    VmsSpinnerComponent,
    VmsToastComponent
],
  templateUrl: './scheduler.component.html',
  styleUrl: './scheduler.component.scss'
})
export class SchedulerComponent implements OnInit, OnDestroy {
  private readonly destroy$ = new Subject<void>();
  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly el = inject(ElementRef);
  private readonly auth = inject(AuthService);

  // API URL
  API_URL = environment.apiUrl;

  // pagination state
  paginator = {
    page: 1,
    pageSize: 10,
    total: 0
  };

  // data
  originalItems: SchedulerItem[] = [];   // full list (unfiltered)
  items: SchedulerItem[] = [];           // current page, after filters
  merchants: MerchantOption[] = [];      // for dropdown
  isLoading = true;

  // user & auth
  user$: Observable<UserModel> | undefined;
  user: UserModel | undefined;
  manage = false;

  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  // filters
  searchQuery: string = '';
  selectedMerchantId: string = '';
  selectedMerchant: string = '';

  // Modal state
  showEditModal = false;
  isEditMode = false; // Track whether we're editing or adding new
  editingSchedulerId: string | undefined;
  editingSchedulerData: any;

  // Other modal states
  showViewLogsModal = false;
  showInstantModal = false;
  showLogsModal = false;
  viewLogsSchedulerId: string | undefined;
  viewLogsMerchantName: string | undefined;
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;

  ngOnInit(): void {
    this.loadMerchantsList();
    this.roleAccess();

    // Handle user authentication
    const currentUser = this.auth.getCurrentUser();
    if (currentUser) {
      this.user = currentUser as UserModel;

    }
    this.simpleAccessService.getData("Reports", "Scheduler").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
    })
  }

  // Handle modal close
  onEditModalClose(): void {
    this.showEditModal = false;
    this.isEditMode = false;
    this.editingSchedulerId = undefined;
    this.editingSchedulerData = null;

    // Force change detection and reset DOM state
    this.cdr.detectChanges();

    // Additional timeout to ensure proper cleanup
    setTimeout(() => {
      this.cdr.detectChanges();
    }, 50);
  }

  // Handle modal save
  onEditModalSave(event: any): void {
    this.showEditModal = false;
    this.isEditMode = false;
    this.editingSchedulerId = undefined;
    this.editingSchedulerData = null;

    if (event.status) {
      this.showSuccessToast(event.message);
    } else {
      this.showErrorToast(event.message);
    }
    // Force change detection
    this.cdr.detectChanges();

    // Refresh the list after a short delay
    setTimeout(() => {
      this.loadMerchantsList();
      this.cdr.detectChanges();
    }, 100);
  }

  // Handle view logs modal close
  onViewLogsModalClose(): void {
    this.showViewLogsModal = false;
    this.viewLogsSchedulerId = undefined;
    this.viewLogsMerchantName = undefined;

    // Force change detection and reset DOM state
    this.cdr.detectChanges();

    // Additional timeout to ensure proper cleanup
    setTimeout(() => {
      this.cdr.detectChanges();
    }, 50);
  }

  // Handle instant modal close
  onInstantModalClose(): void {
    this.showInstantModal = false;

    // Force change detection and reset DOM state
    this.cdr.detectChanges();

    // Additional timeout to ensure proper cleanup
    setTimeout(() => {
      this.cdr.detectChanges();
    }, 50);
  }

  // Handle instant modal sent
  onInstantModalSent(): void { // NOSONAR
    this.showInstantModal = false;

    // Force change detection
    this.cdr.detectChanges();

    // Optionally refresh data or show success message
    setTimeout(() => {
      this.cdr.detectChanges();
    }, 50);
  }

  // Handle logs modal close
  onLogsModalClose(): void {
    this.showLogsModal = false;

    // Force change detection and reset DOM state
    this.cdr.detectChanges();

    // Additional timeout to ensure proper cleanup
    setTimeout(() => {
      this.cdr.detectChanges();
    }, 50);
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  private roleAccess() {
    this.apiService.get(`${this.API_URL}/base/get/access`).pipe(
      takeUntil(this.destroy$)
    ).subscribe({
      next: (result: any) => {
        if (Array.isArray(result)) {
          result.forEach((access: any) => {
            if (access.title === 'Payouts') {
              access.submenu.forEach((tr: any) => {
                if (tr.title === 'Load Money' && tr.access.includes('Manage')) {
                  this.manage = true;
                }
              });
            }
          });
        } else {
          console.error("Unexpected result type for role access:", result);
        }
        this.cdr.detectChanges();
      },
      error: (err: any) => console.error('Error loading access:', err)
    });
  }

  // VMS Select Options
  get merchantOptions(): VmsSelectOption[] {
    return [
      { id: '', itemName: 'Select merchant' },
      ...this.merchants.map(merchant => ({
        id: merchant.id,
        itemName: merchant.name
      }))
    ];
  }

  // initial load of all configs
  loadMerchantsList() {
    this.isLoading = true;
    this.apiService.get(`${this.API_URL}/base/email-scheduler-config`).pipe(
      first(),
      catchError(() => of({ data: [] })),
      takeUntil(this.destroy$)
    ).subscribe({
      next: (response: any) => {
        this.isLoading = false;

        // prepare dropdown
        this.merchants = response.data.map((config: any) => ({
          id: config._id,
          name: config.name
        }));

        // prepare full item list
        const allItems = response.data.map((config: any) => ({
          merchant: config.name,
          email: config.email_ids.length ? config.email_ids.join(', ') : 'N/A',
          status: config.status,
          id: config._id
        }));

        this.originalItems = allItems;
        this.paginator.total = this.originalItems.length;
        this.paginator.page = 1;
        this.applyFilters();
      },
      error: (error: any) => {
        console.error('Error loading merchant configs:', error);
        this.isLoading = false;
      }
    });
  }

  // apply search & pagination
  private applyFilters(): void {
    // start from full list
    let filtered = this.originalItems;

    // if merchant dropdown selected, filter by exact id
    if (this.selectedMerchantId) {
      filtered = filtered.filter(item => item.id === this.selectedMerchantId);
    }

    // if search query present, filter by merchant name substring (case-insensitive)
    if (this.searchQuery.trim()) {
      const q = this.searchQuery.trim().toLowerCase();
      filtered = filtered.filter(item =>
        item.merchant.toLowerCase().includes(q)
      );
    }

    // update total count
    this.paginator.total = filtered.length;

    // ensure current page is within bounds
    const totalPages = Math.ceil(filtered.length / this.paginator.pageSize) || 1;
    if (this.paginator.page > totalPages) {
      this.paginator.page = totalPages;
    }

    // slice for current page
    const start = (this.paginator.page - 1) * this.paginator.pageSize;
    this.items = filtered.slice(start, start + this.paginator.pageSize);

    this.cdr.detectChanges();
  }

  // called on each keystroke in search input
  onSearchQueryChange(query: string): void {
    this.searchQuery = query;
    this.paginator.page = 1;
    this.applyFilters();
  }

  // called when merchant dropdown changes
  onMerchantSelect(event: any): void {
    this.selectedMerchant = event?.itemName || '';
    this.selectedMerchantId = event?.id || '';
    if (!this.selectedMerchantId) {
      this.loadMerchantsList();
      return;
    }

    // otherwise, fetch single config and treat as originalItems
    this.apiService.get(`${this.API_URL}/base/email-scheduler-config/${this.selectedMerchantId}`).pipe(
      first(),
      catchError(() => of(null)),
      takeUntil(this.destroy$)
    ).subscribe({
      next: (response: any) => {
        if (response?.data) {
          this.originalItems = [{
            merchant: response.data.name,
            email: response.data.email_ids.length ? response.data.email_ids.join(', ') : 'N/A',
            status: response.data.status,
            id: response.data._id
          }];
        } else {
          this.originalItems = [];
        }
        this.paginator.page = 1;
        this.applyFilters();
      },
      error: (error: any) => {
        console.error('Error loading config by ID:', error);
        this.originalItems = [];
        this.applyFilters();
      }
    });
  }

  // pagination event
  onPaginate(event: { page: number; pageSize: number }): void {
    this.paginator.page = event.page;
    this.paginator.pageSize = event.pageSize;
    this.applyFilters();
  }

  // open edit modal
  edit(id: string): void {
    // Force close any existing modal first
    this.showEditModal = false;
    this.isEditMode = false;
    this.editingSchedulerId = undefined;
    this.editingSchedulerData = null;

    // Force change detection to ensure modal is closed
    this.cdr.detectChanges();

    // Use setTimeout to ensure DOM updates before opening modal
    setTimeout(() => {
      this.apiService.get(`${this.API_URL}/base/email-scheduler-config/${id}`).pipe(
        first(),
        catchError(() => of(null)),
        takeUntil(this.destroy$)
      ).subscribe({
        next: (response: any) => {
          if (response?.data) {
            this.isEditMode = true; // Set to edit mode
            this.editingSchedulerId = id;
            this.editingSchedulerData = response.data;
            this.showEditModal = true;
            this.cdr.detectChanges();
          }
        },
        error: (error: any) => {
          console.error('Error loading config for edit:', error);
        }
      });
    }, 150);
  }

  delete(id: string): void {
    if (!confirm('Are you sure you want to delete this scheduler configuration?')) {
      return;
    }

    this.apiService.delete(`${this.API_URL}/base/email-scheduler-config/${id}`).pipe(
      first(),
      catchError((error) => {
        console.error('Error deleting scheduler:', error);
        this.showErrorToast('Failed to delete scheduler');
        return of(null);
      }),
      takeUntil(this.destroy$)
    ).subscribe({
      next: (response: any) => {
        if (response) {
          console.log("delete response", response);
          this.showSuccessToast('Scheduler deleted successfully');
          this.loadMerchantsList();
        }
      },
      error: (error: any) => {
        console.error('Error deleting scheduler:', error);
      }
    });
  }

  // open audit logs modal
  audit(id: string): void {
    // Force close any existing modal first
    this.showViewLogsModal = false;
    this.viewLogsSchedulerId = undefined;
    this.viewLogsMerchantName = undefined;

    // Force change detection to ensure modal is closed
    this.cdr.detectChanges();

    // Use setTimeout to ensure DOM updates before opening modal
    setTimeout(() => {
      this.apiService.get(`${this.API_URL}/base/email-scheduler-config/${id}`).pipe(
        first(),
        catchError(() => of(null)),
        takeUntil(this.destroy$)
      ).subscribe({
        next: (response: any) => {
          if (response?.data) {
            this.viewLogsSchedulerId = id;
            this.viewLogsMerchantName = response.data.name;
            this.showViewLogsModal = true;
            this.cdr.detectChanges();
          }
        },
        error: (error: any) => {
          console.error('Error loading config for audit:', error);
        }
      });
    }, 150);
  }

  // add new scheduler
  addScheduler(): void {
    // Force close any existing modal first
    this.showEditModal = false;
    this.isEditMode = false;
    this.editingSchedulerId = undefined;
    this.editingSchedulerData = null;

    // Force change detection to ensure modal is closed
    this.cdr.detectChanges();

    // Use setTimeout to ensure DOM updates before opening modal
    setTimeout(() => {
      // For new scheduler, we don't need to load existing data
      this.isEditMode = false; // Set to add mode
      this.editingSchedulerId = undefined; // undefined for new scheduler
      this.editingSchedulerData = null; // null for new scheduler
      this.showEditModal = true;
      this.cdr.detectChanges();
    }, 150);
  }

  // reset everything
  reset_filters(): void {
    this.searchQuery = '';
    this.selectedMerchantId = '';
    this.selectedMerchant = '';
    this.loadMerchantsList();
  }

  openInstantModal(): void {
    // Force close any existing modal first
    this.showInstantModal = false;
    this.cdr.detectChanges();

    // Use setTimeout to ensure proper state reset
    setTimeout(() => {
      this.showInstantModal = true;
      this.cdr.detectChanges();
    }, 50);
  }

  openLogsModal(): void {
    // Force close any existing modal first
    this.showLogsModal = false;
    this.cdr.detectChanges();

    // Use setTimeout to ensure proper state reset
    setTimeout(() => {
      this.showLogsModal = true;
      this.cdr.detectChanges();
    }, 50);
  }

  // Helper methods for template
  truncateText(text: string, maxLength: number): string {
    return text.length > maxLength ? text.slice(0, maxLength) + '...' : text;
  }

  getEmailPreview(email: string): string {
    const emails = email.split(', ');
    return emails[0] + (emails.length > 1 ? '...' : '');
  }

  private showSuccessToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'success';
    this.showToast = true;
    this.cdr.detectChanges();
  }

  private showErrorToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'error';
    this.showToast = true;
    this.cdr.detectChanges();
  }

  private showInfoToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'info';
    this.showToast = true;
    this.cdr.detectChanges();
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }
}
