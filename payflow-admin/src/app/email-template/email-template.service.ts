import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';

import { PfTableAction, PfTableColumn } from '../shared/components';
import { ApiResponse } from '../shared/models';
import { ApiService } from '../shared/services/api.service';
import {
  EmailTemplate,
  EmailTemplateFilterBody,
  EmailTemplateFilterData,
  EmailTemplateFindBody,
  EmailTemplatePage,
  EmailTemplateRow,
  EmailTemplateSaveBody,
} from './email-template.models';

/** Planned endpoints: the page renders its own errors (API pending banner, toasts). */
const QUIET = { skipErrorToast: true } as const;

const LIST_ENDPOINT = 'base/filter';
const FIND_ENDPOINT = 'base/find/data/byid';
const SAVE_ENDPOINT = 'base/create';

const DETAIL_FIELDS = ['tmp_code', 'tmp_desc', 'subject', 'tmp_template'];

export const EMAIL_TEMPLATE_PAGE_SIZE = 10;
export const EMAIL_TEMPLATE_PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

/** Rejects the characters the panel blocks in free text: { } [ ]. */
export const NO_BRACES_PATTERN = /^[^{}[\]]*$/;
export const NO_BRACES_MESSAGE = 'The characters { } [ ] are not allowed';

export const EMAIL_TEMPLATE_MESSAGES = {
  saved: 'Template saved successfully',
  saveFailed: 'Error saving template',
} as const;

export const EMAIL_TEMPLATE_COLUMNS: PfTableColumn<EmailTemplateRow>[] = [
  { key: 'tmp_code', label: 'Template code', mono: true },
  { key: 'tmp_desc', label: 'Description' },
  { key: 'actions', label: '', type: 'action', align: 'right' },
];

/** View for everyone, Edit with the Edit access. */
export function emailTemplateActions(canEdit: boolean): PfTableAction<EmailTemplateRow>[] {
  const actions: PfTableAction<EmailTemplateRow>[] = [{ id: 'view', label: 'View', icon: 'eye' }];
  if (canEdit) {
    actions.push({ id: 'edit', label: 'Edit', icon: 'edit' });
  }
  return actions;
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

export function buildFilterBody(code: string, page: number, pageSize: number): EmailTemplateFilterBody {
  const term = code.trim();
  return {
    model: 'email_template',
    filters: term ? { tmp_code: `/${escapeRegex(term)}/` } : {},
    sortby: 'updatedAt',
    page,
    pagesize: pageSize,
    sortdirection: -1,
    fields: ['tmp_code', 'tmp_desc'],
  };
}

export function emptyTemplate(): EmailTemplate {
  return { tmp_code: '', tmp_desc: '', subject: '', tmp_template: '' };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === 'string' ? value : '';
}

/** The record arrives in `data` or as the bare record. */
export function readTemplate(response: unknown, fallbackId?: string): EmailTemplate {
  const source = isRecord(response) && isRecord(response['data']) ? response['data'] : response;
  if (!isRecord(source)) {
    return { ...emptyTemplate(), _id: fallbackId };
  }
  return {
    _id: text(source, '_id') || fallbackId,
    tmp_code: text(source, 'tmp_code'),
    tmp_desc: text(source, 'tmp_desc'),
    subject: text(source, 'subject'),
    tmp_template: text(source, 'tmp_template'),
  };
}

function readPage(response: ApiResponse<EmailTemplateFilterData | EmailTemplateRow[] | null>): EmailTemplatePage {
  const data = response.data;
  if (Array.isArray(data)) {
    return { items: data, total: response.pagination?.totalItems ?? data.length };
  }
  const items = Array.isArray(data?.items) ? data.items : [];
  const total = response.pagination?.totalItems ?? (typeof data?.total === 'number' ? data.total : items.length);
  return { items, total };
}

@Injectable({ providedIn: 'root' })
export class EmailTemplateService {
  private readonly api = inject(ApiService);

  list(body: EmailTemplateFilterBody): Observable<EmailTemplatePage> {
    return this.api
      .post<EmailTemplateFilterData | EmailTemplateRow[] | null>(LIST_ENDPOINT, body, QUIET)
      .pipe(map(readPage));
  }

  get(id: string): Observable<EmailTemplate> {
    const body: EmailTemplateFindBody = { id, model: 'email_template', fields: DETAIL_FIELDS };
    return this.api
      .post<EmailTemplate | null>(FIND_ENDPOINT, body, QUIET)
      .pipe(map((response) => readTemplate(response, id)));
  }

  save(template: EmailTemplate): Observable<ApiResponse<unknown>> {
    const data: EmailTemplate = {
      ...template,
      tmp_code: template.tmp_code.trim(),
    };
    if (!data._id) {
      delete data._id;
    }
    const body: EmailTemplateSaveBody = { model: 'email_template', data };
    return this.api.post<unknown>(SAVE_ENDPOINT, body, QUIET);
  }
}
