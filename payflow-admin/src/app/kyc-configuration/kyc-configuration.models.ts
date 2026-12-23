/** Configurations > KYC Configuration: the documents a merchant of each business type uploads. */

/** One required (or optional) document of a business type. */
export interface KycDocument {
  documenttype: string;
  selection_type: string;
  documentname: string;
  description: string;
  mandatory: boolean;
}

/** A stored document as it may arrive: `documenttype` is sometimes `{ id }`. */
export interface KycDocumentRecord {
  documenttype?: string | { id?: string } | null;
  selection_type?: string | null;
  documentname?: string | null;
  description?: string | null;
  mandatory?: boolean | null;
}

/** `business_type` arrives as the id, or populated with the business type record. */
export type KycBusinessTypeRef = string | { _id?: string; name?: string } | null;

/** One KYC rule (a business type with its documents) as the API stores it. */
export interface KycRuleRecord {
  _id: string;
  business_type?: KycBusinessTypeRef;
  document_data?: KycDocumentRecord[] | null;
}

/** A rule as the list shows it. */
export interface KycRuleRow {
  id: string;
  businessType: string;
  totalDocuments: number;
}

export interface BusinessType {
  _id: string;
  name: string;
  code?: string;
}

/** Body of the generic list endpoint. */
export interface KycFilterBody {
  model: 'document' | 'businesstypes';
  filters: Record<string, string>;
  sortby: string;
  page: number;
  pagesize: number;
  sortdirection: 1 | -1;
  fields: string[];
  populate?: string[];
}

export interface KycFilterData<T> {
  items?: T[];
  total?: number;
}

export interface KycPage<T> {
  items: T[];
  total: number;
}

/** Body of the single-record read. */
export interface KycFindBody {
  model: 'document';
  id: string;
  fields: string[];
}

/** Body of a save: create, or update when `_id` is present. */
export interface KycSaveBody {
  _id?: string;
  business_type: string;
  document_data: KycDocument[];
}

/** A loaded rule ready for the form. */
export interface KycRuleDetail {
  businessTypeId: string;
  documents: KycDocument[];
}
