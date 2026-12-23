import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';

import { PfTableColumn } from '../../shared/components';
import { BadgeTone } from '../../shared/components';
import { Pagination, SelectOption } from '../../shared/models';
import { ApiService } from '../../shared/services/api.service';
import { environment } from '../../../environments/environment';
import {
  DocumentRow,
  DocumentTypeRecord,
  DocumentUploadResult,
  MerchantRegistration,
  NEW_REQUEST_STATUSES,
  NewRequestStatusFilter,
  RegistrationContact,
  RegistrationDetail,
  RegistrationFilterBody,
  RegistrationFilters,
  RegistrationFindBody,
  RegistrationList,
  RegistrationPlace,
  RegistrationRow,
} from './reg-newreq.models';

const LIST_ENDPOINT = 'base/filter';
const FIND_ENDPOINT = 'base/find/data/byid';
const DOCUMENTS_BY_TYPE_ENDPOINT = 'merchant/merchant/documents_by_type';
const UPLOAD_ENDPOINT = 'merchant/upload-document';

/** Planned endpoints: the pages render their own errors. */
const QUIET = { skipErrorToast: true } as const;

export const REG_NEWREQ_PAGE_SIZE = 10;

const LIST_FIELDS = [
  '_id', 'status', 'fname', 'lname', 'phone', 'email', 'company_name',
  'name', 'email_id', 'phone_number', 'approver_status',
];

const DETAIL_FIELDS = [
  'status', 'fname', 'lname', 'name', 'phone', 'phone_number', 'email', 'email_id',
  'company_name', 'company_website', 'approver_status',
  'kyc_documents.code', 'kyc_documents.name', 'kyc_documents.desc', 'kyc_documents.attachment',
  'business_type', 'business_category', 'website', 'address', 'city', 'state', 'country',
  'area_code', 'monthly_transactions', 'employees', 'current_gatewaye', 'isstartup',
  'bank_acc_number', 'bank_acc_holder_name', 'bank_ifsc', 'gst_number', 'pan_card',
  'pan_card_holder', 'contacts', 'about_company', 'about_us', 'contact_us',
  'privacy_policy', 'tandc', 'cancellation_refund_policy',
];

/** Shown when a registration has no documents and its category has no list. */
const DEFAULT_DOCUMENTS: DocumentRow[] = [
  { name: 'Business registration certificate', desc: 'Certificate of business registration', code: '', attachment: '' },
  { name: 'PAN card', desc: 'Permanent Account Number card', code: '', attachment: '' },
  { name: 'GST certificate', desc: 'Goods and Services Tax registration certificate', code: '', attachment: '' },
  { name: 'Bank account proof', desc: 'Bank account verification document', code: '', attachment: '' },
  { name: 'Address proof', desc: 'Business address verification document', code: '', attachment: '' },
];

export const NEW_REQUEST_STATUS_OPTIONS: SelectOption<NewRequestStatusFilter>[] = [
  { value: 'All', label: 'All statuses' },
  { value: 'UNAPPROVED', label: 'Unapproved' },
  { value: 'UNDER APPROVED', label: 'Under approval' },
];

/** Approval status badge tones (rejected uses navy). */
export const APPROVER_STATUS_TONES: Partial<Record<string, BadgeTone>> = {
  UNAPPROVED: 'warning',
  APPROVED: 'success',
  REJECTED: 'navy',
  'UNDER APPROVED': 'info',
};

export const MONTHLY_TRANSACTION_OPTIONS: SelectOption[] = [
  { value: '0-1', label: '0 - 1 Lakh' },
  { value: '1-5', label: '1 - 5 Lakh' },
  { value: '5-25', label: '5 - 25 Lakh' },
  { value: '25-1', label: '25 - 1 Crore' },
  { value: '1above', label: 'Above 1 Crore' },
];

export const EMPLOYEE_OPTIONS: SelectOption[] = [
  { value: '1-19', label: '1 - 19' },
  { value: '20-99', label: '20 - 99' },
  { value: '100-499', label: '100 - 499' },
  { value: '500-1999', label: '500 - 1999' },
  { value: '2000-4999', label: '2000 - 4999' },
  { value: '5000+', label: '5000+' },
];

export const PAYMENT_GATEWAY_OPTIONS: SelectOption[] = [
  { value: 'A', label: 'Gateway A' },
  { value: 'B', label: 'Gateway B' },
];

export const STARTUP_OPTIONS: SelectOption[] = [
  { value: 'Y', label: 'Yes' },
  { value: 'N', label: 'No' },
];

export const REGISTRATION_COLUMNS: PfTableColumn<RegistrationRow>[] = [
  { key: 'name', label: 'Name' },
  { key: 'companyName', label: 'Company name' },
  { key: 'email', label: 'Email', hideOn: 'mobile' },
  { key: 'phone', label: 'Phone', hideOn: 'tablet' },
  { key: 'approverStatus', label: 'Approval status', type: 'badge', badgeMapping: APPROVER_STATUS_TONES },
  { key: 'actions', label: '', type: 'action', align: 'right' },
];

@Injectable({ providedIn: 'root' })
export class RegNewreqService {
  private readonly api = inject(ApiService);

  // ── List ────────────────────────────────────────────────────────────────

  list(
    filters: RegistrationFilters,
    page: number,
    limit: number,
  ): Observable<{ rows: RegistrationRow[]; pagination: Pagination | null }> {
    return this.api.post<RegistrationList>(LIST_ENDPOINT, this.listBody(filters, page, limit), QUIET).pipe(
      map((response) => ({
        rows: (response.data?.items ?? []).map((item) => this.toRow(item)),
        pagination: response.pagination ?? null,
      })),
    );
  }

  /** Company name and email are case-insensitive "contains" matches; "All" = every new request. */
  listBody(filters: RegistrationFilters, page: number, limit: number): RegistrationFilterBody {
    const query: Record<string, unknown> = {};
    const company = filters.companyName.trim();
    const email = filters.email.trim();
    if (company) {
      query['company_name'] = this.contains(company);
    }
    if (email) {
      query['$or'] = [{ email: this.contains(email) }, { email_id: this.contains(email) }];
    }
    query['approver_status'] =
      filters.status === 'All' ? { $in: [...NEW_REQUEST_STATUSES] } : filters.status;
    return {
      model: 'merchant_registration',
      filters: query,
      sortby: 'updatedAt',
      page,
      pagesize: limit,
      sortdirection: -1,
      search: '',
      fields: LIST_FIELDS,
    };
  }

  toRow(item: MerchantRegistration): RegistrationRow {
    return {
      id: item._id,
      name: displayName(item),
      companyName: item.company_name ?? '',
      email: item.email || item.email_id || '',
      phone: item.phone || item.phone_number || '',
      approverStatus: item.approver_status ?? '',
      active: item.status === true || item.status === 'A',
    };
  }

  // ── Detail ──────────────────────────────────────────────────────────────

  details(id: string): Observable<RegistrationDetail | null> {
    const body: RegistrationFindBody = { id, model: 'merchant_registration', fields: DETAIL_FIELDS };
    return this.api.post<RegistrationDetail | null>(FIND_ENDPOINT, body, QUIET).pipe(
      map((response) => {
        const detail = response.data;
        if (!detail) return null;
        return {
          ...detail,
          email: detail.email || detail.email_id || '',
          phone: detail.phone || detail.phone_number || '',
        };
      }),
    );
  }

  // ── Documents ───────────────────────────────────────────────────────────

  /** Documents of the registration itself; null when it has none (look them up by category). */
  registrationDocuments(detail: RegistrationDetail | null): DocumentRow[] | null {
    if (!detail?.kyc_documents?.length) return null;
    return detail.kyc_documents.map((doc) => ({
      name: doc.name ?? '',
      desc: doc.desc || doc.description || '',
      code: doc.code ?? '',
      attachment: doc.attachment ?? '',
    }));
  }

  defaultDocuments(): DocumentRow[] {
    return DEFAULT_DOCUMENTS.map((doc) => ({ ...doc }));
  }

  documentsByCategory(category: string): Observable<DocumentRow[]> {
    return this.api
      .post<DocumentTypeRecord[] | DocumentTypeRecord>(DOCUMENTS_BY_TYPE_ENDPOINT, { cat_type: category }, QUIET)
      .pipe(
        map((response) => {
          const data = response.data;
          const record = Array.isArray(data) ? data[0] : data;
          return (record?.document_data ?? []).map((doc) => ({
            name: doc.documentname || doc.name || '',
            desc: doc.description || doc.desc || '',
            code: doc.code ?? '',
            attachment: '',
          }));
        }),
      );
  }

  uploadDocument(file: File, documentType: string, merchantId: string): Observable<string> {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('documentType', documentType);
    formData.append('merchantId', merchantId);
    return this.api
      .post<DocumentUploadResult>(UPLOAD_ENDPOINT, formData, QUIET)
      .pipe(map((response) => response.data?.filename ?? ''));
  }

  attachmentUrl(merchantId: string, attachment: string): string {
    return `${environment.apiUrl}/merchant/assets/image/merchant/${encodeURIComponent(merchantId)}/${encodeURIComponent(attachment)}`;
  }

  // ── Contacts ────────────────────────────────────────────────────────────

  contacts(detail: RegistrationDetail | null): RegistrationContact[] {
    const value = detail?.contacts;
    if (Array.isArray(value)) return [...value];
    if (typeof value === 'string' && value.trim()) {
      try {
        const parsed: unknown = JSON.parse(value);
        return Array.isArray(parsed) ? parsed.filter(isContact) : [];
      } catch {
        return [];
      }
    }
    return [];
  }

  private contains(value: string): { $regex: string; $options: string } {
    return { $regex: escapeRegex(value), $options: 'i' };
  }
}

// ── Display helpers (used by the tabs) ────────────────────────────────────

export function displayName(record: MerchantRegistration | null | undefined): string {
  if (!record) return '';
  return record.name || `${record.fname ?? ''} ${record.lname ?? ''}`.trim();
}

export function placeName(value: string | RegistrationPlace | null | undefined): string {
  if (!value) return '';
  return typeof value === 'string' ? value : value.name ?? '';
}

export function placeFlag(value: string | RegistrationPlace | null | undefined): string {
  return value && typeof value === 'object' ? value.emoji ?? '' : '';
}

/** Options of a read-only select, plus the stored value when it is not one of them. */
export function optionsWith(options: SelectOption[], value: string | null | undefined): SelectOption[] {
  if (!value || options.some((option) => option.value === value)) return options;
  return [...options, { value, label: value }];
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isContact(value: unknown): value is RegistrationContact {
  return typeof value === 'object' && value !== null;
}
