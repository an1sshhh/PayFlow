import { Injectable, inject } from '@angular/core';
import { Observable, of } from 'rxjs';
import { catchError, map, switchMap } from 'rxjs/operators';

// Direct paths: the top bar (initial bundle) imports this file.
import { ChangePasswordResponse, User } from '../shared/models/auth.model';
import { ApiService } from '../shared/services/api.service';
import { AuthService } from '../shared/services/auth.service';
import { formatDisplayDateTime } from '../shared/utils/date.util';
import {
  AccountInformation,
  ProfileDetails,
  SaveAccountInformationBody,
  buildSaveDetailsBody,
  readAccountInformation,
  readProfileDetails,
} from './profile.models';

/** Tabs of Profile Settings. */
export type ProfileTab = 'personal' | 'account' | 'password';

/** Planned endpoints (reference paths): the tabs report their errors themselves. */
const PLANNED = { skipErrorToast: true } as const;

/**
 * Last login of the profile card in the app-wide display format ("16 Dec 2026, 09:15", 24h, as
 * in the top bar menu), or "First login" before the first recorded sign-in.
 */
export function lastLoginDisplay(lastLoginAt: string | null | undefined): string {
  return formatDisplayDateTime(lastLoginAt, 'First login');
}

/** Initials for the avatar: first and last word of the name ("Priya Shah" -> "PS"). */
export function initialsOf(name: string | null | undefined): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    return '?';
  }
  const letters =
    parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : parts[0].slice(0, 2);
  return letters.toUpperCase();
}

/** First / Last Name of the Personal Information tab (the PayFlow user has one `name`). */
export interface PersonName {
  firstName: string;
  lastName: string;
}

/** "Asha Rao Iyer" -> { firstName: 'Asha', lastName: 'Rao Iyer' } (split on the first space). */
export function splitPersonName(name: string | null | undefined): PersonName {
  const trimmed = (name ?? '').trim().replace(/\s+/g, ' ');
  const space = trimmed.indexOf(' ');
  if (space === -1) {
    return { firstName: trimmed, lastName: '' };
  }
  return { firstName: trimmed.slice(0, space), lastName: trimmed.slice(space + 1) };
}

export function joinPersonName(firstName: string, lastName: string): string {
  return [firstName, lastName]
    .map((part) => part.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .join(' ');
}

/** Signed-in user's own profile: name (Super Admin only) and password. */
@Injectable({ providedIn: 'root' })
export class ProfileService {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);

  /**
   * `PATCH /core/users/:userId { name }` (the users API is staff only and edits of staff users
   * need a Super Admin), then reloads the session so the top bar shows the new name.
   */
  updateName(userId: string, name: string): Observable<User> {
    return this.api
      .patch<User>(
        `users/${encodeURIComponent(userId)}`,
        { name: name.trim() },
        { skipErrorToast: true },
      )
      .pipe(
        map((response) => response.data),
        // The name is saved even when the session reload fails; the header catches up later.
        switchMap((user) =>
          this.auth.loadProfile().pipe(
            map(() => user),
            catchError(() => of(user)),
          ),
        ),
      );
  }

  /** Customer info and avatar (planned: `GET user_management/get_profile`). */
  getDetails(): Observable<ProfileDetails> {
    return this.api
      .get<unknown>('user_management/get_profile', null, PLANNED)
      .pipe(map((response) => readProfileDetails(response.data)));
  }

  /** Saves customer info and avatar (planned: `POST user_management/save_profile`). */
  saveDetails(details: ProfileDetails): Observable<string> {
    return this.api
      .post<unknown>('user_management/save_profile', buildSaveDetailsBody(details), PLANNED)
      .pipe(map((response) => response.message));
  }

  /** Username, language, time zone (planned: `GET user_management/get_accountinfo`). */
  getAccountInformation(fallbackName: string): Observable<AccountInformation> {
    return this.api
      .get<unknown>('user_management/get_accountinfo', null, PLANNED)
      .pipe(map((response) => readAccountInformation(response.data, fallbackName)));
  }

  /** Saves the account information (planned: `POST user_management/save`). */
  saveAccountInformation(body: SaveAccountInformationBody): Observable<string> {
    return this.api
      .post<unknown>('user_management/save', body, PLANNED)
      .pipe(map((response) => response.message));
  }

  /** `POST /core/auth/change-password`; the response carries fresh tokens (stored by AuthService). */
  changePassword(currentPassword: string, newPassword: string): Observable<ChangePasswordResponse> {
    return this.auth.changePassword({ currentPassword, newPassword });
  }
}
