import { Component, OnInit, inject, ChangeDetectorRef } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { ActivatedRoute } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../environments/environment';
import { PfDescriptionListComponent, PfIconComponent, PfSpinnerComponent, badgeText, type PfDescriptionItem, type PfIconName } from '../ui';

@Component({
  selector: 'app-confirmation',
  standalone: true,
  imports: [DecimalPipe, PfDescriptionListComponent, PfIconComponent, PfSpinnerComponent],
  template: `
    <main>
      @if (loading) {
        <pf-spinner size="large" label="Loading" />
      } @else {
        <div class="card">
          @if (!orderData) {
            <span class="mark is-failed"><pf-icon name="error" [size]="24" /></span>
            <h1>Order not found</h1>
            <p>No transaction found with token: {{ orderId }}</p>
            <p>This might be a test booking that hasn't been processed yet.</p>
          } @else {
            <span [class]="'mark is-' + getStatusClass()"><pf-icon [name]="getStatusIcon()" [size]="24" /></span>
            <h1>{{ getStatusText() }}</h1>
            <p class="amount">{{ orderData.amount / 100 | number: '1.2-2' }}</p>
            <pf-description-list class="facts" [items]="details" [columns]="2" />
          }
        </div>
      }
    </main>
  `,
  styles: [`
    main {
      display: grid;
      place-items: center;
      min-height: 100dvh;
      padding: var(--pf-space-6) var(--pf-gutter);
      background: var(--pf-bg);
    }

    .card {
      width: 100%;
      max-width: 520px;
      padding: var(--pf-space-8) var(--pf-space-6);
      text-align: center;
      background: var(--pf-surface);
      border: 1px solid var(--pf-border);
      border-radius: var(--pf-radius-dialog);
    }

    .mark {
      display: inline-grid;
      place-items: center;
      width: 48px;
      height: 48px;
      border-radius: var(--pf-radius-round);
    }

    .is-success {
      color: var(--pf-success);
      background: var(--pf-success-bg);
    }

    .is-failed {
      color: var(--pf-danger);
      background: var(--pf-danger-bg);
    }

    .is-pending {
      color: var(--pf-info);
      background: var(--pf-info-bg);
    }

    h1 {
      margin-top: var(--pf-space-4);
      font-size: var(--pf-text-20);
      font-weight: var(--pf-weight-bold);
      line-height: var(--pf-leading-tight);
    }

    p {
      margin-top: var(--pf-space-2);
      color: var(--pf-text-muted);
      overflow-wrap: anywhere;
    }

    .amount {
      font-size: var(--pf-text-24);
      font-variant-numeric: tabular-nums;
      color: var(--pf-text);
    }

    .facts {
      display: block;
      padding-top: var(--pf-space-5);
      margin-top: var(--pf-space-5);
      text-align: left;
      border-top: 1px solid var(--pf-border);
    }
  `]
})
export class ConfirmationComponent implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly http = inject(HttpClient);
  private readonly cdr = inject(ChangeDetectorRef);

  orderId: string = '';
  orderData: any = null;
  loading: boolean = true;

  ngOnInit() {
    console.log('=== ConfirmationComponent initialized ===');
    this.orderId = this.route.snapshot.params['id'];
    console.log('Order ID from route:', this.orderId);
    console.log('Environment API URL:', environment.apiUrl);
    this.loadOrderData();
  }

  loadOrderData() {
    const apiEndpoint = environment.apiUrl + '/merchant/callback/confirmation/' + this.orderId;
    console.log('=== Starting API call ===');
    console.log('Full API endpoint:', apiEndpoint);
    console.log('Loading state:', this.loading);
    
    this.http.get(apiEndpoint)
      .subscribe({
        next: (response: any) => {
          console.log('=== API Success Response ===');
          console.log('Response:', response);
          console.log('Response.status:', response.status);
          console.log('Response.data:', response.data);
          
          // The API returns { status: true/false, data: {...orderData} }
          if (response && response.status === true && response.data) {
            this.orderData = response.data;
            console.log('Order data set:', this.orderData);
          } else if (response && response.status === false) {
            // Order not found or error
            this.orderData = null;
            console.log('Order not found or API returned status false');
          } else {
            console.warn('Unexpected response structure:', response);
          }
          this.loading = false;
          console.log('Loading set to false, orderData:', this.orderData);
          
          // Manually trigger change detection
          this.cdr.detectChanges();
          console.log('Change detection triggered');
        },
        error: (error) => {
          console.error('=== API Error ===');
          console.error('Error object:', error);
          this.orderData = null;
          this.loading = false;
          console.log('Loading set to false (error case)');
          this.cdr.detectChanges();
        },
        complete: () => {
          console.log('=== API call completed ===');
          console.log('Final loading state:', this.loading);
          console.log('Final orderData:', this.orderData);
        }
      });
  }

  getStatusClass(): string {
    if (!this.orderData) return '';
    
    const status = this.orderData.status?.toUpperCase();
    if (status === 'CAPTURED') return 'success';
    if (status === 'FAILED' || status === 'FAIL') return 'failed';
    return 'pending';
  }

  getStatusIcon(): PfIconName {
    if (!this.orderData) return 'info';
    
    const status = this.orderData.status?.toUpperCase();
    if (status === 'CAPTURED') return 'success';
    if (status === 'FAILED' || status === 'FAIL') return 'error';
    return 'scheduler';
  }

  getStatusText(): string {
    if (!this.orderData) return '';
    
    const status = this.orderData.status?.toUpperCase();
    if (status === 'CAPTURED') return 'Success';
    if (status === 'FAILED' || status === 'FAIL') return 'Failed';
    if (status === 'PENDING') return 'Pending';
    if (status === 'INPROGRESS') return 'In progress';
    return badgeText(status);
  }

  get details(): PfDescriptionItem[] {
    const order = this.orderData;
    return [
      { label: 'Status', value: badgeText(order.status) },
      { label: 'Acquirer', value: order.acquirer_name },
      { label: 'Name', value: [order.customer_first_name, order.customer_last_name].filter(Boolean).join(' ') },
      { label: 'Mobile', value: order.customer_mobile },
      { label: 'Email', value: order.customer_email, wide: true },
      { label: 'Transaction ID', value: order.trans_id, wide: true },
      { label: 'Order ID', value: order.merchant_order_token, wide: true }
    ];
  }
}
