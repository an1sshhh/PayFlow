import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormGroup } from '@angular/forms';

import { User } from '../../../shared/models';
import { AddUserComponent } from './add-user.component';
import { UserSavedEvent } from '../../../shared/utils';

const CREATED: User = {
  id: 'usr_new',
  email: 'new@example.test',
  name: 'New Admin',
  role: 'admin',
  merchantId: null,
  status: 'ACTIVE',
  lastLoginAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('AddUserComponent (staff)', () => {
  let fixture: ComponentFixture<AddUserComponent>;
  let http: HttpTestingController;
  let events: UserSavedEvent[];

  const form = (): FormGroup => (fixture.componentInstance as unknown as { form: FormGroup }).form;
  const save = (): void => (fixture.componentInstance as unknown as { save: () => void }).save();

  function create(editMode: boolean, userId: string | null): void {
    TestBed.configureTestingModule({
      imports: [AddUserComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(AddUserComponent);
    fixture.componentRef.setInput('editMode', editMode);
    fixture.componentRef.setInput('userId', userId);
    events = [];
    fixture.componentInstance.userAdded.subscribe((event) => events.push(event));
    fixture.detectChanges();
  }

  afterEach(() => http.verify());

  it('creates the user, then suspends it when Suspended was picked', () => {
    create(false, null);
    form().setValue({
      name: 'New Admin',
      email: 'new@example.test',
      role: 'admin',
      status: 'DISABLED',
      password: 'Tr0ub4dor&Zebra',
    });
    save();

    const post = http.expectOne((req) => req.method === 'POST' && /\/users$/.test(req.url));
    expect(post.request.body).toEqual({
      name: 'New Admin',
      email: 'new@example.test',
      role: 'admin',
      password: 'Tr0ub4dor&Zebra',
    });
    post.flush({ status: true, message: 'User created', data: CREATED, error: null });

    const patch = http.expectOne(
      (req) => req.method === 'PATCH' && /\/users\/usr_new$/.test(req.url),
    );
    expect(patch.request.body).toEqual({ status: 'DISABLED' });
    patch.flush({
      status: true,
      message: 'User disabled',
      data: { ...CREATED, status: 'DISABLED' },
      error: null,
    });

    expect(events).toEqual([{ status: true, message: 'User created successfully' }]);
  });

  it('keeps the form invalid until the password meets every rule', () => {
    create(false, null);
    form().patchValue({
      name: 'A',
      email: 'a@example.test',
      role: 'admin',
      status: 'ACTIVE',
      password: 'Password123!',
    });
    expect(form().invalid).toBe(true);
    form().patchValue({ password: 'Tr0ub4dor&Zebra' });
    expect(form().valid).toBe(true);
  });

  it('reports an email that is already taken', () => {
    create(false, null);
    form().setValue({
      name: 'New Admin',
      email: 'taken@example.test',
      role: 'admin',
      status: 'ACTIVE',
      password: 'Tr0ub4dor&Zebra',
    });
    save();
    http
      .expectOne((req) => req.method === 'POST')
      .flush(
        {
          status: false,
          message: 'Email already registered',
          data: null,
          error: { code: 'EMAIL_ALREADY_EXISTS', type: 'conflict', details: null },
        },
        { status: 409, statusText: 'Conflict' },
      );
    expect(events).toEqual([{ status: false, message: 'A user with this email already exists' }]);
    expect(form().get('email')?.errors).toEqual({
      server: 'A user with this email already exists',
    });
  });

  it('loads the user in edit mode and saves name, role and status', () => {
    create(true, 'usr_new');
    http
      .expectOne((req) => req.method === 'GET' && /\/users\/usr_new$/.test(req.url))
      .flush({ status: true, message: 'User', data: CREATED, error: null });
    expect(form().get('password')?.disabled).toBe(true);
    expect(form().get('name')?.value).toBe('New Admin');

    form().patchValue({ status: 'DISABLED' });
    save();
    const patch = http.expectOne((req) => req.method === 'PATCH');
    expect(patch.request.body).toEqual({ name: 'New Admin', role: 'admin', status: 'DISABLED' });
    patch.flush({ status: true, message: 'User disabled', data: CREATED, error: null });
    expect(events).toEqual([{ status: true, message: 'User updated successfully' }]);
  });
});
