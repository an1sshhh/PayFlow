import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';

import {
  ApiResponse,
  CreateUserRequest,
  IdOnly,
  MERCHANT_ROLES,
  ROLE_LABELS,
  SelectOption,
  USER_ROLES,
  UpdateUserRequest,
  User,
  UserListQuery,
  UserRole,
  UserStatus,
} from '../shared/models';
import { ApiService } from '../shared/services';

export const ROLE_DESCRIPTIONS: Record<UserRole, string> = {
  admin: 'Runs the whole platform: every merchant, gateways and reconciliation.',
  owner: 'Full access to the merchant, including users, API keys and settings.',
  developer: 'Payments, refunds, routing rules, webhooks and API keys.',
  analyst: 'Read-only access to payments, routing and reports.',
};

/** Users of the panel (CONTRACT 13.3). */
@Injectable({ providedIn: 'root' })
export class UserManagementService {
  private readonly api = inject(ApiService);

  list(query: UserListQuery): Observable<ApiResponse<User[]>> {
    return this.api.get<User[]>('users', query);
  }

  /**
   * The merchant travels in the body (an admin picks it in the form; an owner's is implied), so
   * the admin's top-bar selection is not sent: creating an admin must not carry a merchant.
   */
  create(body: CreateUserRequest): Observable<ApiResponse<User>> {
    return this.api.post<User>('users', body, { skipErrorToast: true, skipMerchantScope: true });
  }

  update(id: string, body: UpdateUserRequest, quiet = true): Observable<ApiResponse<User>> {
    return this.api.patch<User>(`users/${id}`, body, { skipErrorToast: quiet });
  }

  resetPassword(id: string, newPassword: string): Observable<ApiResponse<User>> {
    return this.api.post<User>(
      `users/${id}/reset-password`,
      { newPassword },
      { skipErrorToast: true },
    );
  }

  remove(id: string): Observable<ApiResponse<IdOnly>> {
    return this.api.delete<IdOnly>(`users/${id}`);
  }

  /** Roles the signed-in user may assign: owners manage merchant roles, admins everything. */
  roleOptions(isAdmin: boolean): SelectOption<UserRole>[] {
    const roles = isAdmin ? USER_ROLES : MERCHANT_ROLES;
    return roles.map((role) => ({
      value: role,
      label: ROLE_LABELS[role],
      description: ROLE_DESCRIPTIONS[role],
    }));
  }

  statusOptions(): SelectOption<UserStatus>[] {
    return [
      { value: 'ACTIVE', label: 'Active' },
      { value: 'DISABLED', label: 'Disabled' },
    ];
  }

  /**
   * Strong temporary password that satisfies the API rule (8-72 characters, upper, lower,
   * digit, symbol), generated with the browser's CSPRNG.
   */
  generatePassword(length = 16): string {
    const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!@#$%&*?-_'];
    const all = sets.join('');
    const random = (max: number): number => {
      const buffer = new Uint32Array(1);
      crypto.getRandomValues(buffer);
      return buffer[0] % max;
    };
    const chars = sets.map((set) => set[random(set.length)]);
    while (chars.length < length) {
      chars.push(all[random(all.length)]);
    }
    for (let index = chars.length - 1; index > 0; index -= 1) {
      const swap = random(index + 1);
      [chars[index], chars[swap]] = [chars[swap], chars[index]];
    }
    return chars.join('');
  }
}
