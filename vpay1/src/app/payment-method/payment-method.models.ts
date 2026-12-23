/**
 * Masters > Payment Methods: table rows, filters and form configuration of the tabs.
 * API shapes are in shared/models (payment-method-master.model.ts). Endpoints (CONTRACT.md
 * sections 13.20, 13.21), all relative to /core:
 *
 *   GET    payment-methods/:kind                    list (page, limit, search, active, cardType, sort)
 *   GET    payment-methods/:kind/options            active entries, not paginated
 *   POST   payment-methods/:kind                    create (201)
 *   PATCH  payment-methods/:kind/:id                edit, activate / deactivate (no DELETE)
 *   GET    payment-methods/:kind/:id/logo           logo bytes (fetched as a blob, shown as an object URL)
 *   PUT    payment-methods/:kind/:id/logo           multipart field "logo" (png / jpeg / webp, 200 KB)
 *   DELETE payment-methods/:kind/:id/logo           remove the logo
 *   GET    payment-methods/bins                     list (page, limit, search, country, active, sort)
 *   POST   payment-methods/bins                     create (201)
 *   PATCH  payment-methods/bins/:id                 edit, activate / deactivate
 *   DELETE payment-methods/bins/:id                 hard delete
 *   POST   payment-methods/bins/upload              multipart field "file" (CSV, all or nothing)
 */

import {
  PaymentMethodCardType,
  Pagination,
  PaymentMethodKind,
  SelectOption,
} from '../shared/models';

/** Tabs of the page, in the reference order. */
export type PaymentMethodTab = 'debitcard' | 'creditcard' | 'upi' | 'wallets' | 'banks' | 'bin-map';

/** The edit form serves the four masters and the BIN ranges. */
export type EditEntityType = PaymentMethodKind | 'bins';

/** Row of the card / UPI / wallet / bank tables. */
export interface MethodRow {
  id: string;
  code: string;
  name: string;
  hasLogo: boolean;
  /** Changes when the record changes: the logo cache key. */
  updatedAt: string;
  active: boolean;
  statusLabel: StatusLabel;
  /** Banks only. */
  popular: boolean;
  popularLabel: 'Yes' | 'No';
  cardType: PaymentMethodCardType | null;
}

/** Row of the BIN mapping table. */
export interface BinRow {
  id: string;
  country: string;
  countryName: string;
  binFrom: string;
  binTo: string;
  bankCode: string;
  /** Bank master name when the code matches one, else the code. */
  bankName: string;
  cardType: string;
  active: boolean;
  statusLabel: StatusLabel;
}

export type StatusLabel = 'Active' | 'Inactive';

/** Filter bar of the card / UPI / wallet / bank tabs. */
export interface MethodFilters {
  /** Code or name contains. */
  search: string;
  /** 'true' / 'false', null = all. */
  status: string | null;
}

/** Filter bar of the BIN mapping tab. */
export interface BinFilters {
  /** Bank code, card type or BIN from contains. */
  search: string;
  /** ISO-2, null = all. */
  country: string | null;
  status: string | null;
}

export interface ListResult<T> {
  rows: T[];
  pagination: Pagination | null;
}

/** A row-level problem of a rejected BIN CSV upload. */
export interface BinUploadIssue {
  /** Position in the issue list (table row key). */
  id: string;
  /** "Row 3", or "File" for problems with the whole file. */
  where: string;
  /** CSV column (country, bank, type, bin_from, bin_to), empty when none. */
  column: string;
  message: string;
}

// ── Edit form configuration (reference: PaymentMethodConfigService + CommonEditComponent) ──

export type EditFieldType = 'text' | 'select' | 'image' | 'textarea' | 'switch';

export interface EditFieldValidation {
  minLength?: number;
  maxLength?: number;
  pattern?: string;
}

export interface EditFieldConfig {
  /** Form control name = the API field (issues map straight onto it). */
  key: string;
  label: string;
  type: EditFieldType;
  placeholder?: string;
  hint?: string;
  required?: boolean;
  disabled?: boolean;
  defaultValue?: string | boolean;
  options?: ReadonlyArray<SelectOption<string | boolean>>;
  validation?: EditFieldValidation;
  errorMessages?: Record<string, string>;
}

export interface EntityConfig {
  entityType: EditEntityType;
  /** Singular noun for buttons and messages (e.g. "Card", "UPI Provider"). */
  entityLabel: string;
  fields: EditFieldConfig[];
  /** Recommended logo size shown under the upload button. */
  imagePreviewSize?: string;
}

/** Value of the generic edit form: field key -> text or boolean. */
export type EditFormValue = Record<string, string | boolean>;

/** What the edit form needs to save. */
export interface EditSaveRequest {
  config: EntityConfig;
  value: EditFormValue;
  /** Value the form opened with (edit): only changed fields are sent. */
  initial: EditFormValue | null;
  /** New logo, null = keep. */
  logo: File | null;
  /** Remove the stored logo (ignored when a new logo is chosen). */
  removeLogo: boolean;
  /** Record id when editing, null when creating. */
  id: string | null;
  /** Card type of the cards tab. */
  cardType: PaymentMethodCardType | null;
}

/** Outcome of a save: the record id and a logo step that failed after the record was saved. */
export interface EditSaveResult {
  id: string;
  /** True when nothing was sent (no field changed, no logo change). */
  unchanged: boolean;
  /** Set when the record was saved but the logo upload / removal failed. */
  logoError: string | null;
}

/** Record opened in the edit form (null = create). */
export interface EditEntity {
  id: string;
  value: EditFormValue;
  /** Stored logo shown in the form (object URL owned by the list), empty when none. */
  logoUrl: string;
  hasLogo: boolean;
}

/** Field-level message for a 409 the edit form shows on a control. */
export interface ConflictMessage {
  field: string;
  message: string;
}

/**
 * A sentence-case label as it reads mid-sentence: "Debit card" -> "debit card", while
 * acronyms stay ("UPI provider", "BIN mapping").
 */
export function inSentence(label: string): string {
  return /^[A-Z][a-z]/.test(label) ? label.charAt(0).toLowerCase() + label.slice(1) : label;
}
