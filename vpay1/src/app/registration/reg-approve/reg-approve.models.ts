/** Registrations > Check/Approve Request: list records, onboarding data and the approval body. */

export const APPROVE_STATUS_FILTERS = ['ALL REQUESTS', 'UNAPPROVED', 'UNDER APPROVED', 'REJECTED', 'APPROVED'] as const;
export type ApproveStatusFilter = (typeof APPROVE_STATUS_FILTERS)[number];

/** List record (POST base/filter, model merchant_registration). */
export interface ApproveRegistration {
  _id: string;
  fname?: string;
  lname?: string;
  name?: string;
  email?: string;
  email_id?: string;
  phone?: string;
  phone_number?: string;
  company_name?: string;
  status?: boolean | string;
  approver_status?: string;
}

export interface ApproveRegistrationList {
  items: ApproveRegistration[];
}

export interface ApproveRow {
  id: string;
  name: string;
  email: string;
  phone: string;
  companyName: string;
  approverStatus: string;
}

export interface ApproveFilters {
  status: ApproveStatusFilter;
  search: string;
}

/** Generic list body of POST base/filter. */
export interface ApproveFilterBody {
  model: 'merchant_registration';
  filters: Record<string, unknown>;
  sortby: string;
  page: number;
  pagesize: number;
  sortdirection: number;
  search: string;
  fields: string[];
}

/** GET merchant/merchant_onboard/byid/:id - the registration's onboarding answers. */
export interface MerchantOnboardingResponse {
  data?: Record<string, unknown> | null;
  platform_country?: string;
  documents?: { document_data?: unknown[] } | null;
  contacts?: unknown;
}

/** One reviewable field of the registration. */
export interface ApprovalItem {
  /** Position in the decisions form array. */
  index: number;
  /** Label sent to the API as the entry key (e.g. "Email Id"). */
  key: string;
  /** Sentence-case field name shown to the reviewer (e.g. "Email ID"). */
  label: string;
  value: unknown;
  /** Text shown as "Approve Params Value". */
  display: string;
  /** Email ID / phone number / website: whether the registrant verified it. */
  verified: boolean | null;
}

/** One entry of the approval body: `{ "<key>": value, is_approve, is_reject, note }`. */
export type ApprovalEntry = Record<string, unknown> & {
  is_approve: boolean;
  is_reject: boolean;
  note: string;
};

export interface ApprovalDecision {
  approve: boolean;
  reject: boolean;
  note: string;
}

/** POST merchant/merchant/updateApproveRequests */
export interface ApprovalRequestBody {
  id: string;
  data: ApprovalEntry[];
}

export interface ApprovalResult {
  id?: string;
}
