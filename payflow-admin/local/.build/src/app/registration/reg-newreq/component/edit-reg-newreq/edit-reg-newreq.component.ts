import { Component, OnInit, OnDestroy, OnChanges, SimpleChanges, inject, ChangeDetectorRef, input, output } from '@angular/core';

import { FormGroup,  ReactiveFormsModule } from '@angular/forms';
import { ApiService } from '../../../../shared/services/api.service';
import { environment } from '../../../../../environments/environment';
import { VmsButtonComponent } from '../../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsCardComponent } from '../../../../shared/components/layout-components/vms-card/vms-card.component';
import { VmsTabsComponent } from '../../../../shared/components/layout-components/vms-tabs/vms-tabs.component';
import { ProfileComponent } from '../profile/profile.component';
import { DocumentsVerificationComponent } from '../documents-verification/documents-verification.component';
import { BankAccountComponent } from '../bank-account/bank-account.component';
import { GstDetailsComponent } from '../gst-details/gst-details.component';
import { AboutCompanyComponent } from '../about-company/about-company.component';
import { ContactDetailsComponent } from '../contact-details/contact-details.component';
import { VmsSpinnerComponent } from '../../../../shared/components/ui-components/vms-spinner/vms-spinner.component';
import { VmsToastComponent } from '../../../../shared/components/notification-components/vms-toast/vms-toast.component';

@Component({
  selector: 'app-edit-reg-newreq',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    VmsButtonComponent,
    VmsCardComponent,
    VmsTabsComponent,
    ProfileComponent,
    DocumentsVerificationComponent,
    BankAccountComponent,
    GstDetailsComponent,
    AboutCompanyComponent,
    ContactDetailsComponent,
    VmsSpinnerComponent,
    VmsToastComponent
],
  templateUrl: './edit-reg-newreq.component.html',
  styleUrl: './edit-reg-newreq.component.scss'
})
export class EditRegNewreqComponent implements OnInit, OnChanges, OnDestroy {
  readonly registrationData = input<any>(null);
  readonly isLoading = input(false);
  readonly onCancel = output<void>(); //NOSONAR
  readonly dataChange = output<any>(); //NOSONAR

  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);

  editForm!: FormGroup;
  activeTabIndex = 0;
  detailedRegistrationData: any = null;
  isLoadingDetails = false;
  private currentRequestId: string | null = null;

  // Toast properties
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  tabsList = [
    { label: 'Profile' },
    { label: 'Document Verification' },
    { label: 'Bank Account' },
    { label: 'GST Details' },
    { label: 'About Your Company' },
    { label: 'Contact Person Details' }
  ];

  ngOnInit(): void {
    this.resetComponent();
    const registrationData = this.registrationData();
    if (registrationData) {
      this.loadRegistrationDetails(registrationData._id);
    }
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['registrationData']) {
      const newData = changes['registrationData'].currentValue;
      const previousData = changes['registrationData'].previousValue;

      // Reset component state when registration data changes
      if (newData && (!previousData || newData._id !== previousData._id)) {
        this.resetComponent();
        this.loadRegistrationDetails(newData._id);
      }
    }
  }
  ngOnDestroy(): void {
    this.resetComponent();
  }

  private resetComponent(): void {
    this.detailedRegistrationData = null;
    this.isLoadingDetails = false;
    this.activeTabIndex = 0;
    this.currentRequestId = null;
    this.cdr.detectChanges();
  }

  private loadRegistrationDetails(id: string): void {
    this.isLoadingDetails = true;

    const fields = [
      "status",
      "fname",
      "lname",
      "name",
      "phone",
      'phone_number',
      "email",
      "email_id",
      "company_name",
      "company_website",
      "approver_status",
      "kyc_documents.code",
      "kyc_documents.name",
      "kyc_documents.desc",
      "business_type",
      "business_category",
      "website",
      "address",
      "city",
      "state",
      "country",
      "area_code",
      "monthly_transactions",
      "employees",
      "current_gatewaye",
      "isstartup",
      "bank_acc_number",
      "bank_acc_holder_name",
      "bank_ifsc",
      "gst_number",
      "pan_card",
      "pan_card_holder",
      "contacts"
    ];

    const requestBody = {
      id: id,
      model: "merchant_registration",
      fields: fields
    };

    this.apiService.post(`${environment.apiUrl}/base/find/data/byid`, requestBody)
      .subscribe({
        next: (response: any) => {
          if (response) {
            this.detailedRegistrationData = {
              ...response,
              id: response._id,
              email: response.email || response.email_id || '',
              phone: response.phone || response.phone_number || ''
            };
            this.initializeForm();
          }
          this.isLoadingDetails = false;
          this.cdr.detectChanges();
        },
        error: (error) => {
          console.error('Error loading registration details:', error);
          this.showErrorToast('Failed to load registration details. Please try again.');
          this.isLoadingDetails = false;
          this.cdr.detectChanges();
        }
      });
  }

  private initializeForm(): void {
    // Initialize form with registration data if available
    if (this.detailedRegistrationData) {
      // Form initialization logic here
    }
  }

  cancel(): void {
    // Emit cancel event
    // TODO: The 'emit' function requires a mandatory void argument
    this.onCancel.emit();
  }
  get currentRegistrationData() {
    return this.detailedRegistrationData || this.registrationData();
  }

  get isDataLoading() {
    return this.isLoading() || this.isLoadingDetails;
  }

  // Toast methods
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
  }
}

