/**
 * Masters > Business Type: the business categories a merchant is onboarded under (code, name,
 * image, Active / Suspended).
 *
 * Planned endpoints (generic master-data API, model `businesstypes`):
 *   POST base/filter                { model, filters, sortby, page, pagesize, sortdirection, fields }
 *   POST base/create                { model, data }                  save without a new image
 *   POST base/create/businesstypes  multipart (code, name, status, image, _id?)  save with an image
 *   GET  base/get/image/preview/businesstypes/image/:id             stored image
 */

export const BUSINESS_TYPE_MODEL = 'businesstypes';

/** A business type as the API stores it. `image` is set when an image was uploaded. */
export interface BusinessType {
  _id: string;
  code: string;
  name: string;
  image?: unknown;
  status: boolean;
}

/** A table row. */
export interface BusinessTypeRow {
  _id: string;
  code: string;
  name: string;
  /** URL of the stored image, null when there is none. */
  imageUrl: string | null;
  status: boolean;
  statusLabel: 'Active' | 'Suspended';
}

/** Status filter / form value: the select works with strings. */
export type BusinessTypeStatusValue = 'true' | 'false';

export interface BusinessTypeFilterValue {
  code: string;
  name: string;
  status: BusinessTypeStatusValue | null;
}

/** Body of the list endpoint. Text filters are `/text/` patterns. */
export interface BusinessTypeFilterBody {
  model: typeof BUSINESS_TYPE_MODEL;
  filters: { code?: string; name?: string; status?: boolean };
  sortby: string;
  page: number;
  pagesize: number;
  sortdirection: 1 | -1;
  fields: string[];
}

/** `data` of the list endpoint: `{ items, total? }` or a bare array. */
export interface BusinessTypeListData {
  items?: BusinessType[];
  total?: number;
}

export interface BusinessTypePage {
  rows: BusinessTypeRow[];
  total: number;
}

/** What the add / edit form edits. */
export interface BusinessTypeFormValue {
  code: string;
  name: string;
  status: BusinessTypeStatusValue;
}

/** Body of a JSON save (no new image): creates, or updates the record whose `_id` it carries. */
export interface BusinessTypeSaveBody {
  model: typeof BUSINESS_TYPE_MODEL;
  data: { _id?: string; code: string; name: string; status: boolean };
}
