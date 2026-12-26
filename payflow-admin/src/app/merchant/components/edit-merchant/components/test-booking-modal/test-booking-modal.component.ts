import {
  Component,
  OnInit,
  inject,
  ChangeDetectorRef,
  input,
  output
} from '@angular/core';

import { FormsModule } from '@angular/forms';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { catchError, first, takeUntil } from 'rxjs/operators';
import { of, Subject } from 'rxjs';

// VMS Components
import { VmsModalComponent } from '../../../../../shared/components/layout-components/vms-modal/vms-modal.component';
import { VmsButtonComponent } from '../../../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsInputComponent } from '../../../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsToastComponent } from '../../../../../shared/components/notification-components/vms-toast/vms-toast.component';
import { VmsSpinnerComponent } from '../../../../../shared/components/ui-components/vms-spinner/vms-spinner.component';

// Services
import { environment } from '../../../../../../environments/environment';

interface Merchant {
  _id: string;
  mid: string;
  password: string;
  basecurrency: string;
}

@Component({
  selector: 'app-test-booking-modal',
  standalone: true,
  imports: [
    FormsModule,
    VmsModalComponent,
    VmsButtonComponent,
    VmsInputComponent,
    VmsToastComponent,
    VmsSpinnerComponent
],
  templateUrl: './test-booking-modal.component.html',
  styleUrl: './test-booking-modal.component.scss'
})
export class TestBookingModalComponent implements OnInit {
  private readonly destroy$ = new Subject<void>();
  private readonly http = inject(HttpClient);
  private readonly cdr = inject(ChangeDetectorRef);

  readonly merchant = input.required<Merchant>();
  readonly isOpen = input<boolean>(false);
  readonly onClose = output<void>();

  // Modal state
  isModalOpen: boolean = false;
  isLoading: boolean = false;

  // Request body as editable text
  requestBodyText: string = '';
  jsonError: string = '';

  // Toast
  showToast: boolean = false;
  toastMessage: string = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'info';
  
  LOCATION: string = typeof window !== 'undefined' ? window.location.origin : '';

  ngOnInit(): void {
    this.isModalOpen = this.isOpen();
    this.loadDefaultRequestBody();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  loadDefaultRequestBody(): void {
    // Fetch default request body from backend with merchant-specific data
    const apiUrl = `${environment.apiUrl}/merchant/test/booking/default-payload/${this.merchant()?._id}`;

    this.http.get(apiUrl)
      .pipe(
        first(),
        catchError(error => {
          console.error('Failed to load default payload:', error);
          return of(null);
        }),
        takeUntil(this.destroy$)
      )
      .subscribe((response: any) => {
        if (response && response.data) {
          this.requestBodyText = JSON.stringify(response.data, null, 2);
        }
        this.cdr.detectChanges();
      });
  }

  generateUniqueToken(): string {
    const timestamp = Date.now();
    const random = Math.floor(Math.random() * 10000);
    return `TEST-${timestamp}-${random}`;
  }

  validateAndSubmit(): void {
    // Validate JSON
    try {
      const parsedBody = JSON.parse(this.requestBodyText);
      
      // Validate required fields
      const requiredFields = [
        'curr_code',
        'amount',
        'merchant_order_token',
        'customer_email',
        'customer_mobile',
        'customer_first_name',
        'customer_last_name',
        // 'ord_title',
        'success_url',
        'fail_url',
        'pg_cancel_url',
        'api_key'
      ];

      const missingFields = requiredFields.filter(field => !parsedBody[field]);
      
      if (missingFields.length > 0) {
        this.jsonError = `Missing required fields: ${missingFields.join(', ')}`;
        this.showErrorToast(this.jsonError);
        return;
      }

      this.jsonError = '';
      this.submitPaymentIntent(parsedBody);
    } catch (error) {
      this.jsonError = 'Invalid JSON format. Please check your syntax.';
      this.showErrorToast(this.jsonError);
    }
  }

  submitPaymentIntent(requestBody: any): void {
    this.isLoading = true;
    this.cdr.detectChanges();

    // Call server API which will handle the external API call
    const apiUrl = `${environment.apiUrl}/merchant/test/booking/${this.merchant()?._id}`;

    this.http.post(apiUrl, requestBody)
      .pipe(
        first(),
        catchError(error => {
          console.error('Payment intent error:', error);
          this.isLoading = false;
          
          let errorMessage = 'Failed to create payment intent';
          if (error?.error?.message) {
            errorMessage = error.error.message;
          } else if (error?.message) {
            errorMessage = error.message;
          }
          
          this.showErrorToast(errorMessage);
          this.cdr.detectChanges();
          return of(null);
        }),
        takeUntil(this.destroy$)
      )
      .subscribe((response: any) => {
        this.isLoading = false;
        console.log('Payment intent response:', response);
        
        if (response && response.ref_link) {
          // Success - redirect to payment link
          this.showSuccessToast('Payment link generated successfully!');
          setTimeout(() => {
           const newWindow = window.open(response.ref_link, '_blank', 'noopener,noreferrer');
            if (newWindow) {
              try {
                newWindow.opener = null;
              } catch (err) {
                // ignore if setting opener is blocked by the browser
              }
            }
            this.closeModal();
          }, 1000);
        } else if (response && response.message) {
          // API returned error message
          this.showErrorToast(response.message);
        } else if (response) {
          // Unknown response format
          this.showErrorToast('Unexpected response format from payment API');
        }
        
        this.cdr.detectChanges();
      });
  }

  onRequestBodyChange(value: string): void {
    this.requestBodyText = value;
    this.jsonError = '';
  }

  resetToDefault(): void {
    this.loadDefaultRequestBody();
    this.jsonError = '';
  }

  closeModal(): void {
    this.isModalOpen = false;
    // TODO: The 'emit' function requires a mandatory void argument
    this.onClose.emit();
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

  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }
}
