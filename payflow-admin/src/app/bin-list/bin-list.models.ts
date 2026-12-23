/**
 * Masters > Bin List: the card BIN (issuer identification number) table used to look up a
 * card's type, brand and issuing bank.
 *
 * Planned endpoint (not served by the PayFlow API yet):
 *   POST base/filter   { model: 'binlist', filters, sortby, page (0-based), pagesize, sortdirection, fields }
 *                      -> data: { items: BinRecord[] }, pagination: { totalItems, ... }
 */

/** One BIN record as the API returns it. */
export interface BinRecord {
  _id: string;
  digits?: number | string | null;
  type?: string | null;
  brand?: string | null;
  bank?: string | null;
  updatedAt?: string | null;
}

/** A BIN record as the table shows it (missing values read "NA"). */
export interface BinRow {
  _id: string;
  digits: string;
  type: string;
  brand: string;
  bank: string;
  updatedAt: string | null;
}

/** The three filter inputs. */
export interface BinListFilters {
  digits: string;
  type: string;
  brand: string;
}

/** Filters sent to the list endpoint: `type` / `brand` are `/text/` patterns. */
export interface BinListFilterQuery {
  digits?: number | string;
  type?: string;
  brand?: string;
}

/** Body of POST base/filter. */
export interface BinListFilterBody {
  model: 'binlist';
  filters: BinListFilterQuery;
  sortby: string;
  page: number;
  pagesize: number;
  sortdirection: 1 | -1;
  fields: string[];
}

export interface BinListFilterData {
  items?: BinRecord[];
  total?: number;
}

export interface BinListPage {
  rows: BinRow[];
  total: number;
}
