import { Injectable, inject } from '@angular/core';
import { FormControl, FormGroup, Validators } from '@angular/forms';
import { Observable, map } from 'rxjs';

import { environment } from '../../environments/environment';
import { PfTableAction, PfTableColumn } from '../shared/components';
import { ApiResponse, SelectOption } from '../shared/models';
import { ApiService } from '../shared/services/api.service';
import {
  BUSINESS_TYPE_MODEL,
  BusinessType,
  BusinessTypeFilterBody,
  BusinessTypeFilterValue,
  BusinessTypeFormValue,
  BusinessTypeListData,
  BusinessTypePage,
  BusinessTypeRow,
  BusinessTypeSaveBody,
  BusinessTypeStatusValue,
} from './business-type.models';

/** Planned endpoints: the page renders its own errors (API pending banner, toasts). */
const QUIET = { skipErrorToast: true } as const;

const LIST_ENDPOINT = 'base/filter';
const SAVE_ENDPOINT = 'base/create';
const SAVE_WITH_IMAGE_ENDPOINT = `base/create/${BUSINESS_TYPE_MODEL}`;
const IMAGE_ENDPOINT = `base/get/image/preview/${BUSINESS_TYPE_MODEL}/image`;

const LIST_FIELDS = ['code', 'name', 'image', '_id', 'status'];

export const BUSINESS_TYPE_PAGE_SIZE = 10;
export const BUSINESS_TYPE_PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

/** Rejects the characters the panel blocks in free text: { } [ ]. */
export const NO_BRACES_PATTERN = /^[^{}[\]]*$/;
export const NO_BRACES_MESSAGE = 'The characters { } [ ] are not allowed';

export const CODE_MIN_LENGTH = 2;
export const CODE_MAX_LENGTH = 20;
export const NAME_MIN_LENGTH = 2;
export const NAME_MAX_LENGTH = 100;

/** Any image type, up to 5 MB (as the reference editor). */
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const IMAGE_ACCEPT = 'image/*';
export const IMAGE_HINT = 'PNG, JPG or GIF, 150 px, up to 5 MB';

export const BUSINESS_TYPE_MESSAGES = {
  saved: 'Business type saved successfully',
  saveFailed: 'Failed to save business type',
  imageType: 'Choose an image file (PNG, JPG or GIF)',
  imageSize: 'The image must be 5 MB or smaller',
  imageRead: 'Error reading the image file',
} as const;

export const STATUS_OPTIONS: SelectOption<BusinessTypeStatusValue>[] = [
  { value: 'true', label: 'Active' },
  { value: 'false', label: 'Suspended' },
];

export const BUSINESS_TYPE_COLUMNS: PfTableColumn<BusinessTypeRow>[] = [
  { key: 'code', label: 'Code', mono: true },
  { key: 'name', label: 'Name' },
  { key: 'imageUrl', label: 'Image', width: '120px', hideOn: 'mobile' },
  {
    key: 'statusLabel',
    label: 'Status',
    type: 'badge',
    badgeMapping: { Active: 'success', Suspended: 'warning' },
  },
  { key: 'actions', label: '', type: 'action', align: 'right' },
];

/** Edit needs the Edit access (the reference offers no other row action). */
export function businessTypeActions(canEdit: boolean): PfTableAction<BusinessTypeRow>[] {
  return canEdit ? [{ id: 'edit', label: 'Edit', icon: 'edit' }] : [];
}

export function emptyFilters(): BusinessTypeFilterValue {
  return { code: '', name: '', status: null };
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
}

function bool(value: unknown): boolean {
  return value === true || value === 'true' || value === 1;
}

export function buildFilterBody(
  filters: BusinessTypeFilterValue,
  page: number,
  pageSize: number,
): BusinessTypeFilterBody {
  const body: BusinessTypeFilterBody = {
    model: BUSINESS_TYPE_MODEL,
    filters: {},
    sortby: 'code',
    page,
    pagesize: pageSize,
    sortdirection: -1,
    fields: LIST_FIELDS,
  };
  const code = filters.code.trim();
  const name = filters.name.trim();
  if (code) {
    body.filters.code = `/${escapeRegex(code)}/`;
  }
  if (name) {
    body.filters.name = `/${escapeRegex(name)}/`;
  }
  if (filters.status) {
    body.filters.status = filters.status === 'true';
  }
  return body;
}

/** Reads one record from free-form JSON (list item or single-record response). */
export function readBusinessType(value: unknown, fallbackId = ''): BusinessType | null {
  if (!isRecord(value)) {
    return null;
  }
  const record: BusinessType = {
    _id: text(value, '_id') || text(value, 'id') || fallbackId,
    code: text(value, 'code'),
    name: text(value, 'name'),
    status: bool(value['status']),
  };
  if (value['image'] !== undefined && value['image'] !== null && value['image'] !== '') {
    record.image = value['image'];
  }
  return record;
}

export function businessTypeFormValue(record: BusinessType | null): BusinessTypeFormValue {
  return {
    code: record?.code ?? '',
    name: record?.name ?? '',
    status: record && !record.status ? 'false' : 'true',
  };
}

export type BusinessTypeForm = FormGroup<{
  code: FormControl<string>;
  name: FormControl<string>;
  status: FormControl<BusinessTypeStatusValue>;
}>;

@Injectable({ providedIn: 'root' })
export class BusinessTypeService {
  private readonly api = inject(ApiService);

  list(filters: BusinessTypeFilterValue, page: number, pageSize: number): Observable<BusinessTypePage> {
    return this.api
      .post<BusinessTypeListData | BusinessType[] | null>(
        LIST_ENDPOINT,
        buildFilterBody(filters, page, pageSize),
        QUIET,
      )
      .pipe(map((response) => this.readPage(response)));
  }

  /**
   * Without a new image the record goes as JSON to the generic save; with one, as multipart to
   * the model's upload endpoint (both create, or update the record with `_id`).
   */
  save(value: BusinessTypeFormValue, image: File | null, id: string | null): Observable<ApiResponse<unknown>> {
    const code = value.code.trim();
    const name = value.name.trim();
    if (image) {
      const formData = new FormData();
      formData.append('code', code);
      formData.append('name', name);
      formData.append('status', value.status);
      formData.append('image', image);
      if (id) {
        formData.append('_id', id);
      }
      return this.api.post<unknown>(SAVE_WITH_IMAGE_ENDPOINT, formData, QUIET);
    }
    const body: BusinessTypeSaveBody = {
      model: BUSINESS_TYPE_MODEL,
      data: { code, name, status: value.status === 'true', ...(id ? { _id: id } : {}) },
    };
    return this.api.post<unknown>(SAVE_ENDPOINT, body, QUIET);
  }

  form(): BusinessTypeForm {
    return new FormGroup({
      code: new FormControl('', {
        nonNullable: true,
        validators: [
          Validators.required,
          Validators.minLength(CODE_MIN_LENGTH),
          Validators.maxLength(CODE_MAX_LENGTH),
          Validators.pattern(NO_BRACES_PATTERN),
        ],
      }),
      name: new FormControl('', {
        nonNullable: true,
        validators: [
          Validators.required,
          Validators.minLength(NAME_MIN_LENGTH),
          Validators.maxLength(NAME_MAX_LENGTH),
          Validators.pattern(NO_BRACES_PATTERN),
        ],
      }),
      status: new FormControl<BusinessTypeStatusValue>('true', {
        nonNullable: true,
        validators: [Validators.required],
      }),
    });
  }

  imageUrl(id: string): string {
    return `${environment.apiUrl}/${IMAGE_ENDPOINT}/${encodeURIComponent(id)}`;
  }

  /** Error message for a picked file, or null when it is an acceptable image. */
  validateImage(file: File): string | null {
    if (!file.type.startsWith('image/')) {
      return BUSINESS_TYPE_MESSAGES.imageType;
    }
    if (file.size > IMAGE_MAX_BYTES) {
      return BUSINESS_TYPE_MESSAGES.imageSize;
    }
    return null;
  }

  /** Data URL of the file for the preview. */
  preview(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.onerror = () => reject(new Error(BUSINESS_TYPE_MESSAGES.imageRead));
      reader.readAsDataURL(file);
    });
  }

  toRow(record: BusinessType): BusinessTypeRow {
    return {
      _id: record._id,
      code: record.code,
      name: record.name,
      imageUrl: record.image !== undefined && record._id ? this.imageUrl(record._id) : null,
      status: record.status,
      statusLabel: record.status ? 'Active' : 'Suspended',
    };
  }

  private readPage(response: ApiResponse<BusinessTypeListData | BusinessType[] | null>): BusinessTypePage {
    const data: unknown = response.data;
    const rawItems: unknown[] = Array.isArray(data)
      ? data
      : isRecord(data) && Array.isArray(data['items'])
        ? data['items']
        : [];
    const rows = rawItems
      .map((item) => readBusinessType(item))
      .filter((item): item is BusinessType => item !== null)
      .map((item) => this.toRow(item));
    const dataTotal = isRecord(data) && typeof data['total'] === 'number' ? data['total'] : rows.length;
    return { rows, total: response.pagination?.totalItems ?? dataTotal };
  }
}
