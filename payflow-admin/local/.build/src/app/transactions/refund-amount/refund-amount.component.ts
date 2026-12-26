import { Component, Input, OnInit, OnChanges, SimpleChanges, ViewContainerRef, inject, ChangeDetectorRef, input, output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { VmsInputComponent } from '../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsButtonComponent } from '../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsToastComponent } from '../../shared/components/notification-components/vms-toast/vms-toast.component';
import { VmsModalComponent } from '../../shared/components/layout-components/vms-modal/vms-modal.component';
import { RefundSmsComponent } from '../refund-sms/refund-sms.component';
import { ApiService } from '../../shared/services/api.service';
import { AuthService } from '../../shared/services/auth.service';
import { environment } from '../../../environments/environment';

@Component({
  selector: 'app-refund-amount',
  standalone: true,
  imports: [CommonModule, FormsModule, VmsInputComponent, VmsButtonComponent, VmsToastComponent, VmsModalComponent, RefundSmsComponent],
  templateUrl: './refund-amount.component.html',
  styleUrl: './refund-amount.component.scss'
})
export class RefundAmountComponent implements OnInit, OnChanges {
  readonly transactionData = input<any>(null);
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() public data: any;
 
  readonly closeModal = output<void>(); //NOSONAR
  readonly onRefundComplete = output<any>(); //NOSONAR
  readonly onCancel = output<void>(); //NOSONAR

  constructor(
    private readonly viewContainer: ViewContainerRef,
    private readonly http: HttpClient,
    private readonly cdr: ChangeDetectorRef
  ) {
  }

  private readonly apiService = inject(ApiService);
  private readonly authService = inject(AuthService);

  amount = 0;
  orderdetails: any;
  refundData: any;
  merchant: any;
  reason: string = '';
  refundDetails: any;
  loading = false;
  refund_amt_error: boolean = false;
  refund_amt_grt_error: boolean = false;
  refund_msg_error: boolean = false;
  refund_cancel_points_error = false;
  isButtonDisabled = false;
  isLoading$ = false;

  cancel_points = 0;
  availablePointsToRefund = 0;
  remainingPointsAfterCancel = 0;
  hasPoints = false;
  isCancelPointsDisabled = false;

  get availablePointsDisplay(): string {
    const remaining = this.orderdetails?.remaining_cancel_points
      ?? this.data?.remaining_cancel_points
      ?? this.transactionData()?.remaining_cancel_points;
    return remaining !== undefined && remaining !== null ? String(remaining) : 'N/A';
  }

  get shouldDisableCancelPoints(): boolean {
    return this.loading || !this.hasPointsAvailable();
  }

  // Refund SMS popup properties
  showRefundSmsPopup = false;
  refundSmsMessage = "";
  refundResponseData: any = null;

  // Toast properties for refund operations
  showToast = false;
  toastMessage = "";
  toastType: "success" | "error" | "warning" | "info" = "success";

  API_URL = environment.apiUrl;

  get pointsInvolved(): boolean {
    return this.hasPoints;
  }

  private seedPointsFromInput(source: any): void {
    if (!source) {
      return;
    }

    const remaining = source.remaining_cancel_points;
    const redeemed = Number(source.numberofpointsredeemed ?? 0);
    const cancelPointsFromData = Number(source.cancel_points ?? 0);

    // Prefer the explicit remaining_cancel_points if it is present
    let computedAvailable =
      remaining !== undefined && remaining !== null
        ? Number(remaining)
        : Math.max(redeemed - cancelPointsFromData, 0);

    this.hasPoints = computedAvailable > 0;
    this.availablePointsToRefund = computedAvailable;
    this.remainingPointsAfterCancel = this.hasPointsAvailable() ? this.availablePointsToRefund : 0;
    this.cancel_points = 0;
    this.isCancelPointsDisabled = !this.hasPointsAvailable();
    this.cdr.detectChanges();
  }

  ngOnInit(): void {
    const currentData = this.transactionData() || this.data;

    // Set prefilled amount to 0 immediately
    this.amount = 0;

    if (currentData && (currentData.id || currentData.trans_id || currentData.transaction_id)) {
      this.data = currentData;
      // If the caller already provided points info, enable the UI without waiting for byid
      this.seedPointsFromInput(currentData);
      this.loadOrderDetails();
    } else {
      console.error("No transaction data or ID provided:", currentData);
    }

    // Clear form data when component initializes (but keep amount as 0)
    this.clearFormData();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['transactionData'] && changes['transactionData'].currentValue) { // NOSONAR
      this.data = this.transactionData();
      this.seedPointsFromInput(this.transactionData());
      this.loadOrderDetails();
    } else if (changes['data'] && changes['data'].currentValue && this.data && this.data.id) { // NOSONAR
      this.seedPointsFromInput(this.data);
      this.loadOrderDetails();
    }
  }

  private loadOrderDetails(): void {
    const currentData = this.data || this.transactionData();
    const transactionId = currentData?._id || currentData?.id || currentData?.trans_id || currentData?.transaction_id;


    if (!transactionId) {
      console.error("No transaction ID found in data:", currentData);
      return;
    }

    this.isLoading$ = true;

    this.apiService.post(`${this.API_URL}/base/find/data/byid`, {
      id: transactionId,
      fields: [
        "status",
        "curr_code",
        "amount",
        "trans_id",
        "merchant_order_token",
        "customer_first_name",
        "customer_last_name",
        "customer_email",
        "payment_method_details",
        "merchant",
        "success_url",
        "acquirer_name",
        "fees_details",
        "customer_mobile",
        "mask_email",
        "mask_mobile",
        "acq_fees_details",
        "refunded_amount",
        "numberofpointsredeemed",
        "cancel_points",
        "remaining_cancel_points"
      ],
      model: "order_model"
    }).subscribe({
      next: (result: any) => {
        this.orderdetails = result?.data || result;

        if (this.orderdetails && (this.orderdetails._id || this.orderdetails.trans_id)) {
          const redeemedPoints = Number(this.orderdetails.numberofpointsredeemed || 0);
          const cancelPointsFromDb = Number(this.orderdetails.cancel_points || 0);
          const remainingFromDb = this.orderdetails.remaining_cancel_points;

          this.hasPoints = redeemedPoints > 0;
          this.availablePointsToRefund =
            remainingFromDb !== undefined && remainingFromDb !== null
              ? Number(remainingFromDb)
              : Math.max(redeemedPoints - cancelPointsFromDb, 0);
          this.remainingPointsAfterCancel = this.hasPointsAvailable() ? this.availablePointsToRefund : 0;
          this.cancel_points = 0;
          this.isCancelPointsDisabled = !this.hasPointsAvailable();

          // Set prefilled amount to 0 instead of calculating remaining amount
          this.amount = 0;
          this.isLoading$ = false;
          this.cdr.detectChanges();
        } else {
          console.error("API returned empty or invalid data:", result);
          this.isLoading$ = false;
        }
      },
      error: (error) => {
        console.error('Error loading order details:', error);
        this.isLoading$ = false;
        
        // Even if API fails, keep amount as 0 for prefilled value
        this.amount = 0;
        this.cdr.detectChanges();
      }
    });
  }

  hide_error(type: string): void {
    if (type == "refund_amt_error") {
      this.refund_amt_error = false;
      this.refund_amt_grt_error = false;
    } else if (type == "refund_msg_error") {
      this.refund_msg_error = false;
    } else if (type == "refund_cancel_points_error") {
      this.refund_cancel_points_error = false;
    }
    this.cdr.detectChanges();
  }

  onReasonInput(): void {
    // Clear error when user types in the reason field
    if (this.reason && this.reason.trim() !== "") {
      this.refund_msg_error = false;
      this.cdr.detectChanges();
    }
  }

  validaterefundamout(event: Event): void {
    const target = event.target as HTMLInputElement;
    const input = target.value;
    // Allow empty string, zero, or positive numbers with up to 2 decimal places
    let regex = /^$|^0$|^0\.\d{0,2}$|^[1-9]\d*(\.\d{0,2})?$/;

    if (new RegExp(regex).test(input)) {
      this.refund_amt_error = false;
      this.amount = input === '' ? 0 : parseFloat(input);
    } else {
      // Revert last character if invalid (like in original code)
      target.value = input.slice(0, -1);
      this.amount = target.value ? parseFloat(target.value) : 0;
    }
    this.cdr.detectChanges();
  }

  onCancelPointsInput(): void {
    // Normalize input to non-negative number within available range
    const parsedValue = Number(this.cancel_points);
    this.cancel_points = isNaN(parsedValue) || parsedValue < 0 ? 0 : parsedValue;

    if (this.hasPointsAvailable() && this.cancel_points > this.availablePointsToRefund) {
      this.cancel_points = this.availablePointsToRefund;
      this.refund_cancel_points_error = true;
    } else {
      this.refund_cancel_points_error = false;
    }

    this.remainingPointsAfterCancel = Math.max(this.availablePointsToRefund - this.cancel_points, 0);
    this.isCancelPointsDisabled = !this.hasPointsAvailable();
    this.cdr.detectChanges();
  }

  onClose(): void {
    // Clear form data when closing
    this.clearFormData();

    this.showToast = false;
    this.closeModal.emit();
    // TODO: The 'emit' function requires a mandatory void argument
    this.onCancel.emit();
  }

  private hasPointsAvailable(): boolean {
    return this.hasPoints && this.availablePointsToRefund > 0;
  }

  onCancelClick(): void { // NOSONAR - Identical implementation to onClose() but kept separate for semantic clarity and different UI bindings
    // Explicitly clear form data when cancel button is clicked
    this.clearFormData();
    
    // Close the modal
    this.showToast = false;
    this.closeModal.emit();
    // TODO: The 'emit' function requires a mandatory void argument
    this.onCancel.emit();
  }

  private showSuccessToast(message: string): void {
    this.showToast = false;
    this.cdr.detectChanges();
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = "success";
      this.showToast = true;
      this.cdr.detectChanges();
    }, 100);
  }

  private showErrorToast(message: string): void {
    this.showToast = false;
    this.cdr.detectChanges();
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = "error";
      this.showToast = true;
      this.cdr.detectChanges();
    }, 100);
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }

  private clearFormData(): void {
    // Reset form fields
    this.amount = 0;
    this.reason = '';
    this.cancel_points = 0;
    this.remainingPointsAfterCancel = this.hasPointsAvailable() ? this.availablePointsToRefund : 0;

    // Reset error flags
    this.refund_amt_error = false;
    this.refund_amt_grt_error = false;
    this.refund_msg_error = false;
    this.refund_cancel_points_error = false;

    // Reset loading states
    this.loading = false;
    this.isButtonDisabled = false;
    this.isCancelPointsDisabled = !this.hasPointsAvailable();

    // Clear refund details
    this.refundDetails = null;

    // Force change detection to update the UI
    this.cdr.detectChanges();
  }

  openRefundSmsPopup(message: string, responseData?: any): void {
    this.refundSmsMessage = message;
    this.refundResponseData = responseData || null;
    this.showRefundSmsPopup = true;
    this.cdr.detectChanges();
  }

  refundOrder(): void {
    this.loading = true;

    const pointsInvolved = this.pointsInvolved;

    // Reset all error flags first
    this.refund_amt_error = false;
    this.refund_msg_error = false;
    this.refund_amt_grt_error = false;
    this.refund_cancel_points_error = false;

    // Validation checks
    if (!pointsInvolved) {
      if (this.amount == 0 || this.amount == null) {
        this.refund_amt_error = true;
      }
      if (!this.reason || this.reason.trim() === "") {
        this.refund_msg_error = true;
      }
      if (this.refund_amt_error === true || this.refund_msg_error === true) {
        this.loading = false;
        this.cdr.detectChanges();
        return;
      }
    }

    if (this.hasPointsAvailable() && this.cancel_points > this.availablePointsToRefund) {
      this.refund_cancel_points_error = true;
      this.loading = false;
      this.cdr.detectChanges();
      return;
    }

    let input_amt = this.amount * 100;
    // Check if orderdetails exists before comparing amounts
    if (this.orderdetails && input_amt > this.orderdetails.amount && input_amt > 0) {
      this.refund_amt_grt_error = true;
      this.loading = false;
      this.cdr.detectChanges();
      return;
    }

    // If orderdetails failed to load, we'll still proceed with the refund
    // The backend should validate the amount against the transaction
    this.refundData = {
      amt: this.amount * 100,
      txnid: this.orderdetails?.trans_id || this.data?.trans_id || this.data?.id,
      reason: this.reason,
      cancel_points: this.hasPointsAvailable() ? this.cancel_points || 0 : 0
    };

    this.merchant = this.orderdetails?.merchant || this.data?.merchant;

    this.isButtonDisabled = true;
    this.cdr.detectChanges();

    this.apiService.post(`${this.API_URL}/merchant/merchant/refund`, {
      data: this.refundData,
      merchant: this.merchant
    }).subscribe({
      next: (result: any) => {
       console.log('Refund API response:', result);
        if (result) {
          this.refundDetails = result;
          if (this.refundDetails.status == true) { //NOSONAR
            // Prepare detailed response data for the popup
            const responseData = {
              id: this.refundDetails.id || this.refundDetails.refund_id,
              status: this.refundDetails.status,
              status_code: this.refundDetails.status_code,
              acquirer_status_code: this.refundDetails.acquirer_status_code,
              amount: this.amount * 100, // Amount in paisa/cents
              transaction_id: this.refundData.txnid,
              timestamp: new Date().toISOString(),
              message: this.refundDetails.message,
              currency: this.data?.currency || this.transactionData()?.currency || this.orderdetails?.currency,
              curr_code: this.data?.curr_code || this.transactionData()?.curr_code || this.orderdetails?.curr_code
            };
            
            const statusText = this.refundDetails.status_code;
            const refundMessage = `Status: ${statusText}`;
            this.openRefundSmsPopup(refundMessage, responseData);
            this.cdr.detectChanges();
            // Don't emit onRefundComplete here - let user decide when to close
          } else {
            if (this.refundDetails.status == false && // NOSONAR
              (this.refundDetails.message == "refund not available" ||
                this.refundDetails.message == "refund service is not available" ||
                this.refundDetails.message == "Refund service is not available")) {
              const errorData = {
                status: false,
                status_code: 'REFUND_UNAVAILABLE',
                message: this.refundDetails.message,
                transaction_id: this.refundData.txnid,
                timestamp: new Date().toISOString(),
                currency: this.data?.currency || this.transactionData()?.currency || this.orderdetails?.currency,
                curr_code: this.data?.curr_code || this.transactionData()?.curr_code || this.orderdetails?.curr_code
              };
              this.openRefundSmsPopup("Refund Service is Not Available", errorData);
              this.cdr.detectChanges();
            } else if (this.refundDetails.status == false && // NOSONAR
              (this.refundDetails.message != undefined &&
                this.refundDetails.message != null &&
                this.refundDetails.message != "")) {
              const errorData = {
                status: false,
                status_code: this.refundDetails.status_code || 'REFUND_FAILED',
                message: this.refundDetails.message,
                transaction_id: this.refundData.txnid,
                timestamp: new Date().toISOString(),
                currency: this.data?.currency || this.transactionData()?.currency || this.orderdetails?.currency,
                curr_code: this.data?.curr_code || this.transactionData()?.curr_code || this.orderdetails?.curr_code
              };
              this.openRefundSmsPopup(this.refundDetails.message, errorData);
              this.cdr.detectChanges();
            } else {
              const errorData = {
                status: false,
                status_code: 'REFUND_FAILED',
                message: result.message || "Refund Failed",
                transaction_id: this.refundData.txnid,
                timestamp: new Date().toISOString(),
                currency: this.data?.currency || this.transactionData()?.currency || this.orderdetails?.currency,
                curr_code: this.data?.curr_code || this.transactionData()?.curr_code || this.orderdetails?.curr_code
              };
              this.openRefundSmsPopup(result.message || "Refund Failed", errorData);
              this.cdr.detectChanges();
            }
            this.cdr.detectChanges();
            // Don't emit onRefundComplete here - let user decide when to close
          }
        } else {
          const errorData = {
            status: false,
            status_code: 'REFUND_FAILED',
            message: "Refund Failed - No response from server",
            transaction_id: this.refundData?.txnid,
            timestamp: new Date().toISOString(),
            currency: this.data?.currency || this.transactionData()?.currency || this.orderdetails?.currency,
            curr_code: this.data?.curr_code || this.transactionData()?.curr_code || this.orderdetails?.curr_code
          };
          this.openRefundSmsPopup("Refund Failed - No response from server", errorData);
          this.cdr.detectChanges();
        }
        this.loading = false;
        this.isButtonDisabled = false;
        this.cdr.detectChanges();
      },
      error: (error) => {
        console.error('Refund API error:', error);
        console.error('Error status:', error.status);
        console.error('Error message:', error.message);
        console.error('Error details:', error.error);

        this.handleRefundError(error);
        this.loading = false;
        this.isButtonDisabled = false;
        this.cdr.detectChanges();
      }
    });
  }

  private handleRefundError(error: any): void {
    this.loading = false;
    this.isButtonDisabled = false;

    let errorMessage = "Refund Failed";

    if (error.status === 401) {
      errorMessage = "Authentication failed. Please login again.";
    } else if (error.status === 404) {
      errorMessage = "Refund service not available. Please contact support.";
    } else if (error.status === 400) {
      if (error.error?.message && error.error.message.includes('status')) { // NOSONAR
        errorMessage = error.error.message + "\n\nNote: Only transactions with status 'CAPTURED', 'PARTIAL_REFUNDED', 'REFUNDED', or 'REFUND_FAILED' can be refunded.";
      } else {
        errorMessage = error.error?.message || "Bad request. Please check the transaction details.";
      }
    } else if (error.status === 500) {
      errorMessage = error.error?.message || "Server error occurred. Please try again later.";
    } else if (error.error?.message) {
      errorMessage = error.error.message;
    } else if (error.message) {
      errorMessage = error.message;
    }

    const errorData = {
      status: false,
      status_code: 'REFUND_FAILED',
      message: errorMessage,
      transaction_id: this.refundData?.txnid,
      timestamp: new Date().toISOString(),
      error_code: error.status,
      currency: this.data?.currency || this.transactionData()?.currency || this.orderdetails?.currency,
      curr_code: this.data?.curr_code || this.transactionData()?.curr_code || this.orderdetails?.curr_code
    };

    this.openRefundSmsPopup(errorMessage, errorData);
    // Don't emit onRefundComplete here - let user decide when to close
    this.cdr.detectChanges();

  }

  closeRefundSmsPopup(): void {
    this.showRefundSmsPopup = false;
    this.refundSmsMessage = "";
    this.refundResponseData = null;
    this.cdr.detectChanges();
  }

  closeAllModals(): void {
    this.closeRefundSmsPopup();
    this.onRefundComplete.emit(this.refundDetails);
    this.cdr.detectChanges();
  }
  onRefundSubmit(refundData: any): void {
    this.onRefundComplete.emit(refundData);
    this.cdr.detectChanges();
  }

  handleCancel(): void {
    // Clear form data when cancel is handled
    this.clearFormData();
    
    // TODO: The 'emit' function requires a mandatory void argument
    this.onCancel.emit();
    this.cdr.detectChanges();
  }
}
