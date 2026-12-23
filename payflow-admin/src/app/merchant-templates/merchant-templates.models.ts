import { FormControl, FormGroup } from '@angular/forms';

/**
 * Masters > Merchant SL Templates: hosted payment page templates a merchant can be given.
 *
 * Planned endpoints (not served by the PayFlow API yet):
 *   POST base/filter          { model: 'merchant_templates', filters: { id?: '/x/', itemName?: '/x/' },
 *                               sortby: 'createdAt', page, pagesize, sortdirection: -1, fields }
 *   POST base/find/data/byid  { model: 'merchant_templates', id, fields }
 *   POST base/create          { model: 'merchant_templates', data: { id, itemName, _id? } }
 *                               (update when `_id` is sent)
 */

export const MERCHANT_TEMPLATES_MODEL = 'merchant_templates';

export type TemplateMode = 'create' | 'view' | 'edit';

/** Stored record: `_id` is the database key, `id` the business template id. */
export interface MerchantTemplate {
  _id: string;
  id?: string;
  itemName?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface MerchantTemplateList {
  items?: MerchantTemplate[];
  total?: number;
  pagination?: { totalItems?: number };
}

/** Table row: `id` = `_id` (API calls), `templateId` = business id (display). */
export interface MerchantTemplateRow {
  id: string;
  templateId: string;
  itemName: string;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface MerchantTemplateFilters {
  id: string;
  itemName: string;
}

export interface MerchantTemplateFilterBody {
  model: typeof MERCHANT_TEMPLATES_MODEL;
  filters: Record<string, string>;
  sortby: string;
  page: number;
  pagesize: number;
  sortdirection: 1 | -1;
  fields: string[];
}

export interface MerchantTemplateFindBody {
  model: typeof MERCHANT_TEMPLATES_MODEL;
  id: string;
  fields: string[];
}

export interface MerchantTemplateData {
  id: string;
  itemName: string;
  _id?: string;
}

export interface MerchantTemplateSaveBody {
  model: typeof MERCHANT_TEMPLATES_MODEL;
  data: MerchantTemplateData;
}

export type MerchantTemplateForm = FormGroup<{
  id: FormControl<string>;
  itemName: FormControl<string>;
}>;
