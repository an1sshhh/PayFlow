import { SelectOption, User, UserRole, UserStatus } from '../shared/models';

/**
 * Types of the user screens that go beyond CONTRACT 13.3: the "Deleted" status filter with
 * restore, and the phone number / account lock of a user. Their endpoints are planned (the
 * PayFlow API does not serve them yet); the pages show `<pf-api-pending-banner />` meanwhile.
 */

/** Status filter of the user lists: the API statuses plus "Deleted" (soft-deleted users). */
export type UserStatusFilter = UserStatus | 'DELETED';

export const DELETED_STATUS: UserStatusFilter = 'DELETED';

export const USER_STATUS_FILTER_OPTIONS: readonly SelectOption<UserStatusFilter>[] = [
  { value: 'ACTIVE', label: 'Active' },
  { value: 'DISABLED', label: 'Suspended' },
  { value: 'DELETED', label: 'Deleted' },
];

/** A soft-deleted user as the planned deleted-users list returns it. */
export interface DeletedUser extends User {
  deletedAt: string | null;
}

/** Collections of the planned list / restore endpoints. */
export type UserCollection = 'user_management' | 'merchant_login';

/** Body of the planned `POST base/filter` listing soft-deleted users, newest deletion first. */
export interface DeletedUserFilterBody {
  model: UserCollection;
  filters: {
    isDeleted: true;
    role: readonly UserRole[];
    q?: string;
    merchantId?: string;
  };
  page: number;
  limit: number;
  sort: '-deletedAt';
}

/** Filters of a deleted-users list. */
export interface DeletedUserListFilters {
  page: number;
  limit: number;
  search: string;
  merchantId?: string | null;
}

/** Body of the planned `POST base/admin-user/restore` / `POST base/merchant-user/restore`. */
export interface RestoreUsersBody {
  ids: string[];
}

/** Phone number and account lock of a user (not part of the PayFlow user yet). */
export interface UserExtras {
  phoneNo: string;
  locked: boolean;
}

/** Body of the planned `POST user_management/create` for the staff extras. */
export interface StaffExtrasBody {
  model: 'user_management';
  data: {
    _id: string;
    phone_no: string | null;
    isLocked: boolean;
  };
}

/** 10 digits, digits only (the reference "Phone No" rule of the staff form). */
export const STAFF_PHONE_PATTERN = /^\d{10}$/;

export const STAFF_PHONE_ERRORS: Record<string, string> = {
  pattern: 'Phone number must be exactly 10 digits (digits only)',
};

/** Reads the optional phone number and lock flag from a user record (absent -> empty / false). */
export function readUserExtras(user: User): UserExtras {
  const record = user as unknown as Record<string, unknown>;
  const phone = record['phoneNo'] ?? record['phone_no'] ?? record['phone'];
  const locked = record['isLocked'] ?? record['locked'];
  return {
    phoneNo: typeof phone === 'string' ? phone : '',
    locked: locked === true,
  };
}

export function restoreConfirmation(users: readonly User[]): { title: string; message: string } {
  if (users.length === 1) {
    const user = users[0];
    return {
      title: 'Restore user',
      message: `Are you sure you want to restore "${user.name || user.email}"? They will be able to sign in again with their previous status.`,
    };
  }
  return {
    title: 'Restore users',
    message: `Are you sure you want to restore ${users.length} users? They will be able to sign in again with their previous status.`,
  };
}
