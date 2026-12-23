import { Observable, from, of } from 'rxjs';
import { catchError, concatMap, map, toArray } from 'rxjs/operators';

import { User, UserListQuery, UserRole, UserStatus } from '../models/auth.model';
import { ApiService } from '../services/api.service';

/**
 * List helpers of the two user screens (Masters > User Management and Merchant User
 * Management): page sizes, query building, permission rules and the sequential bulk delete.
 */

/** Page size of the user lists. */
export const USER_PAGE_SIZE = 10;
export const USER_PAGE_SIZE_OPTIONS: readonly number[] = [10, 25, 50, 100];

export const NO_PERMISSION_MESSAGES = {
  create:
    'You do not have permission to create new users. Please contact your administrator for access.',
  edit: 'You do not have permission to edit users. Please contact your administrator for access.',
  delete:
    'You do not have permission to delete users. Please contact your administrator for access.',
} as const;

/** Emitted by the add / edit user forms (`userAdded`). */
export interface UserSavedEvent {
  status: boolean;
  message: string;
  /** Saved, but part of the request did not apply: show the message as a warning. */
  warning?: boolean;
}

/** Filters of a user list page. Both search bars feed `search` (the API matches name OR email). */
export interface UserListFilters {
  page: number;
  limit: number;
  status: UserStatus | null;
  search: string;
  merchantId?: string | null;
}

export interface BulkDeleteFailure {
  id: string;
  message: string;
}

export interface BulkDeleteResult {
  deleted: string[];
  failed: BulkDeleteFailure[];
}

export interface DeleteOutcome {
  type: 'success' | 'warning' | 'error';
  message: string;
}

/** Page filters -> `GET /core/users` query. */
export function buildUserListParams(
  filters: UserListFilters,
  roles: readonly UserRole[],
): UserListQuery {
  const params: UserListQuery = {
    page: filters.page,
    limit: filters.limit,
    sort: '-createdAt',
    role: roles,
  };
  if (filters.status) {
    params.status = filters.status;
  }
  const search = filters.search.trim();
  if (search) {
    params.q = search.slice(0, 100);
  }
  if (filters.merchantId) {
    params.merchantId = filters.merchantId;
  }
  return params;
}

/** Nobody manages themselves; staff users only a Super Admin; merchant users any staff writer. */
export function canManageUser(
  target: User,
  currentUserId: string | null,
  isSuperAdmin: boolean,
): boolean {
  if (!currentUserId || target.id === currentUserId) {
    return false;
  }
  return target.role === 'merchant' || isSuperAdmin;
}

/** One DELETE after the other (the API has no bulk delete); collects what worked and what failed. */
export function runSequentialDeletes(
  ids: readonly string[],
  remove: (id: string) => Observable<unknown>,
): Observable<BulkDeleteResult> {
  if (!ids.length) {
    return of({ deleted: [], failed: [] });
  }
  return from(ids).pipe(
    concatMap((id) =>
      remove(id).pipe(
        map(() => ({ id, message: null as string | null })),
        catchError((error: unknown) =>
          of({ id, message: ApiService.toApiError(error).message || 'Failed to delete user(s).' }),
        ),
      ),
    ),
    toArray(),
    map((outcomes) => ({
      deleted: outcomes.filter((outcome) => outcome.message === null).map((outcome) => outcome.id),
      failed: outcomes
        .filter((outcome) => outcome.message !== null)
        .map((outcome) => ({ id: outcome.id, message: outcome.message ?? '' })),
    })),
  );
}

/** Toast of a (bulk) delete. A single refused delete shows the API's reason (LAST_SUPER_ADMIN). */
export function deleteOutcome(result: BulkDeleteResult): DeleteOutcome {
  const total = result.deleted.length + result.failed.length;
  if (!result.failed.length) {
    return { type: 'success', message: 'User(s) deleted successfully.' };
  }
  if (!result.deleted.length) {
    const reason = result.failed[0]?.message;
    return { type: 'error', message: total === 1 && reason ? reason : 'Failed to delete user(s).' };
  }
  return {
    type: 'warning',
    message:
      `Deleted ${result.deleted.length} of ${total} users. ` +
      `${result.failed.length} could not be deleted: ${result.failed[0].message}`,
  };
}

export function deleteConfirmation(users: readonly User[]): { title: string; message: string } {
  if (users.length === 1) {
    const user = users[0];
    return {
      title: 'Delete user',
      message: `Are you sure you want to delete "${user.name || user.email}"? They will no longer be able to sign in.`,
    };
  }
  return {
    title: 'Delete users',
    message: `Are you sure you want to delete ${users.length} users? They will no longer be able to sign in.`,
  };
}

/** The page to reload after deleting: one back when the current page was emptied. */
export function pageAfterDelete(page: number, rowsOnPage: number, deleted: number): number {
  return deleted > 0 && deleted >= rowsOnPage && page > 1 ? page - 1 : page;
}
