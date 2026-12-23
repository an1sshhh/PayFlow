import { Settlement } from '../../shared/models/settlement.model';

/** 'view' shows the settlement; 'edit' adds the Settlement Actions (type, bank account, note). */
export type SettlementViewAction = 'view' | 'edit';

/** A row of the Settled Transactions tab. */
export interface ReportSettlementRow extends Settlement {
  /** Bank reference of the payout, once recorded ('UTR ID'); null until then. */
  utrId: string | null;
}

/** What the Settlement Details modal opens on. */
export interface SettlementViewTarget {
  id: string;
  gatewayCode: string;
  /** Shown in the modal title: 'Settlement Details - <acquirer>'. */
  acquirerName: string;
  action: SettlementViewAction;
}
