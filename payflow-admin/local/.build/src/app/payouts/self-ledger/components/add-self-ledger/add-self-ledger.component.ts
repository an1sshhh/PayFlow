import { Component, OnInit, inject, ChangeDetectorRef, output } from '@angular/core';
import { FormBuilder, FormGroup, Validators, ReactiveFormsModule } from '@angular/forms';

import { VmsInputComponent } from '../../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsTextAreaComponent } from '../../../../shared/components/forms-components/vms-text-area/vms-text-area.component';
import { VmsSelectComponent, VmsSelectOption } from '../../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsButtonComponent } from '../../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsToastComponent } from '../../../../shared/components/notification-components/vms-toast/vms-toast.component';
import { BackendService } from '../../../../shared/services/backend.service';
import { ApiService } from '../../../../shared/services/api.service';
import { environment } from '../../../../../environments/environment';
import { first, catchError, of } from 'rxjs';
import { VmsCardComponent } from '../../../../shared/components/layout-components/vms-card/vms-card.component';
import { AuthService } from '../../../../shared/services/auth.service';

@Component({
  selector: 'app-add-self-ledger',
  imports: [
    ReactiveFormsModule,
    VmsInputComponent,
    VmsTextAreaComponent,
    VmsSelectComponent,
    VmsButtonComponent,
    VmsToastComponent,
    VmsCardComponent
],
  templateUrl: './add-self-ledger.component.html',
  styleUrl: './add-self-ledger.component.scss'
})
export class AddSelfLedgerComponent implements OnInit {
  selfLedgerForm!: FormGroup;
  isLoading = false;
  readonly close = output<void>(); //NOSONAR
  readonly saved = output<any>(); //NOSONAR

  // Toast properties - following KYC configuration pattern
  showToast = false;
  toastMessage = "";
  toastType: "success" | "error" | "warning" | "info" = "success";

  // Balance properties
  admin_balance = '0';
  isBalanceLoading = false;
  // Payment mode options for select
  paymentModeOptions: VmsSelectOption[] = [
    { id: 'neft', itemName: 'NEFT' },
    { id: 'imps', itemName: 'IMPS' },
    { id: 'upi', itemName: 'UPI' },
    { id: 'rtgs', itemName: 'RTGS' }
  ];
  API_URL = environment.apiUrl;

  private readonly backendService = inject(BackendService);
  private readonly fb = inject(FormBuilder);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly ApiService = inject(ApiService);
  private readonly authService = inject(AuthService);

  // User data - similar to old code pattern
  user: any = null;

  ngOnInit() {
    this.initializeForm();
    this.loadUserData();
    this.getProfile()
  }

  private initializeForm() {
    this.selfLedgerForm = this.fb.group({
      payment_mode: ['', [Validators.required]],
      recharge_amount: ['', [Validators.required, Validators.min(1)]],
      bank_txn_date: ['', [Validators.required]],
      note: ['']
    });
  }

  getFormError(fieldName: string): string {
    const field = this.selfLedgerForm.get(fieldName);

    if (field && field.invalid && (field.dirty || field.touched)) {
      if (field.errors?.['required']) {
        return `${this.getFieldLabel(fieldName)} is required`;
      }
      if (field.errors?.['min']) {
        return `${this.getFieldLabel(fieldName)} must be greater than 0`;
      }
    }
    return '';
  }

  private getFieldLabel(fieldName: string): string {
    const labels: { [key: string]: string } = {
      payment_mode: 'Payment Mode',
      recharge_amount: 'Amount',
      bank_txn_date: 'Transaction Date',
      note: 'Note'
    };
    return labels[fieldName] || fieldName;
  }

  isFieldInvalid(fieldName: string): boolean {
    const field = this.selfLedgerForm.get(fieldName);
    return !!(field && field.invalid && (field.dirty || field.touched)); // NOSONAR
  }

  // Toast methods - following KYC configuration pattern
  private showSuccessToast(message: string): void {
    this.showToast = false; // Reset first

    // Use setTimeout to ensure proper rendering
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = "success";
      this.showToast = true;
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 10);
  }

  private showErrorToast(message: string): void {
    this.showToast = false; // Reset first

    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = "error";
      this.showToast = true;
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 10);
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }

  onSubmit() {
    if (this.selfLedgerForm.valid) {
      this.isLoading = true;

      const formData = this.selfLedgerForm.value;

      // Validate user information
      if (!this.user?.id) {
        this.showErrorToast("User information not found. Please refresh the page and try again.");
        this.isLoading = false;
        return;
      }

      // Prepare the data structure similar to your original API call
      const self_ledger = {
        admin_id: this.user.id,
        username: this.user.user_name || '', // NOSONAR
        email: this.user.email || '', // NOSONAR
        recharge_amount: formData.recharge_amount,
        bank_txn_date: formData.bank_txn_date,
        payment_mode: formData.payment_mode,
        note: formData.note,
        payment_type: "CR"
      };



      this.backendService.create(self_ledger, "self_ledger").subscribe({
        next: (res: any) => {
          if (res?.status) {
            this.showSuccessToast("Self ledger entry created successfully!");
            this.selfLedgerForm.reset();
            // Refresh the balance after successful entry
            this.saved.emit({ status: true, message: "Self ledger entry added successfully" });
          } else {
            this.showErrorToast("Failed to create self ledger entry");
            this.saved.emit({ status: false, message: "Failed to create self ledger entry" });
          }
          this.isLoading = false;
        },
        error: (err) => {
          console.error('Error creating self ledger entry:', err);
          this.showErrorToast("Failed to create self ledger entry. Please try again.");
          this.saved.emit({ status: false, message: "Failed to create self ledger entry" });
          this.isLoading = false;
        }
      });

    } else {
      // Mark all fields as touched to show validation errors
      this.markAllFieldsAsTouched();
      this.showErrorToast("Please fill in all required fields correctly");
      this.saved.emit({ status: false, message: "Please fill in all required fields correctly" });
    }
  }

  onCancel() {
    // Reset form and close modal
    this.selfLedgerForm.reset();
    // TODO: The 'emit' function requires a mandatory void argument
    this.close.emit();
  }

  private markAllFieldsAsTouched() {
    Object.keys(this.selfLedgerForm.controls).forEach(key => {
      this.selfLedgerForm.get(key)?.markAsTouched();
    });
  }


  getProfile() {
    this.ApiService.get(this.API_URL + '/user_management/get_profile').subscribe({
      next: (res: any) => {
        const adminId = res.data?._id;
        if (adminId) {
          this.loadAdminBalance(adminId);
        }
        this.cdr.detectChanges();
        this.isLoading = false;
      },
      error: (err) => {
        console.error("Error fetching user profile:", err);
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  loadAdminBalance(adminId: string | undefined): void {
    if (adminId) {
      this.isBalanceLoading = true;
      this.ApiService.get(`${this.API_URL}/base/payment_ledger/getAdminBalance/${adminId}`).pipe(
        first(),
        catchError((error) => {
          console.error('Error loading admin balance:', error);
          this.showErrorToast('Failed to load admin balance');
          return of({ balanceAmount: '0' });
        })
      ).subscribe((data: any) => {
        this.admin_balance = data.balanceAmount || '0';   // NOSONAR
        this.isBalanceLoading = false;
        this.cdr.detectChanges();
      });
    }
  }

  formatBalance(balance: number | string): string {
    const numBalance = typeof balance === 'string' ? parseFloat(balance) : balance;
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      minimumFractionDigits: 2
    }).format(numBalance || 0);   // NOSONAR
  }

  loadUserData(): void {
    // Try to get user from AuthService first
    const authUser = this.authService.getCurrentUser();
    if (authUser) {
      this.user = {
        id: authUser.id,
        email: authUser.email,
        firstName: authUser.firstName,
        lastName: authUser.lastName,
        user_name: `${authUser.firstName} ${authUser.lastName}`.trim()
      };
    } else {
      // Fallback to localStorage (similar to your old pattern)
      this.user = {
        id: localStorage.getItem('_id') || '', // NOSONAR
        email: localStorage.getItem('email') || '', // NOSONAR
        user_name: localStorage.getItem('username') || localStorage.getItem('user_name') || '', // NOSONAR
        firstName: '',
        lastName: ''
      };
    }

    // Try to get additional user data from profile API (similar to profile component)
    this.ApiService.get(`${this.API_URL}/user_management/get_profile`).pipe(
      first(),
      catchError((error) => {
        console.warn('Could not fetch user profile, using existing data:', error);
        return of(null);
      })
    ).subscribe((profileData: any) => {
      if (profileData?.data) {
        const data = profileData.data;
        this.user = {
          ...this.user,
          id: this.user.id || data._id, // NOSONAR
          email: this.user.email || data.email, // NOSONAR
          user_name: this.user.user_name || data.name || `${data.first_name || ''} ${data.last_name || ''}`.trim(), // NOSONAR
          firstName: data.first_name || this.user.firstName, // NOSONAR
          lastName: data.last_name || this.user.lastName // NOSONAR
        };
      }
    });
  }
}

