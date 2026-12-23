import { Injectable, inject } from '@angular/core';
import { FormControl, FormGroup, Validators } from '@angular/forms';
import { Observable, catchError, map, of, switchMap } from 'rxjs';

import { PfTableAction, PfTableColumn } from '../shared/components';
import { ApiResponse, SelectOption } from '../shared/models';
import { ApiService } from '../shared/services/api.service';
import {
  ROLE_MODEL,
  RoleAccessAction,
  RoleAccessChild,
  RoleAccessParent,
  RoleDeleteBody,
  RoleEditorData,
  RoleFilterBody,
  RoleFilterValue,
  RoleFindBody,
  RoleFormValue,
  RolePage,
  RoleRecord,
  RoleRow,
  RoleSaveBody,
  RoleStatusValue,
} from './role-management.models';

/** Planned endpoints: the page renders its own errors (API pending banner, toasts). */
const QUIET = { skipErrorToast: true } as const;

const LIST_ENDPOINT = 'base/filter';
const FIND_ENDPOINT = 'base/find/data/byid';
const MASTER_ENDPOINT = 'auth/get/access/roles';
const SAVE_ENDPOINT = 'base/create';
const DELETE_ENDPOINT = 'base/delete';

/** Pages without their own action list offer View only. */
const DEFAULT_ACTIONS = ['View'];

export const ROLE_PAGE_SIZE = 10;
export const ROLE_PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

/** Rejects the characters the panel blocks in free text: { } [ ]. */
export const NO_BRACES_PATTERN = /^[^{}[\]]*$/;
export const NO_BRACES_MESSAGE = 'The characters { } [ ] are not allowed';
export const ROLE_NAME_MAX_LENGTH = 100;
export const ROLE_DESC_MAX_LENGTH = 250;

export const ROLE_MESSAGES = {
  saved: 'Role saved successfully',
  saveFailed: 'Failed to save role',
  deleted: 'Role deleted successfully',
  deleteFailed: 'Failed to delete role',
  loadFailed: 'Failed to load role access',
  masterMissing:
    'The full page list could not be loaded, so only the pages this role already has are shown.',
} as const;

export const STATUS_OPTIONS: SelectOption<RoleStatusValue>[] = [
  { value: 'true', label: 'Active' },
  { value: 'false', label: 'Suspended' },
];

export const ROLE_COLUMNS: PfTableColumn<RoleRow>[] = [
  { key: 'name', label: 'Role name' },
  { key: 'desc', label: 'Description', hideOn: 'mobile' },
  {
    key: 'statusLabel',
    label: 'Status',
    type: 'badge',
    badgeMapping: { Active: 'success', Suspended: 'warning' },
  },
  { key: 'actions', label: '', type: 'action', align: 'right' },
];

/** Edit and Delete with the Edit access; everyone else may open the role read-only. */
export function roleActions(canEdit: boolean): PfTableAction<RoleRow>[] {
  if (!canEdit) {
    return [{ id: 'view', label: 'View', icon: 'eye' }];
  }
  return [
    { id: 'edit', label: 'Edit', icon: 'edit' },
    { id: 'delete', label: 'Delete', icon: 'trash', tone: 'warning' },
  ];
}

export function emptyFilters(): RoleFilterValue {
  return { name: '', status: null };
}

export function roleFormValue(record: RoleRecord | null): RoleFormValue {
  return {
    name: record?.name ?? '',
    desc: record?.desc ?? '',
    status: record && !record.status ? 'false' : 'true',
  };
}

export type RoleForm = FormGroup<{
  name: FormControl<string>;
  desc: FormControl<string>;
  status: FormControl<RoleStatusValue>;
}>;

// ── Access tree helpers ─────────────────────────────────────────────────────

/** True when every action in the tree is granted (and there is at least one). */
export function allGranted(tree: readonly RoleAccessParent[]): boolean {
  let count = 0;
  for (const parent of tree) {
    for (const action of parent.access) {
      count++;
      if (!action.access) {
        return false;
      }
    }
    for (const child of parent.children) {
      for (const action of child.access) {
        count++;
        if (!action.access) {
          return false;
        }
      }
    }
  }
  return count > 0;
}

/** Grants or revokes every action. */
export function setAll(tree: readonly RoleAccessParent[], granted: boolean): RoleAccessParent[] {
  const flip = (actions: RoleAccessAction[]): RoleAccessAction[] =>
    actions.map((action) => ({ ...action, access: granted }));
  return tree.map((parent) => ({
    ...parent,
    access: flip(parent.access),
    children: parent.children.map((child) => ({ ...child, access: flip(child.access) })),
  }));
}

/** Toggles one action of a parent (childIndex null) or of one of its children. */
export function toggleAction(
  tree: readonly RoleAccessParent[],
  parentIndex: number,
  childIndex: number | null,
  actionIndex: number,
): RoleAccessParent[] {
  const flip = (actions: RoleAccessAction[]): RoleAccessAction[] =>
    actions.map((action, index) => (index === actionIndex ? { ...action, access: !action.access } : action));
  return tree.map((parent, pIndex) => {
    if (pIndex !== parentIndex) {
      return parent;
    }
    if (childIndex === null) {
      return { ...parent, access: flip(parent.access) };
    }
    return {
      ...parent,
      children: parent.children.map((child, cIndex) =>
        cIndex === childIndex ? { ...child, access: flip(child.access) } : child,
      ),
    };
  });
}

// ── Free-form JSON readers ──────────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
}

function num(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function bool(value: unknown): boolean {
  return value === true || value === 'true' || value === 1;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Action names of a permission-master entry (strings); View when it lists none. */
function actionNames(value: unknown): string[] {
  const names = list(value)
    .map((entry) => (typeof entry === 'string' ? entry : isRecord(entry) ? text(entry, 'name') : ''))
    .filter((name) => name !== '');
  return names.length ? names : DEFAULT_ACTIONS;
}

/** Saved actions of a role entry: `{ name, access }` objects. */
function savedActions(value: unknown): RoleAccessAction[] {
  return list(value)
    .filter(isRecord)
    .map((entry) => ({ name: text(entry, 'name'), access: entry['access'] === true }))
    .filter((action) => action.name !== '');
}

type ActionReader = (entry: Record<string, unknown>) => RoleAccessAction[];

function readChild(entry: Record<string, unknown>, parentPageId: string, actions: ActionReader): RoleAccessChild {
  return {
    title: text(entry, 'title'),
    route: text(entry, 'route'),
    order: num(entry, 'order'),
    icon: text(entry, 'icon'),
    pageId: text(entry, 'pageId'),
    parentId: text(entry, 'parentId') || parentPageId || null,
    isParent: false,
    access: actions(entry),
  };
}

function readParent(entry: Record<string, unknown>, actions: ActionReader, childActions: ActionReader): RoleAccessParent {
  const pageId = text(entry, 'pageId');
  return {
    title: text(entry, 'title'),
    route: text(entry, 'route'),
    order: num(entry, 'order'),
    icon: text(entry, 'icon'),
    pageId,
    parentId: text(entry, 'parentId') || null,
    isParent: entry['isParent'] !== false,
    access: actions(entry),
    children: list(entry['children'])
      .filter(isRecord)
      .map((child) => readChild(child, pageId, childActions)),
  };
}

/** The role's saved tree as stored (`access` entries are `{ name, access }`). */
export function readSavedTree(value: unknown): RoleAccessParent[] {
  const parentActions: ActionReader = (entry) => savedActions(entry['access']);
  const childActions: ActionReader = (entry) => {
    const saved = savedActions(entry['access']);
    return saved.length ? saved : DEFAULT_ACTIONS.map((name) => ({ name, access: false }));
  };
  return list(value)
    .filter(isRecord)
    .map((entry) => readParent(entry, parentActions, childActions));
}

/**
 * The permission master merged with a role's saved access, so pages added since the role was
 * saved always appear (not granted). Children are matched as `Parent::Child`, then by title,
 * because child titles repeat across parents.
 */
export function mergeTree(master: unknown, saved: readonly RoleAccessParent[]): RoleAccessParent[] {
  const savedMap = new Map<string, Map<string, boolean>>();
  const toMap = (actions: RoleAccessAction[]): Map<string, boolean> =>
    new Map(actions.map((action) => [action.name, action.access]));
  for (const parent of saved) {
    if (parent.access.length) {
      savedMap.set(parent.title, toMap(parent.access));
    }
    for (const child of parent.children) {
      savedMap.set(`${parent.title}::${child.title}`, toMap(child.access));
    }
  }

  return list(master)
    .filter(isRecord)
    .map((entry) => {
      const parentTitle = text(entry, 'title');
      const parentSaved = savedMap.get(parentTitle);
      return readParent(
        entry,
        (parent) =>
          actionNames(parent['access']).map((name) => ({ name, access: parentSaved?.get(name) ?? false })),
        (child) => {
          const childTitle = text(child, 'title');
          const childSaved = savedMap.get(`${parentTitle}::${childTitle}`) ?? savedMap.get(childTitle);
          return actionNames(child['access']).map((name) => ({ name, access: childSaved?.get(name) ?? false }));
        },
      );
    });
}

/** Unwraps `data` of a response when the payload sits there. */
function payload(response: ApiResponse<unknown>): unknown {
  return response.data;
}

function readRecord(value: unknown, fallbackId: string): RoleRecord | null {
  if (!isRecord(value)) {
    return null;
  }
  return {
    _id: text(value, '_id') || fallbackId,
    name: text(value, 'name'),
    desc: text(value, 'desc'),
    status: bool(value['status']),
    access: readSavedTree(value['access']),
  };
}

function toRow(value: unknown): RoleRow | null {
  if (!isRecord(value)) {
    return null;
  }
  const status = bool(value['status']);
  return {
    _id: text(value, '_id') || text(value, 'id'),
    name: text(value, 'name'),
    desc: text(value, 'desc'),
    status,
    statusLabel: status ? 'Active' : 'Suspended',
  };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

export function buildFilterBody(filters: RoleFilterValue, page: number, pageSize: number): RoleFilterBody {
  const body: RoleFilterBody = {
    model: ROLE_MODEL,
    filters: {},
    sortby: 'updatedAt',
    page,
    pagesize: pageSize,
    sortdirection: -1,
    fields: ['name', 'desc', 'status'],
  };
  const name = filters.name.trim();
  if (name) {
    body.filters.name = `/${escapeRegex(name)}/`;
  }
  if (filters.status) {
    body.filters.status = filters.status === 'true';
  }
  return body;
}

@Injectable({ providedIn: 'root' })
export class RoleManagementService {
  private readonly api = inject(ApiService);

  list(filters: RoleFilterValue, page: number, pageSize: number): Observable<RolePage> {
    return this.api.post<unknown>(LIST_ENDPOINT, buildFilterBody(filters, page, pageSize), QUIET).pipe(
      map((response) => {
        const data = payload(response);
        const items = Array.isArray(data) ? data : isRecord(data) ? list(data['items']) : [];
        const rows = items.map(toRow).filter((row): row is RoleRow => row !== null);
        const dataTotal = isRecord(data) && typeof data['total'] === 'number' ? data['total'] : rows.length;
        return { rows, total: response.pagination?.totalItems ?? dataTotal };
      }),
    );
  }

  /** Every menu page with the actions it offers. */
  master(): Observable<unknown[]> {
    return this.api.get<unknown>(MASTER_ENDPOINT, undefined, QUIET).pipe(
      map((response) => {
        const data = payload(response);
        return Array.isArray(data) ? data : isRecord(data) ? list(data['items']) : [];
      }),
    );
  }

  /** Editor for a new role: every page, nothing granted. */
  loadNew(): Observable<RoleEditorData> {
    return this.master().pipe(map((master) => ({ record: null, tree: mergeTree(master, []), masterMissing: false })));
  }

  /**
   * Editor for an existing role: the role, then the permission master merged with its access.
   * When the master cannot be read the role's saved access is shown as it is.
   */
  loadExisting(id: string): Observable<RoleEditorData> {
    const body: RoleFindBody = { id, model: ROLE_MODEL, fields: ['status', 'name', 'desc', 'access'] };
    return this.api.post<unknown>(FIND_ENDPOINT, body, QUIET).pipe(
      map((response) => readRecord(payload(response), id)),
      switchMap((record) => {
        const saved = record?.access ?? [];
        return this.master().pipe(
          map((master): RoleEditorData => ({ record, tree: mergeTree(master, saved), masterMissing: false })),
          catchError(() => of<RoleEditorData>({ record, tree: saved, masterMissing: true })),
        );
      }),
    );
  }

  save(value: RoleFormValue, tree: RoleAccessParent[], id: string | null): Observable<ApiResponse<unknown>> {
    const body: RoleSaveBody = {
      model: ROLE_MODEL,
      data: {
        name: value.name.trim(),
        desc: value.desc.trim(),
        status: value.status === 'true',
        access: tree,
        ...(id ? { _id: id } : {}),
      },
    };
    return this.api.post<unknown>(SAVE_ENDPOINT, body, QUIET);
  }

  delete(id: string): Observable<ApiResponse<unknown>> {
    const body: RoleDeleteBody = { model: ROLE_MODEL, id };
    return this.api.post<unknown>(DELETE_ENDPOINT, body, QUIET);
  }

  form(): RoleForm {
    return new FormGroup({
      name: new FormControl('', {
        nonNullable: true,
        validators: [
          Validators.required,
          Validators.maxLength(ROLE_NAME_MAX_LENGTH),
          Validators.pattern(NO_BRACES_PATTERN),
        ],
      }),
      desc: new FormControl('', {
        nonNullable: true,
        validators: [Validators.maxLength(ROLE_DESC_MAX_LENGTH), Validators.pattern(NO_BRACES_PATTERN)],
      }),
      status: new FormControl<RoleStatusValue>('true', { nonNullable: true, validators: [Validators.required] }),
    });
  }
}
