import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  TestRequest,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl } from '@angular/forms';
import { provideRouter } from '@angular/router';

import { PAGE_PERMISSIONS } from '../app.permissions';
import { AuthProfile, Permission, User } from '../shared/models';
import { UserService } from '../shared/services';
import { UserManagementComponent } from './user-management.component';

const ME: User = {
  id: 'usr_me',
  email: 'me@example.test',
  name: 'Me',
  role: 'super_admin',
  merchantId: null,
  status: 'ACTIVE',
  lastLoginAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const EVERYTHING: Permission[] = Object.values(PAGE_PERMISSIONS).map((entry) => ({
  ...entry,
  canView: true,
  canWrite: true,
}));

describe('UserManagementComponent', () => {
  let fixture: ComponentFixture<UserManagementComponent>;
  let http: HttpTestingController;

  const component = (): Record<string, unknown> =>
    fixture.componentInstance as unknown as Record<string, unknown>;
  const call = (name: string, ...args: unknown[]): void =>
    (component()[name] as (...values: unknown[]) => void).apply(fixture.componentInstance, args);
  const control = (name: string): FormControl<string> => component()[name] as FormControl<string>;
  const expectList = (): TestRequest =>
    http.expectOne((request) => request.method === 'GET' && /\/users$/.test(request.url));
  const respond = (request: TestRequest): void =>
    request.flush({
      status: true,
      message: 'Users',
      data: [ME],
      error: null,
      pagination: { currentPage: 1, limit: 10, totalPages: 1, totalItems: 1 },
    });

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [UserManagementComponent],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    TestBed.inject(UserService).setSession({
      user: ME,
      merchant: null,
      permissions: EVERYTHING,
    } as AuthProfile);
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(UserManagementComponent);
    fixture.detectChanges();
  });

  afterEach(() => http.verify());

  it('lists staff users only, newest first, ten per page', () => {
    const request = expectList();
    expect(request.request.params.get('role')).toBe('super_admin,admin');
    expect(request.request.params.get('sort')).toBe('-createdAt');
    expect(request.request.params.get('limit')).toBe('10');
    expect(request.request.params.get('page')).toBe('1');
    respond(request);
  });

  it('searches by name with q and clears the email search', () => {
    respond(expectList());
    control('emailSearch').setValue('old@example.test');

    call('onNameSearch', 'Asha');

    const request = expectList();
    expect(request.request.params.get('q')).toBe('Asha');
    expect(request.request.params.get('page')).toBe('1');
    expect(control('emailSearch').value).toBe('');
    respond(request);
  });

  it('searches by email with q and clears the name search', () => {
    respond(expectList());
    control('nameSearch').setValue('Asha');

    call('onEmailSearch', 'asha@example.test');

    const request = expectList();
    expect(request.request.params.get('q')).toBe('asha@example.test');
    expect(control('nameSearch').value).toBe('');
    respond(request);
  });

  it('drops q when the search is cleared and on Reset', () => {
    respond(expectList());
    call('onNameSearch', 'Asha');
    respond(expectList());

    call('resetFilters');

    const request = expectList();
    expect(request.request.params.has('q')).toBe(false);
    expect(request.request.params.has('status')).toBe(false);
    respond(request);
  });

  it('never offers actions on the signed-in user', () => {
    respond(expectList());
    const canManage = component()['canManage'] as (user: User) => boolean;
    expect(canManage.call(fixture.componentInstance, ME)).toBe(false);
    expect(canManage.call(fixture.componentInstance, { ...ME, id: 'usr_2', role: 'admin' })).toBe(
      true,
    );
  });
});
