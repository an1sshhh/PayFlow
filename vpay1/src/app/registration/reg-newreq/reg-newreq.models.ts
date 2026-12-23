/** Registrations > New Requests: merchant_registration records and request bodies. */

export const NEW_REQUEST_STATUSES = ['UNAPPROVED', 'UNDER APPROVED'] as const;
export type NewRequestStatus = (typeof NEW_REQUEST_STATUSES)[number];
/** Status filter: "All" = every new request (UNAPPROVED + UNDER APPROVED). */
export type NewRequestStatusFilter = 'All' | NewRequestStatus;

/** Country / state / city arrive as a plain string or as an object. */
export interface RegistrationPlace {
  name?: string;
  emoji?: string;
}

export interface RegistrationContact {
  name?: string;
  designation?: string;
  phone_number?: string;
  email_id?: string;
}

export interface RegistrationDocument {
  name?: string;
  desc?: string;
  description?: string;
  code?: string;
  attachment?: string;
}

/** List record (POST base/filter, model merchant_registration). */
export interface MerchantRegistration {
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

/** Full record (POST base/find/data/byid). */
export interface RegistrationDetail extends MerchantRegistration {
  company_website?: string;
  kyc_documents?: RegistrationDocument[];
  business_type?: string;
  business_category?: string;
  website?: string;
  address?: string;
  city?: string | RegistrationPlace | null;
  state?: string | RegistrationPlace | null;
  country?: string | RegistrationPlace | null;
  area_code?: string;
  monthly_transactions?: string;
  employees?: string;
  current_gatewaye?: string;
  isstartup?: string;
  bank_acc_number?: string;
  bank_acc_holder_name?: string;
  bank_ifsc?: string;
  gst_number?: string;
  pan_card?: string;
  pan_card_holder?: string;
  contacts?: RegistrationContact[] | string | null;
  about_company?: string;
  about_us?: string;
  contact_us?: string;
  privacy_policy?: string;
  tandc?: string;
  cancellation_refund_policy?: string;
}

/** Table row of the New Requests list. */
export interface RegistrationRow {
  id: string;
  name: string;
  companyName: string;
  email: string;
  phone: string;
  approverStatus: string;
  active: boolean;
}

export interface RegistrationFilters {
  status: NewRequestStatusFilter;
  email: string;
  companyName: string;
}

/** Generic list body of POST base/filter. */
export interface RegistrationFilterBody {
  model: 'merchant_registration';
  filters: Record<string, unknown>;
  sortby: string;
  page: number;
  pagesize: number;
  sortdirection: number;
  search: string;
  fields: string[];
}

export interface RegistrationList {
  items: MerchantRegistration[];
}

/** Body of POST base/find/data/byid. */
export interface RegistrationFindBody {
  id: string;
  model: 'merchant_registration';
  fields: string[];
}

/** Record of POST merchant/merchant/documents_by_type. */
export interface DocumentTypeRecord {
  business_type?: string;
  document_data?: Array<{
    documentname?: string;
    name?: string;
    description?: string;
    desc?: string;
    code?: string;
  }>;
}

export interface DocumentUploadResult {
  filename?: string;
}

/** One editable row of the Document Verification tab. */
export interface DocumentRow {
  name: string;
  desc: string;
  code: string;
  attachment: string;
}
