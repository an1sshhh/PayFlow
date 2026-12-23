import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of, throwError } from 'rxjs';

import { User } from '../shared/models';
import { ApiError } from '../shared/services';
import { UserManagementService } from './user-management.service';
import {
  MERCHANT_PASSWORD_RULES,
  STAFF_PASSWORD_RULES,
  buildUserListParams,
  canManageUser,
  checkPassword,
  deleteConfirmation,
  deleteOutcome,
  hasKeyboardRun,
  hasSequentialRun,
  pageAfterDelete,
  runSequentialDeletes,
} from '../shared/utils';

function user(id: string, role: User['role'], name = id): User {
  return {
    id,
    email: `${id}@example.test`,
    name,
    role,
    merchantId: role === 'merchant' ? 'mer_1' : null,
    status: 'ACTIVE',
    lastLoginAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('password rules', () => {
  const unmet = (value: string): string[] =>
    checkPassword(value, STAFF_PASSWORD_RULES)
      .filter((check) => !check.met)
      .map((check) => check.label);

  it('accepts a strong staff password', () => {
    expect(unmet('Tr0ub4dor&Zebra')).toEqual([]);
  });

  it('reports each unmet staff rule', () => {
    expect(unmet('short')).toContain('At least 12 characters');
    expect(unmet('Adminx9!Adminx9!')).toEqual([
      'No common patterns (admin, password, qwerty, etc.)',
    ]);
    expect(unmet('Zx!7abcdefGHk2')).toEqual(['No sequential characters (123456, abcdef)']);
    expect(unmet('Pw!7asdfghTr2k')).toEqual(['No keyboard patterns (qwerty, asdfgh)']);
    expect(unmet('Pw7Kd9Lm2Qz4Xy#')).toEqual(['One special character (@$!%*?&)']);
  });

  it('detects runs and keyboard rows', () => {
    expect(hasSequentialRun('x234567y')).toBe(true);
    expect(hasSequentialRun('a1b2c3d4e5f6')).toBe(false);
    expect(hasKeyboardRun('ZXCVBN')).toBe(true);
    expect(hasKeyboardRun('qwe-rty')).toBe(false);
  });

  it('checks the merchant rules, spaces included', () => {
    const unmetMerchant = checkPassword('Good Pass 12!', MERCHANT_PASSWORD_RULES)
      .filter((check) => !check.met)
      .map((check) => check.label);
    expect(unmetMerchant).toEqual(['No spaces allowed']);
  });

  it('generates passwords that satisfy every staff rule', () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    const service = TestBed.inject(UserManagementService);
    for (let index = 0; index < 50; index += 1) {
      const password = service.generatePassword();
      expect(checkPassword(password, STAFF_PASSWORD_RULES).every((check) => check.met)).toBe(true);
    }
  });
});

describe('list helpers', () => {
  it('excludes Super Admin from assignable roles', () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const service = TestBed.inject(UserManagementService);
    expect(service.staffRoleOptions().map((option) => option.value)).toEqual(['admin']);
    expect(service.roleOptions(true).map((option) => option.value)).toEqual(['admin', 'merchant']);
  });

  it('builds the user list query', () => {
    expect(
      buildUserListParams(
        { page: 2, limit: 10, status: 'DISABLED', search: ' asha ', merchantId: 'mer_1' },
        ['merchant'],
      ),
    ).toEqual({
      page: 2,
      limit: 10,
      sort: '-createdAt',
      role: ['merchant'],
      status: 'DISABLED',
      q: 'asha',
      merchantId: 'mer_1',
    });
    expect(
      buildUserListParams({ page: 1, limit: 10, status: null, search: '' }, [
        'super_admin',
        'admin',
      ]),
    ).toEqual({
      page: 1,
      limit: 10,
      sort: '-createdAt',
      role: ['super_admin', 'admin'],
    });
  });

  it('lets nobody manage themselves and only a Super Admin manage staff', () => {
    expect(canManageUser(user('usr_me', 'super_admin'), 'usr_me', true)).toBe(false);
    expect(canManageUser(user('usr_2', 'admin'), 'usr_me', true)).toBe(true);
    expect(canManageUser(user('usr_2', 'admin'), 'usr_me', false)).toBe(false);
    expect(canManageUser(user('usr_3', 'merchant'), 'usr_me', false)).toBe(true);
  });

  it('words the delete confirmation for one and for several users', () => {
    expect(deleteConfirmation([user('usr_2', 'admin', 'Asha')])).toEqual({
      title: 'Delete user',
      message: 'Are you sure you want to delete "Asha"? They will no longer be able to sign in.',
    });
    expect(deleteConfirmation([user('a', 'admin'), user('b', 'admin')]).message).toBe(
      'Are you sure you want to delete 2 users? They will no longer be able to sign in.',
    );
  });

  it('steps back a page when the current page was emptied', () => {
    expect(pageAfterDelete(3, 2, 2)).toBe(2);
    expect(pageAfterDelete(3, 5, 2)).toBe(3);
    expect(pageAfterDelete(1, 1, 1)).toBe(1);
  });
});

describe('sequential deletes', () => {
  it('runs every delete in order and reports partial failures', async () => {
    const calls: string[] = [];
    const result = await firstValueFrom(
      runSequentialDeletes(['a', 'b', 'c'], (id) => {
        calls.push(id);
        return id === 'b'
          ? throwError(
              () =>
                new ApiError(
                  'The last active super admin cannot be removed',
                  409,
                  'LAST_SUPER_ADMIN',
                  'conflict',
                  null,
                  null,
                ),
            )
          : of(true);
      }),
    );
    expect(calls).toEqual(['a', 'b', 'c']);
    expect(result).toEqual({
      deleted: ['a', 'c'],
      failed: [{ id: 'b', message: 'The last active super admin cannot be removed' }],
    });
    expect(deleteOutcome(result).type).toBe('warning');
  });

  it('shows the API message when a single delete is refused', () => {
    expect(
      deleteOutcome({ deleted: [], failed: [{ id: 'a', message: 'Last super admin' }] }),
    ).toEqual({
      type: 'error',
      message: 'Last super admin',
    });
    expect(deleteOutcome({ deleted: ['a'], failed: [] })).toEqual({
      type: 'success',
      message: 'User(s) deleted successfully.',
    });
    expect(
      deleteOutcome({
        deleted: [],
        failed: [
          { id: 'a', message: 'x' },
          { id: 'b', message: 'y' },
        ],
      }).message,
    ).toBe('Failed to delete user(s).');
  });
});
