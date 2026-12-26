import { Component, OnInit, inject, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../environments/environment';

@Component({
  selector: 'app-confirmation',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="confirmation-container">
      @if (!loading) {
        <div class="card">
          @if (!orderData) {
            <div class="error-state">
              <div class="icon-circle error">
                <span class="icon">✗</span>
              </div>
              <h1>Order Not Found</h1>
              <p>No transaction found with token: {{ orderId }}</p>
              <p>This might be a test booking that hasn't been processed yet.</p>
            </div>
          }
          @if (orderData) {
            <div class="success-state">
              <div class="icon-circle" [ngClass]="getStatusClass()">
                <span class="icon">{{ getStatusIcon() }}</span>
              </div>
              <h1 [style.color]="getStatusColor()">{{ getStatusText() }}</h1>
              <table class="details-table">
                <tr>
                  <td><strong>Status</strong></td>
                  <td>{{ orderData.status }}</td>
                </tr>
                <tr>
                  <td><strong>Amount</strong></td>
                  <td>{{ orderData.amount / 100 | number:'1.2-2' }}</td>
                </tr>
                <tr>
                  <td><strong>Name</strong></td>
                  <td>{{ orderData.customer_first_name }} {{ orderData.customer_last_name }}</td>
                </tr>
                <tr>
                  <td><strong>Mobile</strong></td>
                  <td>{{ orderData.customer_mobile }}</td>
                </tr>
                <tr>
                  <td><strong>Email</strong></td>
                  <td>{{ orderData.customer_email }}</td>
                </tr>
                <tr>
                  <td><strong>Transaction Id</strong></td>
                  <td>{{ orderData.trans_id }}</td>
                </tr>
                <tr>
                  <td><strong>Order Id</strong></td>
                  <td>{{ orderData.merchant_order_token }}</td>
                </tr>
                <tr>
                  <td><strong>Acquirer Name</strong></td>
                  <td>{{ orderData.acquirer_name }}</td>
                </tr>
              </table>
            </div>
          }
        </div>
      }
    
      @if (loading) {
        <div class="spinner">
          <div class="spinner-border"></div>
          <p>Loading...</p>
        </div>
      }
    </div>
    `,
  styles: [`
    .confirmation-container {
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #EBF0F5;
      padding: 40px 20px;
      font-family: 'Nunito Sans', 'Helvetica Neue', sans-serif;
    }

    .card {
      background: white;
      padding: 60px;
      border-radius: 8px;
      box-shadow: 0 2px 10px rgba(0, 0, 0, 0.1);
      max-width: 600px;
      width: 100%;
      text-align: center;
    }

    .icon-circle {
      width: 200px;
      height: 200px;
      border-radius: 50%;
      background: #F8FAF5;
      display: flex;
      align-items: center;
      justify-content: center;
      margin: 0 auto 30px;
    }

    .icon-circle.success {
      background: #F8FAF5;
    }

    .icon-circle.error {
      background: #edf2f7;
    }

    .icon-circle.pending {
      background: #FFF8E1;
    }

    .icon {
      font-size: 100px;
      line-height: 1;
    }

    .icon-circle.success .icon {
      color: #9ABC66;
    }

    .icon-circle.error .icon {
      color: #263e59;
    }

    .icon-circle.pending .icon {
      color: orange;
    }

    h1 {
      font-weight: 900;
      font-size: 40px;
      margin: 20px 0 10px;
    }

    p {
      color: #404F5E;
      font-size: 18px;
      margin: 10px 0;
    }

    .details-table {
      margin: 30px auto 0;
      width: 100%;
      max-width: 500px;
      text-align: left;
    }

    .details-table td {
      padding: 12px 15px;
      border-bottom: 1px solid #eee;
    }

    .details-table tr:last-child td {
      border-bottom: none;
    }

    .details-table td:first-child {
      color: #666;
      width: 45%;
    }

    .details-table td:last-child {
      color: #333;
      font-weight: 500;
    }

    .spinner {
      text-align: center;
      color: #666;
    }

    .spinner-border {
      width: 50px;
      height: 50px;
      border: 4px solid #f3f3f3;
      border-top: 4px solid #3498db;
      border-radius: 50%;
      animation: spin 1s linear infinite;
      margin: 0 auto 20px;
    }

    @keyframes spin {
      0% { transform: rotate(0deg); }
      100% { transform: rotate(360deg); }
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
    if (status === 'FAILED' || status === 'FAIL') return 'error';
    return 'pending';
  }

  getStatusIcon(): string {
    if (!this.orderData) return '';
    
    const status = this.orderData.status?.toUpperCase();
    if (status === 'CAPTURED') return '✓';
    if (status === 'FAILED' || status === 'FAIL') return '✗';
    return '!';
  }

  getStatusText(): string {
    if (!this.orderData) return '';
    
    const status = this.orderData.status?.toUpperCase();
    if (status === 'CAPTURED') return 'Success';
    if (status === 'FAILED' || status === 'FAIL') return 'Failed';
    if (status === 'PENDING') return 'Pending';
    if (status === 'INPROGRESS') return 'In Progress';
    return status;
  }

  getStatusColor(): string {
    if (!this.orderData) return '#333';
    
    const status = this.orderData.status?.toUpperCase();
    if (status === 'CAPTURED') return '#88B04B';
    if (status === 'FAILED' || status === 'FAIL') return '#263e59';
    return 'orange';
  }
}
