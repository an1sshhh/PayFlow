import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';

import { ApiResponse, Currency, SelectOption } from '../../shared/models/common.model';
import { GatewayTransaction } from '../../shared/models/gateway.model';
import { PendingSettlement, Settlement } from '../../shared/models/settlement.model';
import {
  SETTLEMENT_PAGE_SIZE,
  SettlementFilterValue,
  SettlementsService,
} from '../../settlements/settlements.service';
/**
 * Reports > Settlements. The settlement data is PayFlow's acquirer settlements
 * (`/core/settlements`, CONTRACT 13.12), read through the Payments > Settlements service so both
 * pages make the same calls; this service adds the report's own rows and labels.
 */
@Injectable({ providedIn: 'root' })
export class ReportSettlementsService {
  private readonly settlements = inject(SettlementsService);

  // ── API (same endpoints as Payments > Settlements) ──────────────────────

  settled(
    filters: SettlementFilterValue,
    page: number,
    limit = SETTLEMENT_PAGE_SIZE,
  ): Observable<ApiResponse<Settlement[]>> {
    return this.settlements.list(this.settlements.settledQuery(filters, page, limit));
  }

  pending(currency: Currency): Observable<PendingSettlement[]> {
    return this.settlements
      .pending(currency)
      .pipe(map((rows) => this.settlements.sortPending(rows)));
  }

  unsettledTransactions(
    gatewayCode: string,
    filters: SettlementFilterValue,
    page: number,
    limit = SETTLEMENT_PAGE_SIZE,
  ): Observable<ApiResponse<GatewayTransaction[]>> {
    return this.settlements.unsettledTransactions(
      gatewayCode,
      this.settlements.unsettledQuery(filters, page, limit),
    );
  }

  acquirerOptions(): Observable<SelectOption[]> {
    return this.settlements.acquirerOptions();
  }

  currencyOptions(): SelectOption<Currency>[] {
    return this.settlements.currencyOptions();
  }

  // ── Labels and rows ─────────────────────────────────────────────────────

  acquirerName(code: string | null | undefined, options: readonly SelectOption[]): string {
    return this.settlements.acquirerName(code, options);
  }

  hasPending(row: PendingSettlement | null): boolean {
    return this.settlements.hasPending(row);
  }

  recordsLabel(shown: number, total: number | null): string {
    return this.settlements.recordsLabel(shown, total);
  }

  emptyMessage(tab: 'unsettled' | 'settled'): string {
    return tab === 'settled'
      ? 'No settled transactions for these filters'
      : 'No unsettled transactions for these filters';
  }
}
