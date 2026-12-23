import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';

import { BadgeTone, PfTableColumn } from '../../shared/components';
import { Pagination, SelectOption } from '../../shared/models';
import { ApiService } from '../../shared/services/api.service';
import {
  APPROVE_STATUS_FILTERS,
  ApprovalDecision,
  ApprovalEntry,
  ApprovalItem,
  ApprovalRequestBody,
  ApprovalResult,
  ApproveFilterBody,
  ApproveFilters,
  ApproveRegistration,
  ApproveRegistrationList,
  ApproveRow,
  ApproveStatusFilter,
  MerchantOnboardingResponse,
} from './reg-approve.models';

const LIST_ENDPOINT = 'base/filter';
const ONBOARDING_ENDPOINT = 'merchant/merchant_onboard/byid';
const APPROVE_ENDPOINT = 'merchant/merchant/updateApproveRequests';

/** Planned endpoints: the page renders its own errors. */
const QUIET = { skipErrorToast: true } as const;

export const REG_APPROVE_PAGE_SIZE = 10;

const LIST_FIELDS = [
  'status', 'fname', 'lname', 'phone', 'email', 'company_name',
  'name', 'email_id', 'phone_number', 'approver_status',
];

/** API field -> label shown to the reviewer (and sent back as the entry key). */
const FIELD_LABELS: Record<string, string> = {
  about_company: 'About Company',
  address: 'Address',
  area_code: 'Area Code',
  bank_acc_holder_name: 'Bank Acc Holder Name',
  bank_acc_number: 'Bank Acc Number',
  bank_ifsc: 'IFSC Code',
  business_category: 'Business Category',
  business_type: 'Business Type',
  city: 'City',
  company_name: 'Company Name',
  country: 'Country',
  current_gatewaye: 'Payment Gateway',
  email_id: 'Email Id',
  employees: 'No of Employees',
  gst_number: 'GST Number',
  isd_code: 'ISD Code',
  isstartup: 'It is a start-up?',
  monthly_transactions: 'Monthly Transactions',
  name: 'Name',
  pan_card: 'PAN Card',
  pan_card_holder: 'PAN Card Holder Name',
  percent: 'Percent',
  phone_number: 'Phone Number',
  state: 'State',
  website: 'Website',
  about_us: 'About US',
  cancellation_refund_policy: 'Cancellation or Refund Policy',
  contact_us: 'Contact US',
  privacy_policy: 'Privacy Policy',
  tandc: 'Terms and Conditions',
};

/** Fields that are not reviewed. */
const SKIPPED_FIELDS = new Set(['_id', 'assigned_to']);

/**
 * Sentence-case labels shown to the reviewer. FIELD_LABELS stays as is: those strings are the
 * entry keys sent back to the API.
 */
const FIELD_DISPLAY_LABELS: Record<string, string> = {
  about_company: 'About company',
  address: 'Address',
  area_code: 'Area code',
  bank_acc_holder_name: 'Bank account holder name',
  bank_acc_number: 'Bank account number',
  bank_ifsc: 'IFSC code',
  business_category: 'Business category',
  business_type: 'Business type',
  city: 'City',
  company_name: 'Company name',
  country: 'Country',
  current_gatewaye: 'Payment gateway',
  email_id: 'Email ID',
  employees: 'Number of employees',
  gst_number: 'GST number',
  isd_code: 'ISD code',
  isstartup: 'Start-up',
  monthly_transactions: 'Monthly transactions',
  name: 'Name',
  pan_card: 'PAN card',
  pan_card_holder: 'PAN card holder name',
  percent: 'Percent',
  phone_number: 'Phone number',
  state: 'State',
  website: 'Website',
  about_us: 'About us',
  cancellation_refund_policy: 'Cancellation or refund policy',
  contact_us: 'Contact us',
  privacy_policy: 'Privacy policy',
  tandc: 'Terms and conditions',
};

/** "monthly_volume" -> "Monthly volume" for fields without a display label. */
function humanizeField(field: string): string {
  const words = field.replace(/_+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : field;
}

/** Verification flags (hidden from the review) and the field each one ticks. */
const VERIFICATION_FLAGS: Record<string, string> = {
  email_verified: 'email_id',
  phone_verified: 'phone_number',
  website_verified: 'website',
};

/** Sentence-case labels of the status filter (the values stay the API's). */
const APPROVE_STATUS_LABELS: Record<ApproveStatusFilter, string> = {
  'ALL REQUESTS': 'All statuses',
  UNAPPROVED: 'Unapproved',
  'UNDER APPROVED': 'Under approval',
  REJECTED: 'Rejected',
  APPROVED: 'Approved',
};

export const APPROVE_STATUS_OPTIONS: SelectOption<ApproveStatusFilter>[] = APPROVE_STATUS_FILTERS.map((status) => ({
  value: status,
  label: APPROVE_STATUS_LABELS[status],
}));

export const APPROVE_STATUS_TONES: Partial<Record<string, BadgeTone>> = {
  UNAPPROVED: 'warning',
  APPROVED: 'success',
  REJECTED: 'navy',
  'UNDER APPROVED': 'info',
};

/** Requests already decided cannot be reviewed again. */
export const CLOSED_STATUSES = ['APPROVED', 'REJECTED', ''];

export const APPROVE_COLUMNS: PfTableColumn<ApproveRow>[] = [
  { key: 'name', label: 'Name' },
  { key: 'email', label: 'Email', hideOn: 'mobile' },
  { key: 'phone', label: 'Phone', hideOn: 'tablet' },
  { key: 'companyName', label: 'Company name' },
  { key: 'approverStatus', label: 'Status', type: 'badge', badgeMapping: APPROVE_STATUS_TONES },
  { key: 'actions', label: '', type: 'action', align: 'right' },
];

/** Characters a rejection note may not contain. */
export const NOTE_PATTERN = /^[^{}[\]]*$/;

@Injectable({ providedIn: 'root' })
export class RegApproveService {
  private readonly api = inject(ApiService);

  // ── List ────────────────────────────────────────────────────────────────

  list(
    filters: ApproveFilters,
    page: number,
    limit: number,
  ): Observable<{ rows: ApproveRow[]; pagination: Pagination | null }> {
    return this.api.post<ApproveRegistrationList>(LIST_ENDPOINT, this.listBody(filters, page, limit), QUIET).pipe(
      map((response) => ({
        rows: (response.data?.items ?? []).map((item) => this.toRow(item)),
        pagination: response.pagination ?? null,
      })),
    );
  }

  /** "ALL REQUESTS" = no status filter; the search matches name, email or phone. */
  listBody(filters: ApproveFilters, page: number, limit: number): ApproveFilterBody {
    const query: Record<string, unknown> = {};
    if (filters.status !== 'ALL REQUESTS') {
      query['approver_status'] = filters.status;
    }
    const search = filters.search.trim();
    if (search) {
      const pattern = { $regex: escapeRegex(search), $options: 'i' };
      query['$or'] = ['name', 'fname', 'lname', 'email', 'email_id', 'phone', 'phone_number'].map((field) => ({
        [field]: pattern,
      }));
    }
    return {
      model: 'merchant_registration',
      filters: query,
      sortby: '_id',
      page,
      pagesize: limit,
      sortdirection: -1,
      search: '',
      fields: LIST_FIELDS,
    };
  }

  toRow(item: ApproveRegistration): ApproveRow {
    return {
      id: item._id,
      name: item.name || `${item.fname ?? ''} ${item.lname ?? ''}`.trim(),
      email: item.email_id || item.email || '',
      phone: item.phone_number || item.phone || '',
      companyName: item.company_name ?? '',
      approverStatus: item.approver_status ?? '',
    };
  }

  isClosed(row: ApproveRow): boolean {
    return CLOSED_STATUSES.includes(row.approverStatus ?? '');
  }

  // ── Review ──────────────────────────────────────────────────────────────

  /** The registration's fields as review items (verification flags folded into their field). */
  approvalItems(id: string): Observable<ApprovalItem[]> {
    return this.api
      .get<MerchantOnboardingResponse | Record<string, unknown>>(`${ONBOARDING_ENDPOINT}/${encodeURIComponent(id)}`, null, QUIET)
      .pipe(map((response) => this.buildItems(this.onboardingRecord(response.data))));
  }

  buildItems(record: Record<string, unknown>): ApprovalItem[] {
    const verified = new Map<string, boolean>();
    for (const [flag, field] of Object.entries(VERIFICATION_FLAGS)) {
      verified.set(field, record[flag] === 'V');
    }
    const items: ApprovalItem[] = [];
    for (const [field, value] of Object.entries(record)) {
      if (SKIPPED_FIELDS.has(field) || field in VERIFICATION_FLAGS) continue;
      const key = FIELD_LABELS[field] ?? field;
      items.push({
        index: items.length,
        key,
        label: FIELD_DISPLAY_LABELS[field] ?? humanizeField(field),
        value,
        display: field === 'contacts' ? contactsDisplay(value) : valueDisplay(value),
        verified: verified.has(field) ? (verified.get(field) ?? false) && hasValue(value) : null,
      });
    }
    return items;
  }

  /** Every field needs a decision, and every rejection a note. */
  isComplete(decisions: ApprovalDecision[]): boolean {
    return decisions.every((decision) =>
      decision.reject ? !!decision.note.trim() : decision.approve,
    );
  }

  entries(items: ApprovalItem[], decisions: ApprovalDecision[]): ApprovalEntry[] {
    return items.map((item) => {
      const decision = decisions[item.index];
      const rejected = !!decision?.reject;
      return {
        [item.key]: item.value,
        is_approve: !rejected && !!decision?.approve,
        is_reject: rejected,
        note: rejected ? decision.note.trim() : '',
      };
    });
  }

  submit(id: string, data: ApprovalEntry[]): Observable<ApprovalResult> {
    const body: ApprovalRequestBody = { id, data };
    return this.api.post<ApprovalResult>(APPROVE_ENDPOINT, body, QUIET).pipe(map((response) => response.data ?? {}));
  }

  /** The API answers `{ data, documents, contacts }`; older answers are the record itself. */
  private onboardingRecord(payload: MerchantOnboardingResponse | Record<string, unknown> | null | undefined): Record<string, unknown> {
    if (!payload || typeof payload !== 'object') return {};
    const inner = (payload as MerchantOnboardingResponse).data;
    return inner && typeof inner === 'object' ? inner : (payload as Record<string, unknown>);
  }
}

// ── Display helpers ─────────────────────────────────────────────────────────

function hasValue(value: unknown): boolean {
  return value !== null && value !== undefined && value !== '';
}

export function valueDisplay(value: unknown): string {
  if (!hasValue(value)) return '';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'object' && value !== null && 'name' in value && typeof value.name === 'string') {
    return value.name;
  }
  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
}

/** Contact people as "Name (Designation) | phone | email; ...". */
export function contactsDisplay(value: unknown): string {
  let list: unknown[] = [];
  if (Array.isArray(value)) {
    list = value;
  } else if (typeof value === 'string' && value.trim()) {
    try {
      const parsed: unknown = JSON.parse(value);
      list = Array.isArray(parsed) ? parsed : [];
    } catch {
      return value;
    }
  } else if (value && typeof value === 'object') {
    list = Object.values(value);
  }
  return list
    .map((contact) => {
      if (!contact || typeof contact !== 'object') return '';
      const record = contact as Record<string, unknown>;
      const text = (key: string): string => (typeof record[key] === 'string' ? (record[key] as string) : '');
      const designation = text('designation') ? ` (${text('designation')})` : '';
      const phone = text('phone_number') ? ` | ${text('phone_number')}` : '';
      const email = text('email_id') ? ` | ${text('email_id')}` : '';
      return `${text('name')}${designation}${phone}${email}`.trim();
    })
    .filter((line) => line)
    .join('; ');
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
