import { Injectable, inject } from '@angular/core';
import { FormControl, FormGroup, Validators } from '@angular/forms';
import { Observable, map } from 'rxjs';

import { PfTableAction, PfTableColumn } from '../shared/components';
import { ApiResponse, SelectOption } from '../shared/models';
import { ApiService } from '../shared/services/api.service';
import {
  BusinessType,
  KycDocument,
  KycDocumentRecord,
  KycFilterBody,
  KycFilterData,
  KycFindBody,
  KycPage,
  KycRuleDetail,
  KycRuleRecord,
  KycRuleRow,
  KycSaveBody,
} from './kyc-configuration.models';

/** Planned endpoints: the page renders its own errors (API pending banner, toasts). */
const QUIET = { skipErrorToast: true } as const;

const LIST_ENDPOINT = 'base/filter';
const FIND_ENDPOINT = 'base/find/data/byId';
const SAVE_ENDPOINT = 'base/createDocument/document';

const RULE_FIELDS = ['business_type', 'document_data'];

export const KYC_PAGE_SIZE = 10;
export const KYC_PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

/** Rejects the characters the panel blocks in free text: { } [ ]. */
export const NO_BRACES_PATTERN = /^[^{}[\]]*$/;
export const NO_BRACES_MESSAGE = 'The characters { } [ ] are not allowed';

/** Kinds of document a business type can ask for. */
export const KYC_DOCUMENT_TYPE_OPTIONS: SelectOption[] = [
  { value: 'personal_identity', label: 'Personal identification' },
  { value: 'business_identity_proof', label: 'Business identity proof' },
  { value: 'business_address', label: 'Business address of operating office' },
  { value: 'finance_proof', label: 'Financial proof' },
  { value: 'others', label: 'Others' },
];

export const KYC_COLUMNS: PfTableColumn<KycRuleRow>[] = [
  { key: 'id', label: 'ID', type: 'code', copyable: true, hideOn: 'mobile' },
  { key: 'businessType', label: 'Business type' },
  { key: 'totalDocuments', label: 'Documents', type: 'number', align: 'right' },
  { key: 'actions', label: '', type: 'action', align: 'right' },
];

export const KYC_MESSAGES = {
  created: 'KYC rule created',
  updated: 'KYC rule updated',
  saveFailed: 'Failed to save KYC configuration',
  businessTypeRequired: 'Please select business type',
  documentsRequired: 'Please add at least one document',
  documentIncomplete: (index: number) => `Please fill all required fields for document ${index + 1}`,
} as const;

/** Row actions: Edit with the Edit access, otherwise View (the form opens read-only). */
export function kycActions(canEdit: boolean): PfTableAction<KycRuleRow>[] {
  return canEdit
    ? [{ id: 'edit', label: 'Edit', icon: 'edit' }]
    : [{ id: 'view', label: 'View', icon: 'eye' }];
}

export type KycDocumentForm = FormGroup<{
  documenttype: FormControl<string | null>;
  selection_type: FormControl<string>;
  documentname: FormControl<string>;
  description: FormControl<string>;
  mandatory: FormControl<boolean>;
}>;

export function createDocumentForm(document?: KycDocument): KycDocumentForm {
  return new FormGroup({
    documenttype: new FormControl<string | null>(document?.documenttype || null, Validators.required),
    selection_type: new FormControl(document?.selection_type ?? '', { nonNullable: true }),
    documentname: new FormControl(document?.documentname ?? '', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(NO_BRACES_PATTERN)],
    }),
    description: new FormControl(document?.description ?? '', { nonNullable: true }),
    mandatory: new FormControl(document?.mandatory ?? false, { nonNullable: true }),
  });
}

export function businessTypeFilterBody(): KycFilterBody {
  return {
    model: 'businesstypes',
    filters: {},
    sortby: 'name',
    page: 1,
    pagesize: 1000,
    sortdirection: 1,
    fields: ['_id', 'name', 'code'],
  };
}

export function ruleFilterBody(page: number, pageSize: number): KycFilterBody {
  return {
    model: 'document',
    filters: {},
    sortby: 'updatedAt',
    page,
    pagesize: pageSize,
    sortdirection: -1,
    fields: RULE_FIELDS,
    populate: ['business_type'],
  };
}

function businessTypeId(ref: KycRuleRecord['business_type']): string {
  if (typeof ref === 'string') {
    return ref;
  }
  return ref?._id ?? '';
}

/** The business type's name: populated, else looked up, else its id. */
export function toKycRow(record: KycRuleRecord, names: ReadonlyMap<string, string>): KycRuleRow {
  const ref = record.business_type;
  const populated = typeof ref === 'object' && ref?.name ? ref.name : '';
  const id = businessTypeId(ref);
  return {
    id: record._id,
    businessType: populated || names.get(id) || id || '-',
    totalDocuments: Array.isArray(record.document_data) ? record.document_data.length : 0,
  };
}

export function toKycDocument(record: KycDocumentRecord): KycDocument {
  const type = record.documenttype;
  return {
    documenttype: typeof type === 'object' && type !== null ? (type.id ?? '') : (type ?? ''),
    selection_type: record.selection_type ?? '',
    documentname: record.documentname ?? '',
    description: record.description ?? '',
    mandatory: record.mandatory === true,
  };
}

/** Business type options of the form; an id the list does not know stays selectable. */
export function businessTypeOptions(types: readonly BusinessType[], keepId?: string): SelectOption[] {
  const options = types.map((type) => ({ value: type._id, label: type.name || type._id }));
  if (keepId && !options.some((option) => option.value === keepId)) {
    options.push({ value: keepId, label: keepId });
  }
  return options;
}

/** First problem of the form in the reference wording, or null. */
export function kycFormProblem(businessType: string | null, documents: readonly KycDocument[]): string | null {
  if (!businessType) {
    return KYC_MESSAGES.businessTypeRequired;
  }
  if (!documents.length) {
    return KYC_MESSAGES.documentsRequired;
  }
  const incomplete = documents.findIndex((doc) => !doc.documenttype || !doc.documentname.trim());
  return incomplete >= 0 ? KYC_MESSAGES.documentIncomplete(incomplete) : null;
}

export function buildSaveBody(id: string | null, businessType: string, documents: KycDocument[]): KycSaveBody {
  const body: KycSaveBody = {
    business_type: businessType,
    document_data: documents.map((doc) => ({ ...doc, documentname: doc.documentname.trim() })),
  };
  if (id) {
    // Present on an update so the change is recorded as an update.
    body._id = id;
  }
  return body;
}

function readPage<T>(response: ApiResponse<KycFilterData<T> | T[] | null>): KycPage<T> {
  const data = response.data;
  if (Array.isArray(data)) {
    return { items: data, total: response.pagination?.totalItems ?? data.length };
  }
  const items = Array.isArray(data?.items) ? data.items : [];
  const total = response.pagination?.totalItems ?? (typeof data?.total === 'number' ? data.total : items.length);
  return { items, total };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The record arrives in `data` or as the bare record. */
function readDetail(response: unknown): KycRuleDetail {
  const source = isRecord(response) && isRecord(response['data']) ? response['data'] : response;
  if (!isRecord(source)) {
    return { businessTypeId: '', documents: [] };
  }
  const record = source as unknown as KycRuleRecord;
  return {
    businessTypeId: businessTypeId(record.business_type ?? null),
    documents: Array.isArray(record.document_data) ? record.document_data.map(toKycDocument) : [],
  };
}

@Injectable({ providedIn: 'root' })
export class KycConfigurationService {
  private readonly api = inject(ApiService);

  listRules(page: number, pageSize: number): Observable<KycPage<KycRuleRecord>> {
    return this.api
      .post<KycFilterData<KycRuleRecord> | KycRuleRecord[] | null>(
        LIST_ENDPOINT,
        ruleFilterBody(page, pageSize),
        QUIET,
      )
      .pipe(map((response) => readPage(response)));
  }

  listBusinessTypes(): Observable<BusinessType[]> {
    return this.api
      .post<KycFilterData<BusinessType> | BusinessType[] | null>(
        LIST_ENDPOINT,
        businessTypeFilterBody(),
        QUIET,
      )
      .pipe(map((response) => readPage(response).items));
  }

  getRule(id: string): Observable<KycRuleDetail> {
    const body: KycFindBody = { model: 'document', id, fields: RULE_FIELDS };
    return this.api
      .post<KycRuleRecord | null>(FIND_ENDPOINT, body, QUIET)
      .pipe(map((response) => readDetail(response)));
  }

  save(body: KycSaveBody): Observable<ApiResponse<unknown>> {
    return this.api.post<unknown>(SAVE_ENDPOINT, body, QUIET);
  }
}
