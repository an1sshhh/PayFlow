import { Injectable, inject } from '@angular/core';
import { FormControl, FormGroup, Validators } from '@angular/forms';
import { Observable, map } from 'rxjs';

import { PfTableColumn } from '../shared/components';
import { ApiResponse, Pagination } from '../shared/models';
import { ApiService } from '../shared/services/api.service';
import {
  MERCHANT_TEMPLATES_MODEL,
  MerchantTemplate,
  MerchantTemplateData,
  MerchantTemplateFilterBody,
  MerchantTemplateFilters,
  MerchantTemplateFindBody,
  MerchantTemplateForm,
  MerchantTemplateList,
  MerchantTemplateRow,
  MerchantTemplateSaveBody,
  TemplateMode,
} from './merchant-templates.models';

const LIST_ENDPOINT = 'base/filter';
const FIND_ENDPOINT = 'base/find/data/byid';
const SAVE_ENDPOINT = 'base/create';

/** Planned endpoints: the page renders its own errors. */
const QUIET = { skipErrorToast: true } as const;

export const TEMPLATE_PAGE_SIZE = 10;

const LIST_FIELDS = ['_id', 'id', 'itemName', 'createdAt', 'updatedAt'];
const DETAIL_FIELDS = ['_id', 'id', 'itemName'];

export const TEMPLATE_COLUMNS: PfTableColumn<MerchantTemplateRow>[] = [
  { key: 'templateId', label: 'Template ID', mono: true },
  { key: 'itemName', label: 'Template name' },
  { key: 'createdAt', label: 'Created at', type: 'date', hideOn: 'mobile' },
  { key: 'updatedAt', label: 'Updated at', type: 'date', hideOn: 'tablet' },
];

export const TEMPLATE_TITLES: Record<TemplateMode, string> = {
  create: 'Add template',
  view: 'View template',
  edit: 'Edit template',
};

@Injectable({ providedIn: 'root' })
export class MerchantTemplatesService {
  private readonly api = inject(ApiService);

  list(
    filters: MerchantTemplateFilters,
    page: number,
    limit: number,
  ): Observable<{ rows: MerchantTemplateRow[]; pagination: Pagination | null }> {
    return this.api
      .post<MerchantTemplateList>(LIST_ENDPOINT, this.listBody(filters, page, limit), QUIET)
      .pipe(
        map((response) => ({
          rows: (response.data?.items ?? []).map((item) => this.toRow(item)),
          pagination: listPagination(response, page, limit),
        })),
      );
  }

  /** Template ID and name are "contains" matches (`/value/`, regex characters escaped). */
  listBody(
    filters: MerchantTemplateFilters,
    page: number,
    limit: number,
  ): MerchantTemplateFilterBody {
    const query: Record<string, string> = {};
    const id = filters.id.trim();
    const itemName = filters.itemName.trim();
    if (id) {
      query['id'] = `/${escapeRegex(id)}/`;
    }
    if (itemName) {
      query['itemName'] = `/${escapeRegex(itemName)}/`;
    }
    return {
      model: MERCHANT_TEMPLATES_MODEL,
      filters: query,
      sortby: 'createdAt',
      page,
      pagesize: limit,
      sortdirection: -1,
      fields: LIST_FIELDS,
    };
  }

  toRow(item: MerchantTemplate): MerchantTemplateRow {
    return {
      id: item._id,
      templateId: item.id ?? '',
      itemName: item.itemName ?? '',
      createdAt: item.createdAt ?? null,
      updatedAt: item.updatedAt ?? null,
    };
  }

  byId(id: string): Observable<MerchantTemplate | null> {
    const body: MerchantTemplateFindBody = {
      model: MERCHANT_TEMPLATES_MODEL,
      id,
      fields: DETAIL_FIELDS,
    };
    return this.api
      .post<MerchantTemplate | null>(FIND_ENDPOINT, body, QUIET)
      .pipe(map((response) => (response.data && response.data._id ? response.data : null)));
  }

  /** Create (no `_id`) and update (with `_id`) use the same endpoint. */
  save(data: MerchantTemplateData): Observable<ApiResponse<unknown>> {
    const body: MerchantTemplateSaveBody = { model: MERCHANT_TEMPLATES_MODEL, data };
    return this.api.post<unknown>(SAVE_ENDPOINT, body, QUIET);
  }

  form(): MerchantTemplateForm {
    const text = (): FormControl<string> =>
      new FormControl('', {
        nonNullable: true,
        validators: [Validators.required, Validators.pattern(/\S/)],
      });
    return new FormGroup({ id: text(), itemName: text() });
  }

  toData(form: MerchantTemplateForm, recordId: string | null): MerchantTemplateData {
    const value = form.getRawValue();
    return {
      id: value.id.trim(),
      itemName: value.itemName.trim(),
      ...(recordId ? { _id: recordId } : {}),
    };
  }
}

function listPagination(
  response: ApiResponse<MerchantTemplateList>,
  page: number,
  limit: number,
): Pagination | null {
  if (response.pagination) {
    return response.pagination;
  }
  const total = response.data?.pagination?.totalItems ?? response.data?.total;
  if (typeof total !== 'number') {
    return null;
  }
  return {
    currentPage: page,
    limit,
    totalItems: total,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}

/** Escapes regex characters so a search is a literal "contains" match. */
function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}
