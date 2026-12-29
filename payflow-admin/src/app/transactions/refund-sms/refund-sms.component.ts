import { Component, Input, ChangeDetectorRef, output } from '@angular/core';
import { badgeText } from '../../ui/data';
import { PfButtonComponent, PfModalActionsComponent } from '../../ui/layout';
import { PfIconComponent } from '../../ui/icon/icon.component';
import { currencyLabel } from '../transaction-status';

interface RefundResponse {
  id?: string;
  status: boolean;
  status_code?: string;
  acquirer_status_code?: string;
  message?: string;
  amount?: number;
  transaction_id?: string;
  refund_id?: string;
  timestamp?: string;
  currency?: string | undefined;
  curr_code?: string;
}

@Component({
  selector: 'app-refund-sms',
  standalone: true,
  imports: [PfButtonComponent, PfIconComponent, PfModalActionsComponent],
  templateUrl: './refund-sms.component.html',
  styleUrl: './refund-sms.component.scss'
})
export class RefundSmsComponent {
  constructor(private readonly cdr: ChangeDetectorRef) {}
  
  // TODO: Skipped for migration because:
  //  This input is used in a control flow expression (e.g. `@if` or `*ngIf`)
  //  and migrating would break narrowing currently.
  @Input() refund_message: string = '';
  // TODO: Skipped for migration because:
  //  This input is used in a control flow expression (e.g. `@if` or `*ngIf`)
  //  and migrating would break narrowing currently.
  @Input() refundResponse: RefundResponse | null = null;
  readonly closePopup = output<void>();
  readonly closeAll = output<void>();

  // Status code mapping for user-friendly messages
  // For error statuses (REFUND_FAILED, REFUND_REJECTED, REFUND_UNAVAILABLE), description is set to null
  // to prioritize API error messages over generic fallback messages
  private statusMessages: { [key: string]: { title: string, description: string | null, type: 'success' | 'warning' | 'error' | 'info' } } = {
    'REFUNDED': {
      title: 'Refund successful',
      description: 'Your refund has been processed successfully and will be credited to your account soon.',
      type: 'success'
    },
    'PARTIAL_REFUNDED': {
      title: 'Partial refund successful', 
      description: 'Your partial refund has been processed successfully and will be credited to your account soon.',
      type: 'success'
    },
    'REFUND_PENDING': {
      title: 'Refund processing',
      description: 'Your refund request is being processed. You will be notified once completed.',
      type: 'warning'
    },
    'REFUND_FAILED': {
      title: 'Refund failed',
      description: null, // Use API message first, fallback to generic message
      type: 'error'
    },
    'REFUND_REJECTED': {
      title: 'Refund rejected',
      description: null, // Use API message first, fallback to generic message
      type: 'error'
    },
    'REFUND_UNAVAILABLE': {
      title: 'Refund service unavailable',
      description: null, // Use API message first, fallback to generic message
      type: 'error'
    }
  };

  get statusInfo() {
    if (this.refundResponse?.status_code) {
      const statusConfig = this.statusMessages[this.refundResponse.status_code];
      
      if (statusConfig) {
        // If description is null (for error statuses), prioritize API message with generic fallback
        const description = statusConfig.description !== null 
          ? statusConfig.description 
          : this.getErrorDescription();
        
        return {
          title: statusConfig.title,
          description: description,
          type: statusConfig.type
        };
      }
      
      // Fallback for unknown status codes
      return {
        title: badgeText(this.refundResponse.status_code),
        description: this.refund_message || 'Refund status updated.',
        type: this.refundResponse.status ? 'success' : 'error'
      };
    }
    
    return {
      title: 'Refund status',
      description: this.refund_message || 'Refund process completed.',
      type: this.refundResponse?.status ? 'success' : 'error' as 'success' | 'warning' | 'error' | 'info'
    };
  }

  /**
   * Get error description with priority:
   * 1. API error message from refundResponse.message
   * 2. API error message from refund_message input
   * 3. Generic fallback message
   */
  private getErrorDescription(): string {
    // Priority 1: Use message from refundResponse object
    if (this.refundResponse?.message && this.refundResponse.message.trim() !== '') {
      return this.refundResponse.message;
    }
    
    // Priority 2: Use message from refund_message input
    if (this.refund_message && this.refund_message.trim() !== '') {
      return this.refund_message;
    }
    
    // Priority 3: Generic fallback based on status code
    const statusCode = this.refundResponse?.status_code;
    if (statusCode === 'REFUND_FAILED') {
      return 'Unable to process your refund at this time. Please contact customer support for assistance.';
    } else if (statusCode === 'REFUND_REJECTED') {
      return 'Your refund request was not approved. Please contact customer support for more details.';
    } else if (statusCode === 'REFUND_UNAVAILABLE') {
      return 'Refund service is currently not available. Please try again later or contact support.';
    }
    
    // Ultimate fallback
    return 'Unable to process your refund at this time. Please contact customer support for assistance.';
  }

  get formattedAmount(): string {
    if (this.refundResponse?.amount) {
      return (this.refundResponse.amount / 100).toFixed(2);
    }
    return '0.00';
  }

  get currencySymbol(): string {
    const currency = this.refundResponse?.currency || this.refundResponse?.curr_code || '';
    
    const currencySymbols: { [key: string]: string } = {
      'INR': '₹',
      'USD': '$',
      'EUR': '€',
      'GBP': '£',
      'AUD': 'A$',
      'CAD': 'C$',
      'SGD': 'S$',
      'JPY': '¥',
      'CNY': '¥',
      'AED': 'د.إ',
      'SAR': '﷼',
      'QAR': 'ق.ر',
      'KWD': 'د.ك',
      'BHD': '.د.ب',
      'OMR': 'ر.ع.',
      'JOD': 'د.ا',
      'LBP': 'ل.ل',
      'EGP': 'ج.م',
      'PKR': '₨',
      'BDT': '৳',
      'LKR': '₨',
      'NPR': '₨',
      'MYR': 'RM',
      'THB': '฿',
      'PHP': '₱',
      'IDR': 'Rp',
      'VND': '₫',
      'KRW': '₩',
      'TRY': '₺',
      'RUB': '₽',
      'ZAR': 'R',
      'BRL': 'R$',
      'MXN': '$',
      'CHF': 'Fr',
      'SEK': 'kr',
      'NOK': 'kr',
      'DKK': 'kr'
    };

    return currencySymbols[currency.toUpperCase()] || currency.toUpperCase() + ' ';
  }

  readonly currencyLabel = currencyLabel;

  get currencyCode(): string {
    const currency = this.refundResponse?.currency || this.refundResponse?.curr_code || 'INR';
    return currency.toUpperCase();
  }

  get refundDateTime(): string {
    if (this.refundResponse?.timestamp) {
      return new Date(this.refundResponse.timestamp).toLocaleString();
    }
    return new Date().toLocaleString();
  }

  closeAllModals() {
    // TODO: The 'emit' function requires a mandatory void argument
    this.closeAll.emit();
    this.cdr.detectChanges();
  }
}
