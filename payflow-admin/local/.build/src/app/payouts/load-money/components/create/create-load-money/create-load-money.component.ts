import { Component, Input, OnInit, inject, ChangeDetectorRef, output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { VmsInputComponent } from '../../../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent } from '../../../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsTextAreaComponent } from '../../../../../shared/components/forms-components/vms-text-area/vms-text-area.component';
import { VmsDatePickerComponent } from '../../../../../shared/components/forms-components/vms-date-picker/vms-date-picker.component';
import { VmsButtonComponent } from '../../../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsToastComponent } from '../../../../../shared/components/notification-components/vms-toast/vms-toast.component';
import { ApiService } from '../../../../../shared/services/api.service';
import { environment } from '../../../../../../environments/environment';
import { of, first, catchError, tap, firstValueFrom } from 'rxjs';

interface LoadMoneyPayload {
  _id?: string;
  merchant: string;
  merchant_id: string;
  payment_mode: string;
  frequency?: string;
  week_day?: string;
  recharge_count: string;
  start_date: string;
  end_date: string;
  recharge_amount: string;
  bank_ref_no: string;
  bank_txn_date: string;
  admin_balance: string;
  note: string;
  admin_id?: string;
}

interface PaymentLedger {
  merchant: string;
  merchant_id: string;
  payment_type: string;
  amount: string;
  ballance: string;
  transaction_id: string;
  status: string;
  message: string;
  old_ballance: string;
  admin_balance: string;
  admin_id: string;
  note: string;
}

interface SelfLedger {
  admin_id: string;
  username: string;
  email: string;
  recharge_amount: string;
  recharge_count?: string;
  acc_balance: string;
  payment_type: string;
  bank_txn_date: string;
  merchant: string;
  merchant_id: string;
  redeem_amount: string;
  note: string;
}

@Component({
  selector: 'app-create-load-money',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    VmsInputComponent,
    VmsSelectComponent,
    VmsTextAreaComponent,
    VmsDatePickerComponent,
    VmsButtonComponent,
    VmsToastComponent
  ],
  templateUrl: './create-load-money.component.html',
  styleUrl: './create-load-money.component.scss'
})
export class CreateLoadMoneyComponent implements OnInit {
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() id?: string | number | null;
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() admin_balance?: string;
  readonly close = output<void>(); //NOSONAR
  readonly saved = output<void>(); //NOSONAR

  private readonly ApiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);

  API_URL = environment.apiUrl;
  isLoading = false;
  isBalanceLoading = false;
  // Store original dates when editing so we only check overlap if dates changed
  originalStartDate: string | null = null;
  originalEndDate: string | null = null;
  // Store original recharge amount when editing to compute differences
  originalAmount: number | null = null;
  check = true;
  error_recharge_amount = false;
  entered_amount: number = 0;
  maxDate = new Date();
  user: any = null;

  payout: any = {
    merchant: '',
    merchant_id: '',
    payment_mode: '',
    frequency: 'none',
    week_day: '',
    recharge_count: '',
    start_date: '',
    end_date: '',
    recharge_amount: '',
    bank_ref_no: '',
    bank_txn_date: '',
    admin_balance: '0',
    note: '',
    daily_weekly_amount: '',
    daily_weekly_count: ''
  };

  payment_ledger: PaymentLedger = {
    merchant: '',
    merchant_id: '',
    payment_type: '',
    amount: '',
    ballance: '',
    transaction_id: '',
    status: '',
    message: '',
    old_ballance: '',
    admin_balance: '',
    admin_id: '',
    note: ''
  };

  self_ledger: SelfLedger = {
    admin_id: '',
    username: '',
    email: '',
    recharge_amount: '',
    recharge_count: '',
    acc_balance: '',
    payment_type: '',
    bank_txn_date: '',
    merchant: '',
    merchant_id: '',
    redeem_amount: '',
    note: ''
  };

  merchant: any[] = [];
  merchantOptions: any[] = [];
  paymentModeOptions: any[] = [
    { id: 'IMPS', itemName: 'IMPS' },
    { id: 'NEFT', itemName: 'NEFT' },
    { id: 'RTGS', itemName: 'RTGS' },
    { id: 'UPI', itemName: 'UPI' }
  ];
  frequencyOptions: any[] = [
    { id: "NONE", itemName: "None" },
    { id: 'DAILY', itemName: 'DAILY' },
    { id: 'WEEKLY', itemName: 'WEEKLY' },
    { id: 'CUSTOM', itemName: 'CUSTOM' },

  ];

  weekOptions: any[] = [
    { id: 'MON', itemName: 'Monday' },
    { id: 'TUE', itemName: 'Tuesday' },
    { id: 'WED', itemName: 'Wednesday' },
    { id: 'THU', itemName: 'Thursday' },
    { id: 'FRI', itemName: 'Friday' },
    { id: 'SAT', itemName: 'Saturday' },
    { id: 'SUN', itemName: 'Sunday' }
  ];
  // Date range for scheduled/repeating loads
  start_date_options: any = null;
  end_date_options: any = null;
  // user: any = null; 

  validationErrors: Record<string, string> = {};

  // Toast properties - following KYC configuration pattern
  showToast = false;
  toastMessage = "";
  toastType: "success" | "error" | "warning" | "info" = "success";

  ngOnInit(): void {
    if (this.admin_balance) {
      this.payout.admin_balance = this.admin_balance;
    }
    this.loadUser();
    this.loadMerchantsList();
    this.loadPayout();
  }
  /**
   * Populate the form with an existing transaction for editing.
   * This method is invoked by the parent `LoadMoneyComponent.openEditModal`.
   */
  loadForEdit(transaction: any): void {
    if (!transaction) return;
    this.isLoading = true;
    // Map server transaction fields to the form model
    this.payout = {
      merchant: transaction.merchant_name || transaction.merchant || '',
      // ensure we pick merchant_id field (schema uses merchant_id)
      merchant_id: transaction.merchant_id || transaction.merchant || '',
      // Normalize payment mode (schema uses paymentMode)
      payment_mode: transaction.paymentMode || transaction.payment_mode || '',
      frequency: transaction.frequency || transaction.freq || '',
      week_day: transaction.weekStartDay || transaction.week_day || '',
      recharge_count: String(transaction.count ?? transaction.recharge_count ?? ''),
      start_date: transaction.startDate || transaction.start_date || '',
      end_date: transaction.endDate || transaction.end_date || '',
      recharge_amount: String(transaction.recharge_amount ?? transaction.addAmount ?? transaction.amount ?? ''),
      bank_ref_no: transaction.bank_ref_no || '',
      bank_txn_date: transaction.bank_txn_date || '',
      admin_balance: this.admin_balance || (transaction.admin_balance ?? '0'),
      note: transaction.note || '',
      daily_weekly_amount: transaction.daily_weekly_amount ?? transaction.maxAmount ?? '',
      daily_weekly_count: transaction.daily_weekly_count ?? transaction.maxTxnCount ?? ''
    };
    // Ensure id is set so save/update can use it if needed
    this.id = transaction._id || transaction.id || this.id;
    // store original start/end for edit comparisons
    const editDateRange = this.computeOriginalDateRange(this.payout.start_date, this.payout.end_date);
    this.originalStartDate = editDateRange.start;
    this.originalEndDate = editDateRange.end;
    this.isLoading = false;
    // Refresh admin balance when opening edit modal to show latest value
    this.loadUser();
    this.cdr.detectChanges();
  }

  loadPayout(): void {
    if (this.id == null || this.id === '') {
      this.isLoading = false;
      // Initialize with default values
      this.payout = {
        merchant: '',
        merchant_id: '',
        payment_mode: '',
        frequency: '',
        week_day: '',
        recharge_count: '',
        start_date: '',
        end_date: '',
        recharge_amount: '',
        bank_ref_no: '',
        bank_txn_date: '',
        admin_balance: '',
        note: ''
      };
      this.loadUser();
    } else {
      // Load existing payout for edit
      // Use server route for payout config by id (load_moneys alias)
      this.ApiService.get(`${this.API_URL}/base/load_moneys/byid/${this.id}`).pipe(
        first(),
        catchError((error) => {
          console.error('Error loading payout:', error);
          return of({});
        })
      ).subscribe((payout: any) => {
        console.log('Loaded payout data:', payout);
        const normalized = this.normalizePayoutFromServer(payout);
        this.payout = normalized;
        // store original start/end and amount for edit comparisons
        const dateRange = this.computeOriginalDateRange(this.payout.start_date, this.payout.end_date);
        this.originalStartDate = dateRange.start;
        this.originalEndDate = dateRange.end;
        this.originalAmount = this.computeOriginalAmount(normalized.recharge_amount, normalized.amount);

        this.isLoading = false;
        this.cdr.detectChanges();
      });
    }
  }

  /**
   * Normalize server payload: `weekStartDay` -> client `week_day` and normalize keys
   */
  private normalizePayoutFromServer(payout: any): any {
    return {
      merchant: payout.merchant || '',
      merchant_id: payout.merchant_id || payout.merchant || '',
      payment_mode: payout.paymentMode || payout.payment_mode || '',
      frequency: payout.frequency || payout.freq || '',
      week_day: payout.weekStartDay || payout.week_day || '',
      recharge_count: String(payout.count ?? payout.recharge_count ?? ''),
      start_date: payout.startDate || payout.start_date || '',
      end_date: payout.endDate || payout.end_date || '',
      recharge_amount: String(this.extractAmountInCents(payout.recharge_amount, payout.addAmount, payout.amount)),
      bank_ref_no: payout.bank_ref_no || '',
      bank_txn_date: payout.bank_txn_date || '',
      admin_balance: this.admin_balance || (payout.admin_balance ?? '0'),
      note: payout.note || '',
      daily_weekly_amount: this.extractAmountInCents(payout.daily_weekly_amount, payout.maxAmount),
      daily_weekly_count: payout.daily_weekly_count ?? payout.maxTxnCount ?? '',
      _id: payout._id || payout.id || this.id
    };
  }

  /**
   * Returns the first truthy candidate divided by 100 (cents -> currency units), or '' if none.
   */
  private extractAmountInCents(...candidates: Array<number | string | undefined | null>): number | string {
    for (const candidate of candidates) {
      if (candidate) {
        return Number(candidate) / 100;
      }
    }
    return '';
  }

  private computeOriginalDateRange(startDate: string, endDate: string): { start: string | null; end: string | null } {
    try {
      const s = startDate ? new Date(startDate) : null;
      const e = endDate ? new Date(endDate) : null;
      return {
        start: s && !Number.isNaN(s.getTime()) ? s.toISOString().split('T')[0] : null,
        end: e && !Number.isNaN(e.getTime()) ? e.toISOString().split('T')[0] : null
      };
    } catch (err) {
      console.error('Error computing original date range:', err);
      return { start: null, end: null };
    }
  }

  private computeOriginalAmount(rechargeAmount: any, amount: any): number {
    try {
      if (rechargeAmount) {
        return Number.parseFloat(String(rechargeAmount)) || 0;
      }
      if (amount) {
        // backend may store amount in cents
        return (Number(amount) || 0) / 100;
      }
      return 0;
    } catch (err) {
      console.error('Error computing original amount:', err);
      return 0;
    }
  }

  loadMerchantsList(): void {
    this.ApiService.get(`${this.API_URL}/merchant/merchant/getMerchantList`).subscribe({
      next: (merchants: any) => {
        this.merchant = merchants?.data || merchants || [];

        // Simplified structure - only pass the string ID as value
        this.merchantOptions = this.merchant.map((m) => ({
          id: m._id || m.id,
          value: m._id || m.id, // This should be just the string ID
          label: m.name || m.merchant_name || m.title,
          itemName: m.name || m.merchant_name || m.title
        }));

        this.cdr.detectChanges();
      },
      error: (error) => {
        console.error('Error loading merchants:', error);

      }
    });
  }

  onMerchantChange(selectedMerchant: any): void {
    if (selectedMerchant) {

      // Get the merchant ID (should be a string now)
      const merchantId = selectedMerchant.value || selectedMerchant.id || selectedMerchant;

      // Find the merchant details by ID
      const merchant = this.merchant.find(m => (m._id || m.id) === merchantId);

      if (merchant) {
        this.payout.merchant = merchant.name || merchant.merchant_name || merchant.title;
        this.payout.merchant_id = merchantId;

        this.cdr.detectChanges();
      }
    }
  }

  private loadUser(): void {
    this.ApiService.get(this.API_URL + '/user_management/get_profile').subscribe({
      next: (res: any) => {
        const adminId = res.data?._id;
        const username = res.data?.name || 'Admin';
        const email = res.data?.email || '  ';
        this.user = {
          id: adminId,
          user_name: username,
          email: email
        };
        if (adminId && !this.admin_balance) {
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

  loadAdminBalance(adminId?: string): void {
    const id = adminId ?? this.user?.id;
    if (id) {
      this.isBalanceLoading = true;
      this.ApiService.get(`${this.API_URL}/base/payment_ledger/getAdminBalance/${id}`).pipe(
        first(),
        catchError((error) => {
          console.error('Error loading admin balance:', error);
          this.showErrorToast('Failed to load admin balance');
          return of({ acc_balance: '0' });
        })
      ).subscribe((data: any) => {
        const balance = data.acc_balance || '0';
        this.admin_balance = balance;
        this.payout.admin_balance = balance; // Update payout.admin_balance as well
        this.isBalanceLoading = false;
        this.cdr.detectChanges();
      });
    } else {
      this.showErrorToast('Admin ID not found. Please login again.');
    }
  }

  // onMerchantChange(selectedMerchant: any): void {
  //   if (selectedMerchant) {
  //     this.payout.merchant = selectedMerchant.value;
  //     this.getMerchantId(selectedMerchant.value);
  //   }
  // }



  checkAdminBalance(amount: string | number): void {
    const amountStr = typeof amount === 'string' ? amount : amount.toString();
    this.entered_amount = Number.parseFloat(amountStr) || 0;
    this.error_recharge_amount = false;

    // Use this.admin_balance as the primary source, fallback to payout.admin_balance
    const adminBalance = Number.parseFloat(this.admin_balance ?? this.payout.admin_balance) || 0;
    if (this.entered_amount > adminBalance) {
      this.error_recharge_amount = true;
    }
  }

  getFieldError(fieldName: string): string {
    return this.validationErrors[fieldName] || '';
  }

  isFormValid(): boolean {
    const freq = typeof this.payout.frequency === 'string'
      ? this.payout.frequency
      : (this.payout.frequency)?.id ?? (this.payout.frequency)?.value ?? '';

    // Base validation - all fields always required
    const baseValid = !!(
      this.payout.merchant &&
      this.payout.payment_mode &&
      this.payout.frequency &&
      this.payout.recharge_amount &&
      this.payout.recharge_count &&
      this.payout.start_date &&
      this.payout.end_date
    );

    // For DAILY, WEEKLY, and CUSTOM frequencies - also require recurring fields
    if (['DAILY', 'WEEKLY', 'CUSTOM'].includes(freq.toUpperCase())) {
      return baseValid && !!(
        this.payout.daily_weekly_amount &&
        this.payout.daily_weekly_count &&
        (freq.toUpperCase() !== 'WEEKLY' || this.payout.week_day)
      );
    }

    return baseValid;
  }

  validateForm(): boolean {
    this.validationErrors = {};

    this.validateBaseFields();

    const freqVal = typeof this.payout.frequency === 'string'
      ? this.payout.frequency
      : (this.payout.frequency)?.id ?? (this.payout.frequency)?.value ?? '';

    // Additional validation for DAILY, WEEKLY, and CUSTOM frequencies
    if (freqVal === 'DAILY' || freqVal === 'WEEKLY' || freqVal === 'CUSTOM') {
      this.validateRecurringFields(freqVal);
    }

    // Show toast for validation errors
    if (Object.keys(this.validationErrors).length > 0) {
      const firstError = Object.values(this.validationErrors)[0];
      this.showErrorToast(firstError);
    }

    return Object.keys(this.validationErrors).length === 0;
  }

  private validateBaseFields(): void {
    if (!this.payout.merchant) {
      this.validationErrors['merchant'] = 'Merchant is required';
    }
    if (!this.payout.payment_mode) {
      this.validationErrors['payment_mode'] = 'Payment Mode is required';
    }

    // Always require recharge amount, count, and dates
    if (!this.payout.recharge_amount) {
      this.validationErrors['recharge_amount'] = 'Recharge Amount is required';
    }
    if (this.payout.recharge_count) {
      const cnt = Number.parseInt(this.payout.recharge_count, 10);
      if (Number.isNaN(cnt) || cnt <= 0) {
        this.validationErrors['recharge_count'] = 'Recharge Count must be a positive integer';
      }
    } else {
      this.validationErrors['recharge_count'] = 'Recharge Count is required';
    }
    if (!this.payout.start_date) {
      this.validationErrors['start_date'] = 'Start Date is required';
    }
    if (!this.payout.end_date) {
      this.validationErrors['end_date'] = 'End Date is required';
    }
  }

  private validateRecurringFields(freqVal: string): void {
    const label = this.getFrequencyLabel(freqVal);
    if (!this.payout.daily_weekly_amount) {
      this.validationErrors['daily_weekly_amount'] = `${label} Allow Amount is required`;
    }
    if (!this.payout.daily_weekly_count) {
      this.validationErrors['daily_weekly_count'] = `${label} Allow Count is required`;
    }
    if (freqVal === 'WEEKLY' && !this.payout.week_day) {
      this.validationErrors['week_day'] = 'Week Day is required';
    }
  }

  private getFrequencyLabel(freqVal: string): string {
    if (freqVal === 'DAILY') return 'Daily';
    if (freqVal === 'WEEKLY') return 'Weekly';
    return 'Custom';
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

  private showWarningToast(message: string): void {
    this.showToast = false; // Reset first

    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = "warning";
      this.showToast = true;
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 10);
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }

  /**
   * Check if there's a conflicting date range for the merchant
   * Returns true if conflict exists, false otherwise
   */
  async checkDateRangeConflict(merchantId: string, startDate: string, endDate: string, frequency: string, paymentMode: string): Promise<boolean> {
    try {
      // Ensure dates are valid
      if (!startDate || !endDate) {
        return false;
      }

      const start = new Date(startDate);
      const end = new Date(endDate);

      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
        return false;
      }

      // Normalize to start/end of day in UTC
      start.setUTCHours(0, 0, 0, 0);
      end.setUTCHours(23, 59, 59, 999);

      console.log('Checking date range conflict:', {
        merchantId,
        startDate: start.toISOString(),
        endDate: end.toISOString(),
        frequency: frequency.toUpperCase(),
        paymentMode,
        currentRecordId: this.payout._id || 'new'
      });

      // Standard overlap formula: (StartA <= EndB) AND (EndA >= StartB)
      // Where A is existing record, B is new record
      // This means: existing.startDate <= new.endDate AND existing.endDate >= new.startDate
      const filters: any = {
        merchant_id: merchantId,
        paymentMode: paymentMode,
        frequency: frequency.toUpperCase(),
        startDate: { $lte: end.toISOString() },      // Existing start is on or before new end
        endDate: { $gte: start.toISOString() }        // Existing end is on or after new start
      };

      // If editing an existing record, exclude it from conflict check
      if (this.payout._id) {
        filters._id = { $ne: this.payout._id };
      }

      console.log('Filter query:', JSON.stringify(filters, null, 2));

      // Query database for overlapping date ranges
      const filterModel = {
        model: 'load_money',
        filters: filters,
        sortby: '_id',
        page: 0,
        pagesize: 50, // Get more to see all conflicts
        sortdirection: -1,
        search: '',
        fields: ['_id', 'merchant_id', 'startDate', 'endDate', 'frequency', 'merchant', 'paymentMode']
      };

      console.log('Full filter model:', JSON.stringify(filterModel, null, 2));

      const response: any = await firstValueFrom(this.ApiService.post(
        `${this.API_URL}/base/filter`,
        filterModel
      ).pipe(first()));

      console.log('Date conflict check full response:', response);

      // Check multiple possible response structures
      const items = response?.data?.items || response?.items || response?.data || [];

      console.log('Items found:', items);
      console.log('Items count:', Array.isArray(items) ? items.length : 0);

      if (items && Array.isArray(items) && items.length > 0) {
        console.log('⚠️ CONFLICT DETECTED! Existing records with overlapping dates:', items);
        // Show detailed conflict information
        items.forEach((item: any, index: number) => {
          console.log(`Conflict ${index + 1}:`, {
            id: item._id,
            merchant: item.merchant,
            startDate: item.startDate,
            endDate: item.endDate,
            frequency: item.frequency,
            paymentMode: item.paymentMode
          });
        });
        return true; // Conflict found
      }

      console.log('✓ No conflict found - date range is available');
      return false; // No conflict
    } catch (error) {
      console.error('❌ Error checking date range conflict:', error);
      // On error, be conservative and block the transaction
      this.showErrorToast('Error checking for date conflicts. Please try again.');
      return true; // Block on error to be safe
    }
  }

  async save(event: any): Promise<void> {
    // Prevent double submission
    if (this.isLoading) return;

    this.disableSaveButtonTemporarily(event);

    if (!this.validateForm()) {
      return;
    }

    const freqVal = this.resolveStringValue(this.payout.frequency);
    const merchantId = this.resolveEntityId(this.payout.merchant_id);

    if (await this.hasBlockingDateConflict(merchantId, freqVal)) {
      return;
    }

    await this.persistPayout();
  }

  private resolveStringValue(value: any): string {
    return typeof value === 'string' ? value : (value)?.id ?? (value)?.value ?? '';
  }

  private resolveEntityId(value: any): string {
    if (typeof value === 'object' && value !== null) {
      return value.id || value.value || '';
    }
    return value || '';
  }

  private disableSaveButtonTemporarily(event: any): void {
    const button = event?.srcElement || event?.target;
    if (button) {
      button.setAttribute('disabled', true);
      setTimeout(() => button.removeAttribute('disabled'), 1000);
    }
  }

  private formatDateForValidation(dateInput: string | Date): string {
    const date = new Date(dateInput);
    if (Number.isNaN(date.getTime())) return '';
    // Return as YYYY-MM-DD format
    return date.toISOString().split('T')[0];
  }

  /**
   * Determine whether to run overlap check:
   * - If creating (no this.id) -> always check
   * - If editing (this.id present) -> check only when start_date or end_date changed
   */
  private shouldCheckDateOverlap(startDateFormatted: string, endDateFormatted: string): boolean {
    if (!this.id) {
      return true;
    }
    const origS = this.originalStartDate || '';
    const origE = this.originalEndDate || '';
    return !(origS === startDateFormatted && origE === endDateFormatted);
  }

  private async hasBlockingDateConflict(merchantId: string, freqVal: string): Promise<boolean> {
    if (!this.payout.start_date || !this.payout.end_date) {
      return false;
    }

    const startDateFormatted = this.formatDateForValidation(this.payout.start_date);
    const endDateFormatted = this.formatDateForValidation(this.payout.end_date);
    const paymentMode = this.resolveStringValue(this.payout.payment_mode);

    console.log('Validating date range:', {
      merchant: this.payout.merchant,
      merchantId,
      frequency: freqVal,
      paymentMode,
      startDate: startDateFormatted,
      endDate: endDateFormatted
    });

    if (!this.shouldCheckDateOverlap(startDateFormatted, endDateFormatted)) {
      return false;
    }

    const hasConflict = await this.checkDateRangeConflict(
      merchantId,
      startDateFormatted,
      endDateFormatted,
      freqVal,
      paymentMode
    );

    if (hasConflict) {
      this.showErrorToast(`A load money configuration with overlapping date range already exists for this merchant with ${paymentMode} payment mode. Please choose different dates or payment mode.`);
    }
    return hasConflict;
  }

  private async persistPayout(): Promise<void> {
    // Use this.admin_balance as the primary source, fallback to payout.admin_balance
    const adminBalance = Number.parseFloat(this.admin_balance ?? this.payout.admin_balance) || 0;
    // For one-time loads, use recharge_amount
    const enteredAmount = Number.parseFloat(this.payout.recharge_amount || '0');

    if (this.id) {
      await this.persistExistingPayout(adminBalance, enteredAmount);
    } else {
      await this.persistNewPayout(adminBalance, enteredAmount);
    }
  }

  private async persistExistingPayout(adminBalance: number, enteredAmount: number): Promise<void> {
    const orig = this.originalAmount ?? 0;
    const diff = Number((enteredAmount - orig).toFixed(2));

    if (diff === 0) {
      // Amount unchanged - no ledger update needed
      await this.update();
      return;
    }

    if (diff > 0 && diff > adminBalance) {
      this.error_recharge_amount = true;
      this.showErrorToast(`Insufficient balance. Available: ${adminBalance}, Additional required: ${diff}`);
      return;
    }

    // diff > 0 -> debit admin by the difference; diff < 0 -> refund difference back to admin (credit)
    const transactionType = diff > 0 ? 'DR' : 'CR';
    const ok = await this.updateAdminBalance(adminBalance, Math.abs(diff), transactionType);
    if (ok) {
      await this.update();
    } else {
      this.showErrorToast("Failed to update admin balance. Please try again.");
    }
  }

  private async persistNewPayout(adminBalance: number, enteredAmount: number): Promise<void> {
    // Creating new record - require full amount available
    if (enteredAmount > adminBalance) {
      this.error_recharge_amount = true;
      this.showErrorToast(`Insufficient balance. Available: ${adminBalance}, Requested: ${enteredAmount}`);
      return;
    }

    const isUpdated = await this.updateAdminBalance(adminBalance, enteredAmount, 'DR');
    if (isUpdated) {
      this.create();
    } else {
      this.showErrorToast("Failed to update admin balance. Please try again.");
    }
  }

  /**
   * Ensure merchant_id/frequency/week_day/payment_mode are plain strings before submit,
   * normalizing them from possible select-option objects.
   */
  private normalizePayoutForSubmit(): void {
    if (typeof this.payout.merchant_id === 'object' && this.payout.merchant_id !== null) {
      this.payout.merchant_id = (this.payout.merchant_id).id || (this.payout.merchant_id).value || '';
    }
    if (this.payout.frequency && typeof this.payout.frequency !== 'string') {
      this.payout.frequency = (this.payout.frequency)?.id ?? (this.payout.frequency)?.value ?? String(this.payout.frequency);
    }
    if (this.payout.frequency) {
      this.payout.frequency = this.payout.frequency.toUpperCase();
    }
    if (this.payout.week_day && typeof this.payout.week_day !== 'string') {
      this.payout.week_day = (this.payout.week_day)?.id ?? (this.payout.week_day)?.value ?? String(this.payout.week_day);
    }
    if (this.payout.payment_mode && typeof this.payout.payment_mode !== 'string') {
      this.payout.payment_mode = (this.payout.payment_mode)?.id ?? (this.payout.payment_mode)?.value ?? String(this.payout.payment_mode);
    }
  }

  private buildUtcBoundaryDate(dateInput: string, boundary: 'start' | 'end'): Date | string {
    if (!dateInput) return '';
    const d = new Date(dateInput);
    if (boundary === 'start') {
      d.setUTCHours(0, 0, 0, 0);
    } else {
      d.setUTCHours(23, 59, 59, 999);
    }
    return d;
  }

  private buildPayoutPayload(extra: { updatedBy?: string; createdBy?: string }): any {
    const payload: any = {
      merchant_id: this.payout.merchant_id,
      merchant: this.payout.merchant,
      paymentMode: this.payout.payment_mode,
      frequency: this.payout.frequency || 'NONE',
      amount: Number.parseFloat(this.payout.recharge_amount) * 100 || 0,
      count: Number.parseInt(this.payout.recharge_count, 10) || 0,
      maxAmount: Number.parseFloat(this.payout.daily_weekly_amount) * 100 || 0,
      maxTxnCount: Number.parseInt(this.payout.daily_weekly_count, 10) || 0,
      currency: 'INR',
      startDate: this.buildUtcBoundaryDate(this.payout.start_date, 'start'),
      endDate: this.buildUtcBoundaryDate(this.payout.end_date, 'end'),
      notes: this.payout.note,
      ...extra
    };
    if (this.payout.frequency === 'WEEKLY' && this.payout.week_day) {
      payload.weekStartDay = this.payout.week_day;
    }
    return payload;
  }

  async update(): Promise<void> {
    if (!this.id && !this.payout._id) {
      this.showErrorToast('Missing record id for update');
      return;
    }
    this.isLoading = true;

    this.normalizePayoutForSubmit();
    const payload = this.buildPayoutPayload({ updatedBy: this.user?.id || '' });
    const idToUpdate = this.payout._id || this.id;

    try {
      const res: any = await firstValueFrom(this.ApiService.put(`${this.API_URL}/base/update/load_money/${idToUpdate}`, payload).pipe(first(), catchError((e) => { console.error('Update error', e); return of(null); })));
      if (res && (res.data || res._id || res.modifiedCount)) {
        this.showSuccessToast('Load money transaction updated successfully');
        // TODO: The 'emit' function requires a mandatory void argument
        this.saved.emit();
      } else {
        console.error('Invalid update response', res);
        this.showErrorToast('Failed to update load money transaction');
      }
    } catch (err) {
      console.error('Update exception', err);
      this.showErrorToast('Failed to update load money transaction');
    } finally {
      this.isLoading = false;
      this.cdr.detectChanges();
    }
  }

  create(): void {
    this.isLoading = true;
    this.payout.admin_id = this.user?.id;

    this.normalizePayoutForSubmit();

    // Format the bank_txn_date to match existing data format (YYYY-MM-DD)
    if (this.payout.bank_txn_date) {
      const date = new Date(this.payout.bank_txn_date);
      if (!Number.isNaN(date.getTime())) {
        this.payout.bank_txn_date = date.toISOString().split('T')[0];
      }
    }

    console.log('Creating load money with payload:', this.payout);

    const payload = this.buildPayoutPayload({ createdBy: this.user?.id || '' });

    this.ApiService.post(`${this.API_URL}/base/create`, {
      model: 'load_money',
      data: payload
    }).pipe(
      tap(() => {
        // TODO: The 'emit' function requires a mandatory void argument
        this.saved.emit();
      }),
      catchError((error) => {
        console.error('Error creating load money:', error);
        this.showErrorToast("Failed to create load money transaction. Please try again.");
        this.isLoading = false;
        return of(null);
      })
    ).subscribe((res: any) => this.handleCreateResponse(res));
  }

  private handleCreateResponse(res: any): void {
    console.log('Load money creation response:', res);

    if (res && (res.data || res._id)) {
      // Preserve the original values we need for payment ledger
      const preservedValues = {
        merchant: this.payout.merchant,
        merchant_id: this.payout.merchant_id,
        payment_mode: this.payout.payment_mode,
        frequency: this.payout.frequency,
        start_date: this.payout.start_date,
        end_date: this.payout.end_date,
        recharge_amount: this.payout.recharge_amount,
        daily_weekly_amount: this.payout.daily_weekly_amount,
        daily_weekly_count: this.payout.daily_weekly_count,
        recharge_count: this.payout.recharge_count,
        admin_balance: this.payout.admin_balance,
        note: this.payout.note
      };

      // Handle different response structures
      const responseData = res.data || res;

      // Update payout with response data, preserving our values
      this.payout = { ...this.payout, ...preservedValues, ...responseData };

      console.log('Updated payout before creating payment ledger:', this.payout);

      // Create payment ledger with preserved data
      this.createPaymentLedger();
      this.showSuccessToast("Load money transaction created successfully!");
    } else {
      console.error('Invalid response from create API:', res);
      this.showErrorToast("Failed to create load money transaction");
    }
    this.isLoading = false;
  }

  private getPayoutAmountForLedger(normalizedFrequency: string): number {
    // For recurring loads, use daily_weekly_amount (maxAmount); for one-time loads, use recharge_amount
    const source = ['DAILY', 'WEEKLY', 'CUSTOM'].includes(normalizedFrequency)
      ? this.payout.daily_weekly_amount
      : this.payout.recharge_amount;
    return Number.parseFloat(source || '0') * 100;
  }

  private getPayoutLedgerWindow(): { windowStart: Date; windowEnd: Date } {
    // Use provided dates, or for NONE frequency, use current date as both start and end
    if (this.payout.start_date && this.payout.end_date) {
      return { windowStart: new Date(this.payout.start_date), windowEnd: new Date(this.payout.end_date) };
    }
    const now = new Date();
    return { windowStart: now, windowEnd: now };
  }

  createPaymentLedger(): void {
    const merchantId = this.resolveEntityId(this.payout.merchant_id);
    if (!merchantId) {
      console.error('Cannot create payment ledger: merchant_id is empty');
      this.showWarningToast("Transaction created but payment ledger update failed - invalid merchant");
      return;
    }

    const normalizedFrequency = (this.resolveStringValue(this.payout.frequency) || 'NONE').toUpperCase();
    const paymentMode = this.resolveStringValue(this.payout.payment_mode);
    if (!paymentMode) {
      console.error('Cannot create payment ledger: paymentMode is empty');
      this.showWarningToast("Transaction created but payment ledger update failed - invalid payment mode");
      return;
    }

    const amount = this.getPayoutAmountForLedger(normalizedFrequency);
    const { windowStart, windowEnd } = this.getPayoutLedgerWindow();

    // Prepare payment ledger data with all required fields
    const paymentLedgerData: any = {
      merchant: this.payout.merchant,
      merchant_id: merchantId,
      payment_type: "CR",
      amount: amount,
      ballance: '',
      transaction_id: this.payout._id ?? '',
      status: "SUCCESS",
      message: "Loaded from admin panel",
      old_ballance: '',
      admin_balance: this.payout.admin_balance,
      admin_id: this.user?.id || '',
      note: this.payout.note || '',
      frequency: normalizedFrequency,
      paymentMode: paymentMode,
      windowStart: windowStart,
      windowEnd: windowEnd
    };

    console.log('Creating payment ledger with data:', paymentLedgerData);

    this.ApiService.post(`${this.API_URL}/base/create`, {
      model: 'payment_ledger',
      data: paymentLedgerData
    }).subscribe({
      next: () => {
        // Payment ledger created successfully
        console.log('Payment ledger created successfully');
      },
      error: (error) => {
        console.error('Error creating payment ledger:', error);
        this.showWarningToast("Transaction created but payment ledger update failed");
      }
    });
  }

  resetForm(): void {
    // Reset all form fields to initial state
    this.payout = {
      merchant: '',
      merchant_id: '',
      payment_mode: '',
      frequency: '',
      week_day: '',
      recharge_count: '',
      start_date: '',
      end_date: '',
      recharge_amount: '',
      bank_ref_no: '',
      bank_txn_date: '',
      admin_balance: this.payout.admin_balance, // Keep the balance
      note: '',
      daily_weekly_amount: '',
      daily_weekly_count: ''
    };

    // Refresh admin balance after successful update
    // this.loadAdminBalance(this.user?.id);
    // Reset validation errors
    this.validationErrors = {};

    // Reset error flags
    this.error_recharge_amount = false;
    this.entered_amount = 0;

    // Reset payment and self ledger objects
    this.payment_ledger = {
      merchant: '',
      merchant_id: '',
      payment_type: '',
      amount: '',
      ballance: '',
      transaction_id: '',
      status: '',
      message: '',
      old_ballance: '',
      admin_balance: '',
      admin_id: '',
      note: ''
    };

    this.self_ledger = {
      admin_id: '',
      username: '',
      email: '',
      recharge_amount: '',
      recharge_count: '',
      acc_balance: '',
      payment_type: '',
      bank_txn_date: '',
      merchant: '',
      merchant_id: '',
      redeem_amount: '',
      note: ''
    };

    // Trigger change detection to update the UI
    this.cdr.detectChanges();
  }

  updateAdminBalance(adminBalance: number, enteredAmount: number, transactionType: 'DR' | 'CR' = 'DR'): Promise<boolean> {
    return new Promise((resolve) => {
      // Make sure merchant_id is a plain string, not an object
      let merchantId = this.payout.merchant_id;
      if (typeof merchantId === 'object' && merchantId !== null) {
        merchantId = (merchantId).id || (merchantId).value || '';
      }

      // Format the bank_txn_date to match existing data format (YYYY-MM-DD)
      let formattedDate = this.payout.bank_txn_date;
      if (formattedDate) {
        const date = new Date(formattedDate);
        if (!Number.isNaN(date.getTime())) {
          formattedDate = date.toISOString().split('T')[0];
        }
      }

      // Get frequency to determine correct count field
      const frequency = typeof this.payout.frequency === 'string'
        ? this.payout.frequency
        : (this.payout.frequency)?.id ?? (this.payout.frequency)?.value ?? '';

      // Use the correct count field based on frequency
      let rechargeCount = '';
      if (['DAILY', 'WEEKLY', 'CUSTOM'].includes(frequency.toUpperCase())) {
        rechargeCount = this.payout.daily_weekly_count || '';
      } else {
        rechargeCount = this.payout.recharge_count || '';
      }

      this.self_ledger = {
        admin_id: this.user?.id || '',
        username: this.user?.user_name || '',
        email: this.user?.email || '',
        recharge_amount: enteredAmount.toString(),
        recharge_count: rechargeCount,
        acc_balance: adminBalance.toString(),
        payment_type: transactionType,
        bank_txn_date: formattedDate,
        merchant: this.payout.merchant,
        merchant_id: merchantId,
        redeem_amount: enteredAmount.toString(),
        note: this.payout.note
      };

      console.log('Creating self ledger with data:', this.self_ledger);

      this.ApiService.post(`${this.API_URL}/base/create`, {
        model: 'self_ledger',
        data: this.self_ledger
      }).subscribe({
        next: (res) => {
          console.log('Self ledger created successfully');
          resolve(true);
        },
        error: (error) => {
          console.error('Error creating self ledger:', error);
          this.showErrorToast("Failed to update admin balance");
          this.resetForm(); // Reset form on admin balance update error
          resolve(false);
        }
      });
    });
  }

  onCancel(): void {
    // TODO: The 'emit' function requires a mandatory void argument
    this.close.emit();
  }
}

