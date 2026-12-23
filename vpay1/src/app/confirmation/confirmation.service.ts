import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

import { PfListItem } from '../shared/components';
import { ApiService } from '../shared/services/api.service';
import { ConfirmationOrder, ConfirmationOutcome } from './confirmation.models';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function text(value: unknown): string | null {
  if (typeof value === 'string') {
    return value;
  }
  return typeof value === 'number' ? String(value) : null;
}

/** Public payment result page: loading, outcome and the detail rows. */
@Injectable({ providedIn: 'root' })
export class ConfirmationService {
  private readonly api = inject(ApiService);

  /** The order, or null when the API has no transaction for this token. */
  load(id: string): Observable<ConfirmationOrder | null> {
    return this.api
      .get<unknown>(`merchant/callback/confirmation/${encodeURIComponent(id)}`, null, {
        skipAuth: true,
        skipAuthRefresh: true,
        skipErrorToast: true,
        skipMerchantScope: true,
      })
      .pipe(map((response) => (response.status === false ? null : this.toOrder(response.data))));
  }

  outcome(order: ConfirmationOrder): ConfirmationOutcome {
    const status = order.status.toUpperCase();
    if (status === 'CAPTURED') {
      return { tone: 'success', title: 'Success' };
    }
    if (status === 'FAILED' || status === 'FAIL') {
      return { tone: 'failed', title: 'Failed' };
    }
    if (status === 'PENDING') {
      return { tone: 'pending', title: 'Pending' };
    }
    if (status === 'INPROGRESS') {
      return { tone: 'pending', title: 'In progress' };
    }
    return { tone: 'pending', title: order.status || 'Pending' };
  }

  details(order: ConfirmationOrder): PfListItem[] {
    const name = [order.customer_first_name, order.customer_last_name]
      .filter((part): part is string => !!part)
      .join(' ');
    return [
      { label: 'Status', value: order.status, type: 'badge', badgeDomain: 'payment' },
      {
        label: 'Amount',
        value: order.amount,
        type: 'money',
        currency: order.currency ?? undefined,
      },
      { label: 'Name', value: name || null },
      { label: 'Mobile', value: order.customer_mobile },
      { label: 'Email', value: order.customer_email },
      { label: 'Transaction ID', value: order.trans_id, type: 'code', copyable: true },
      { label: 'Order ID', value: order.merchant_order_token, type: 'code', copyable: true },
      { label: 'Acquirer', value: order.acquirer_name },
    ];
  }

  private toOrder(data: unknown): ConfirmationOrder | null {
    if (!isRecord(data)) {
      return null;
    }
    const amount = typeof data['amount'] === 'number' ? data['amount'] : Number(data['amount']);
    return {
      status: text(data['status']) ?? '',
      amount: Number.isFinite(amount) ? Math.round(amount) : 0,
      currency: text(data['currency']),
      customer_first_name: text(data['customer_first_name']),
      customer_last_name: text(data['customer_last_name']),
      customer_mobile: text(data['customer_mobile']),
      customer_email: text(data['customer_email']),
      trans_id: text(data['trans_id']),
      merchant_order_token: text(data['merchant_order_token']),
      acquirer_name: text(data['acquirer_name']),
    };
  }
}
