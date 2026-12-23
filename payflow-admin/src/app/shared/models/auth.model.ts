/** Authentication and identity types (docs/CONTRACT.md sections 10, 13.1, 13.3). */

export type UserRole = 'super_admin' | 'admin' | 'merchant';
export type AssignableUserRole = Exclude<UserRole, 'super_admin'>;
export type UserStatus = 'ACTIVE' | 'DISABLED';

/** Status labels of the user screens: the API's DISABLED reads "Suspended". */
export const USER_STATUS_LABELS: Record<UserStatus, string> = {
  ACTIVE: 'Active',
  DISABLED: 'Suspended',
};

export const USER_ROLES: readonly UserRole[] = ['super_admin', 'admin', 'merchant'];
/** Staff work across merchants (top-bar picker); merchant users are pinned to their own merchant. */
export const STAFF_ROLES: readonly UserRole[] = ['super_admin', 'admin'];
export const MERCHANT_ROLES: readonly UserRole[] = ['merchant'];

export const ROLE_LABELS: Record<UserRole, string> = {
  super_admin: 'Super Admin',
  admin: 'Admin',
  merchant: 'Merchant user',
};

export type MerchantPermission = 'transactions' | 'refunds' | 'ledger' | 'webhooks' | 'settings';
export interface MerchantAccess {
  role: 'ADMIN' | 'USER';
  permissions: MerchantPermission[];
}

export interface User {
  merchantAccess?: MerchantAccess;
  id: string;
  email: string;
  name: string;
  role: UserRole;
  /** `null` for staff (Super Admin, Admin). */
  merchantId: string | null;
  status: UserStatus;
  tokenVersion?: number;
  lastLoginAt: string | null;
  createdBy?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** The merchant summary returned inside an auth session. */
export interface SessionMerchant {
  id: string;
  name: string;
  slug: string;
  status: 'ACTIVE' | 'SUSPENDED';
}

export interface AuthTokens {
  tokenType: 'Bearer';
  accessToken: string;
  refreshToken: string;
  /** Seconds until the access token expires. */
  expiresIn: number;
  refreshExpiresIn: number;
}

/** One entry of the role's navigation permissions. */
export interface Permission {
  parentLabel: string;
  childLabel: string;
  canView: boolean;
  canWrite: boolean;
}

/** Route metadata read by adminPermissionGuard: `data: { permission: { parentLabel, childLabel } }`. */
export interface RoutePermission {
  parentLabel: string;
  childLabel: string;
}

/** Response of login and refresh. */
export interface AuthSession {
  user: User;
  merchant: SessionMerchant | null;
  tokens: AuthTokens;
  permissions: Permission[];
}

/** Response of `GET /auth/me`. */
export interface AuthProfile {
  user: User;
  merchant: SessionMerchant | null;
  permissions: Permission[];
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface ChangePasswordRequest {
  currentPassword: string;
  newPassword: string;
}

export interface ChangePasswordResponse {
  tokens: AuthTokens;
}

export interface CreateUserRequest {
  email: string;
  name: string;
  role: AssignableUserRole;
  password: string;
  merchantId?: string;
}

export interface UpdateUserRequest {
  name?: string;
  role?: AssignableUserRole;
  status?: UserStatus;
}

export interface ResetUserPasswordRequest {
  newPassword: string;
}

export interface UserListQuery {
  page?: number;
  limit?: number;
  sort?: string;
  /** One role or several (sent comma separated). */
  role?: UserRole | readonly UserRole[];
  status?: UserStatus;
  q?: string;
  /** Staff: list one merchant's users. */
  merchantId?: string;
}

/** Password rule of the API: 8-72 characters, lower + upper case letter, digit and symbol. */
export const PASSWORD_PATTERN = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,72}$/;
export const PASSWORD_HINT =
  '8-72 characters with an uppercase letter, a lowercase letter, a digit and a symbol.';
