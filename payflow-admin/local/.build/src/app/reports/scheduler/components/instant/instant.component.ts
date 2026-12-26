import {
  Component,
  OnInit,
  OnDestroy,
  inject,
  ChangeDetectorRef,
  input,
  output
} from '@angular/core';

import { FormsModule } from '@angular/forms';
import { Subject, takeUntil, first, catchError, of } from 'rxjs';

// VMS Components
import { VmsModalComponent } from '../../../../shared/components/layout-components/vms-modal/vms-modal.component';
import { VmsButtonComponent } from '../../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsInputComponent } from '../../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsCheckboxComponent } from '../../../../shared/components/forms-components/vms-checkbox/vms-checkbox.component';
import { VmsFieldGroupComponent } from '../../../../shared/components/forms-components/vms-field-group/vms-field-group.component';
import { VmsSelectComponent, VmsSelectOption } from '../../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsDatePickerComponent } from '../../../../shared/components/forms-components/vms-date-picker/vms-date-picker.component';
import { VmsToastComponent } from '../../../../shared/components/notification-components/vms-toast/vms-toast.component';

// Services
import { ApiService } from '../../../../shared/services/api.service';
import { environment } from '../../../../../environments/environment';


interface Merchant {
  _id: string;
  name: string;
  mid?: string;
}

interface DocumentFormat {
  csv: boolean;
  pdf: boolean;
}

interface SchedulerData {
  email_ids?: string[] | string;
}

interface ApiResponse {
  data?: {
    items?: Merchant[];
  };
  items?: Merchant[];
}

@Component({
  selector: 'app-instant',
  standalone: true,
  imports: [
    FormsModule,
    VmsModalComponent,
    VmsButtonComponent,
    VmsInputComponent,
    VmsCheckboxComponent,
    VmsFieldGroupComponent,
    VmsSelectComponent,
    VmsDatePickerComponent,
    VmsToastComponent
],
  templateUrl: './instant.component.html',
  styleUrl: './instant.component.scss'
})
export class InstantComponent implements OnInit, OnDestroy {
  private readonly destroy$ = new Subject<void>();
  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);

  // API URL
  API_URL = environment.apiUrl;

  // Input/Output properties
  public readonly schedulerData = input<SchedulerData>();
  readonly modalClose = output<void>();
  readonly emailSent = output<unknown>();

  // Modal state
  isModalOpen = true;

  // Data properties
  merchant: Merchant[] = [];
  merchantOptions: VmsSelectOption[] = [];
  acquirerOptions: VmsSelectOption[] = [];
  selectedAcquirers: any[] = [];
  selectedMerchants: any[] = [];
  emailIdsInput: string = '';
  fromDate: Date | null = null;
  tillDate: Date | null = null;
  docFormat: DocumentFormat = { csv: false, pdf: false };
  // reportCombined = false;
  // reportSeperate = false;
  // reportSummary = false;
  acquirer: any[] = [];
  reportType: string = '';
  // UI state
  isSending = false;
  error = '';
  success = '';
  maxTillDate: Date | null = null;
  minTillDate: Date | null = null;
  maxFromDate: Date | null = null;

  // Toast state
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

   get reportOptions(): VmsSelectOption[] {  
    return [
      { id: 'Daily_Merchant_Report', itemName: 'Daily Merchant Report' },
      { id: 'Monthly_Merchant_Report', itemName: 'Monthly Merchant Report' },
      { id:'Day_Month_Report',itemName:'Day Month Report'},
      { id: 'Summary_Report', itemName: 'Summary Report' },
      { id:'Funnel_Report',itemName:'Funnel Report'}
    ];
  }

  ngOnInit(): void {
    // Set date limits
    const now = new Date();
    this.maxTillDate = now;
    this.maxFromDate = now;

    // Pre-populate from schedulerData if provided
    const schedulerData = this.schedulerData();
    if (schedulerData?.email_ids) {
      this.emailIdsInput = Array.isArray(schedulerData.email_ids)
        ? schedulerData.email_ids.join(', ')
        : schedulerData.email_ids;
    }

    // Load merchants
    this.loadMerchants();
    this.loadAcquirers();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  loadAcquirers(): void {
    
    this.apiService.post(`${this.API_URL}/base/list`, {
      model: 'acquirer',
      fields: ['code', 'name']
    }).subscribe({
      next: (response: any) => {
       this.acquirer = response.data?.items || response.items || [];
        // Transform acquirers to VmsSelectOption format
        this.acquirerOptions = this.acquirer.map(aqer => ({
          id: aqer._id,
          itemName: aqer.name
        }));
        this.cdr.detectChanges();
      },
      error: (err) => console.error('Error loading acquirers:', err)
    });
  }

  // Load merchants from API
  loadMerchants(): void {
    const merchantFilter = {
      model: 'merchant',
      fields: ['mid', 'name']
    };

    this.apiService.post(`${this.API_URL}/base/list`, merchantFilter)
      .pipe(
        first(),
        catchError(err => {
          console.error('Error loading merchants:', err);
          this.error = 'Failed to load merchants';
          this.cdr.detectChanges();
          return of({ data: { items: [] } });
        }),
        takeUntil(this.destroy$)
      )
      .subscribe((response: any) => {
        this.merchant = response.data?.items || response.items || [];
        // Transform merchants to VmsSelectOption format
        this.merchantOptions = this.merchant.map(merch => ({
          id: merch._id,
          itemName: merch.name
        }));
        this.cdr.detectChanges();
      });
  }

  // Date change handlers
  onFromDateChange(value: any): void {
    // The date picker emits a Date object
    this.fromDate = value instanceof Date ? value : null;
    if (this.fromDate) {
      this.minTillDate = this.fromDate;
      // If till date is before from date, reset it
      if (this.tillDate && this.tillDate < this.fromDate) {
        this.tillDate = null;
      }
    } else {
      this.minTillDate = null;
    }
    this.cdr.detectChanges();
  }

    onReportTypeChange($event:any){
    console.log("change:",$event);
    const reportTypeId = typeof $event === 'string' ? $event : $event?.id as string;
    this.reportType = reportTypeId;
    console.log("report type:",this.reportType);
  }

  onTillDateChange(value: any): void {
    // The date picker emits a Date object
    this.tillDate = value instanceof Date ? value : null;
    this.cdr.detectChanges();
  }

  // Merchant selection handler
  onMerchantSelectionChange(selected: any[]): void {
    this.selectedMerchants = selected;
  }

  onAcquirerSelectionChange(selected: any[]): void {
    this.selectedAcquirers = selected;
  }

  // Form validation
  get isFormValid(): boolean {
    return !!(
      this.fromDate &&
      this.tillDate &&
      (this.selectedMerchants.length > 0 || this.selectedAcquirers.length > 0) &&
      this.emailIdsInput.trim() &&
      (this.docFormat.csv)
    );
  }

  // Modal handlers
  onModalClose(): void {
    this.isModalOpen = false;
    // TODO: The 'emit' function requires a mandatory void argument
    this.modalClose.emit();
  }

  onCancel(): void {
    this.isModalOpen = false;
    // TODO: The 'emit' function requires a mandatory void argument
    this.modalClose.emit();
  }

  // Send email
  sendEmail(): void {
    // Clear previous messages
    this.error = '';
    this.success = '';

    // Validation
    if (!this.fromDate || !this.tillDate) {
      this.error = 'Please provide both From and Till dates.';
      this.cdr.detectChanges();
      return;
    }
    if (!this.selectedMerchants.length && !this.selectedAcquirers.length) {
      this.error = 'Please select at least one Merchant or Acquirer.';
      this.cdr.detectChanges();
      return;
    }
    if (!this.emailIdsInput.trim()) { 
      this.error = 'Please provide at least one Email ID.';
      this.cdr.detectChanges();
      return;
    }
    if (!this.docFormat.csv && !this.docFormat.pdf) {
      this.error = 'Please select at least one document format.';
      this.cdr.detectChanges();
      return;
    }

    // Process email IDs
    const emailIds = this.emailIdsInput
      .split(',')
      .map(email => email.trim())
      .filter(email => email);

    // Build payload
    const merchantIds = this.selectedMerchants.map(m => m.id).join(',');
    const acquirerIds = this.selectedAcquirers.map(a => a.id).join(',');
    // Format dates as YYYY-MM-DD
    const formatDate = (date: Date | null): string => {
      if (!date) return '';
      const year = date.getFullYear();
      const month = String(date.getMonth() + 1).padStart(2, '0');
      const day = String(date.getDate()).padStart(2, '0');
      return `${year}-${month}-${day}`;
    };
    
    const payload = {
      merchant_id: merchantIds,
      acquirer_id: acquirerIds,
      from: formatDate(this.fromDate),
      till: formatDate(this.tillDate),
      email_ids: emailIds,
      doc_format: this.docFormat,
      report_type: this.reportType
    };

    console.log('Payload for instant email:', payload);
   
    this.isSending = true;
    this.cdr.detectChanges();

    // Make API call (assuming the endpoint exists) 
    this.apiService.post(`${this.API_URL}/base/instant-report-combined`, payload)
      .pipe(
        first(),
        catchError(err => {
          console.error('Error sending instant email:', err);
          this.error = err.error?.message || 'Error sending instant email.';
          this.isSending = false;
          this.cdr.detectChanges();
          return of(null);
        }),
        takeUntil(this.destroy$)
      )
      .subscribe((response: unknown) => {
        this.isSending = false;
        if (response) {
          this.emailSent.emit(response);
          // Show success toast
          this.toastMessage = 'Report sent successfully.';
          this.toastType = 'success';
          this.showToast = true;
          this.cdr.detectChanges();
          // Auto-close modal after success
          setTimeout(() => {
            this.onModalClose();
          }, 1000);
        } else {
          this.cdr.detectChanges();
        }
      });
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }
}
