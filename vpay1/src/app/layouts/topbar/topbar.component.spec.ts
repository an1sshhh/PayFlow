import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { environment } from '../../../environments/environment';
import { AuthProfile } from '../../shared/models';
import { UserService } from '../../shared/services';
import { TopbarComponent } from './topbar.component';

const SESSION: AuthProfile = {
  user: {
    id: 'usr_me',
    email: 'ops@payflow.local',
    name: 'Priya Shah',
    role: 'admin',
    merchantId: null,
    status: 'ACTIVE',
    lastLoginAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  merchant: null,
  permissions: [],
};

describe('TopbarComponent', () => {
  let fixture: ComponentFixture<TopbarComponent>;
  let http: HttpTestingController;

  const element = (): HTMLElement => fixture.nativeElement as HTMLElement;

  beforeEach(async () => {
    // The profile modal content is a @defer block: resolve its metadata first.
    await TestBed.configureTestingModule({
      imports: [TopbarComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
      ],
    }).compileComponents();
    TestBed.inject(UserService).setSession(SESSION);
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(TopbarComponent);
    fixture.detectChanges();
  });

  afterEach(() => http.verify());

  it('greets the user and shows the profile trigger', () => {
    expect(element().textContent).toContain('Welcome, Priya Shah');
    expect(element().querySelector('.topbar__avatar')?.textContent?.trim()).toBe('PS');
    expect(element().querySelector('.topbar__user-button')?.textContent).toContain(
      'ops@payflow.local',
    );
  });

  it('lists View profile, Sign out, the last login and the version in the menu', () => {
    element().querySelector<HTMLButtonElement>('.topbar__user-button')?.click();
    fixture.detectChanges();
    const items = Array.from(element().querySelectorAll('.topbar__dropdown-item')).map((item) =>
      item.textContent?.trim(),
    );
    expect(items).toEqual(['View profile', 'Sign out']);
    const notes = Array.from(element().querySelectorAll('.topbar__dropdown-note')).map((note) =>
      note.textContent?.trim(),
    );
    expect(notes.length).toBe(2);
    expect(notes[1]).toBe(`Version ${environment.appVersion}`);
    // Last login: a label and its value, no colon.
    const login = element().querySelector('.topbar__dropdown-login');
    expect(login?.querySelector('.topbar__dropdown-note-label')?.textContent?.trim()).toBe(
      'Last login',
    );
    expect(login?.querySelector('.topbar__dropdown-note-value')?.textContent?.trim()).toBe(
      'First login',
    );
    expect(login?.textContent).not.toContain(':');
  });

  it('closes the menu on Escape and on an outside click', () => {
    const trigger = element().querySelector<HTMLButtonElement>('.topbar__user-button');
    trigger?.click();
    fixture.detectChanges();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    fixture.detectChanges();
    expect(element().querySelector('.topbar__dropdown')).toBeNull();

    trigger?.click();
    fixture.detectChanges();
    document.body.click();
    fixture.detectChanges();
    expect(element().querySelector('.topbar__dropdown')).toBeNull();
  });

  it('opens Profile settings from View profile', () => {
    element().querySelector<HTMLButtonElement>('.topbar__user-button')?.click();
    fixture.detectChanges();
    element().querySelector<HTMLButtonElement>('.topbar__dropdown-item')?.click();
    fixture.detectChanges();
    expect(fixture.componentInstance['profileOpen']()).toBe(true);
    expect(element().querySelector('.topbar__dropdown')).toBeNull();
    expect(document.body.textContent).toContain('Profile settings');
  });
});
