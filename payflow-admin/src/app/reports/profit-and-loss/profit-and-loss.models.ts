/**
 * Profit and Loss report: the parts without a PayFlow endpoint yet (planned, see
 * shared/utils/api-pending.util.ts).
 */

/** One sub-allocation of a share ('Add Sub' row of Set Proration). */
export interface ProrationSubShare {
  subShareName: string;
  /** Percentage, 0-100 with at most 2 decimals. */
  subProfit: number | null;
}

/** One share of the profit (a row of Set Proration). */
export interface ProrationShare {
  shareName: string;
  /** Percentage, 0-100 with at most 2 decimals. */
  profit: number | null;
  subShares: ProrationSubShare[];
}

/** The saved proration (`GET base/getpro/info/proration`). */
export interface Proration {
  id: string | null;
  shares: ProrationShare[];
}

/** Body of `POST base/createProration/proration` (field names of the planned endpoint). */
export interface SaveProrationRequest {
  type: 'proration';
  _id?: string;
  data: {
    share_name: string;
    profit: string;
    sub_set_proration: { sub_share_name: string; sub_profit: string }[];
  }[];
}

/** The longest export the page builds in the browser (pages of 100 payments). */
export const PNL_EXPORT_MAX_PAGES = 50;
export const PNL_EXPORT_PAGE_SIZE = 100;
