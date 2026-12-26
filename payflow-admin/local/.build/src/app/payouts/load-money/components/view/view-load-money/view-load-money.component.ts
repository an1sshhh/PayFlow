import { Component, OnInit, OnChanges, SimpleChanges, inject, ChangeDetectorRef, input, output } from '@angular/core';

import { ApiService } from '../../../../../shared/services/api.service';
import { environment } from '../../../../../../environments/environment';

interface LoadMoneyTransaction {
  merchant: string;
  payment_mode: string;
  recharge_amount: number | string;
  frequency?: string;
  weekStartDay?: string;
  recharge_count?: number | string;
  start_date?: string;
  end_date?: string;
  status: boolean;
  created_at?: string;
  createdAt?: string;
  maxAmount?: number;
  maxTxnCount?: number;
}

@Component({
  selector: 'app-view-load-money',
  standalone: true,
  imports: [],
  templateUrl: './view-load-money.component.html',
  styleUrl: './view-load-money.component.scss'
})
export class ViewLoadMoneyComponent implements OnInit, OnChanges {
  readonly transactionId = input<any>();
  readonly transaction = input<any>();
  readonly close = output<void>(); //NOSONAR

  private readonly ApiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  API_URL = environment.apiUrl;

  payout: LoadMoneyTransaction | null = null;
  isLoading = true;

  ngOnInit(): void {
    const transaction = this.transaction();
    const transactionId = this.transactionId();
    console.log('Initializing ViewLoadMoneyComponent with transaction:', transaction, 'transactionId:', transactionId);
    if (transaction) {
      // If whole transaction is passed, normalize and use it
      this.payout = this.normalizeTransaction(transaction);
      console.log('Using provided transaction (normalized):', this.payout);
      this.isLoading = false;
      this.cdr.detectChanges();
    } else if (transactionId) {
      // Fallback to loading by ID if only ID is provided
      this.loadTransaction();
    } else {
      this.isLoading = false;
    }
  }

  ngOnChanges(changes: SimpleChanges): void {

    // Check if transaction input changed
    if (changes['transaction'] && !changes['transaction'].firstChange) {
      if (changes['transaction'].currentValue) {
        this.payout = this.normalizeTransaction(changes['transaction'].currentValue);
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    }

    // Check if transactionId input changed
    if (changes['transactionId'] && !changes['transactionId'].firstChange) {
      if (changes['transactionId'].currentValue && !this.transaction()) {
        this.loadTransaction();
      }
    }
  }

  loadTransaction(): void {
    const transactionId = this.transactionId();
    if (!transactionId) {
      this.isLoading = false;
      return; // NOSONAR
    }

    this.isLoading = true;
    // Use server route for payout config by id (load_moneys alias)
    this.ApiService.get(`${this.API_URL}/load_moneys/byid/${transactionId}`).subscribe({
      next: (res: any) => {
        // API may return the object directly or under data - normalize shape
        const raw = res?.data || res || null;
        this.payout = raw ? this.normalizeTransaction(raw) : null;
        console.log('Loaded transaction (normalized):', this.payout, 'raw:', raw);
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error('Error loading transaction:', err);
        this.payout = null;
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }


  onClose(): void {
    // TODO: The 'emit' function requires a mandatory void argument
    this.close.emit();
  }

  // Helper: keep mapping logic inside class for type safety
  normalizeTransaction(tx: any): LoadMoneyTransaction {
    console.log('Normalizing transaction:', tx);
    const src = tx?.data || tx || {};



    return {
      merchant: this.coerceString(src.merchant || src.merchant_name || src.name),
      payment_mode: this.coerceString(src.payment_mode || src.paymentMode),
      recharge_amount: src.amount ?? '',
      frequency: this.coerceString(src.frequency),
      weekStartDay: this.coerceString(src.weekStartDay ?? src.week_day ?? src.weekDay),
      recharge_count: src.count ?? src.count ?? '',
      start_date: this.formatDate(src.start_date || src.startDate, 'DD-MM-YYYY'),
      end_date: this.formatDate(src.end_date || src.endDate, 'DD-MM-YYYY'),
      status: src.status ?? false,
      created_at: this.formatDate(src.created_at || src.createdAt, 'DD-MM-YYYY HH:mm:ss'),
      maxAmount: src.maxAmount ?? '-',
      maxTxnCount: src.maxTxnCount ?? '-'
    };
  }


  coerceString(v: any): string {
    if (v === null || v === undefined) return '';
    return typeof v === 'string' ? v : String(v);
  }

  formatDate(value: any, format: string): string {
    if (value === null || value === undefined || value === '') return '';
    let date: Date;
    if (value instanceof Date) {
      date = value;
    } else {
      date = new Date(value);
      if (Number.isNaN(date.getTime())) {
        const num = Number(value);
        if (!Number.isNaN(num)) date = new Date(num);
      }
    }
    if (Number.isNaN(date.getTime())) return this.coerceString(value);

    const pad = (n: number) => n.toString().padStart(2, '0');
    const dd = pad(date.getDate());
    const mm = pad(date.getMonth() + 1);
    const yyyy = date.getFullYear();
    const hh = pad(date.getHours());
    const min = pad(date.getMinutes());
    const ss = pad(date.getSeconds());

    return format
      .replace('DD', dd)
      .replace('MM', mm)
      .replace('YYYY', yyyy.toString())
      .replace('HH', hh)
      .replace('mm', min)
      .replace('ss', ss);
  }


}

// Helper: keep mapping logic outside class for easier testing