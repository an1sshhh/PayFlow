import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { of } from 'rxjs';

import { PAGE_PERMISSIONS } from '../../app.permissions';
import { AuthService } from '../../shared/services/auth.service';
import { UserService } from '../../shared/services/user.service';
import { SidebarComponent } from './sidebar.component';

@Component({ selector: 'app-blank', standalone: true, template: '' })
class BlankComponent {}

describe('SidebarComponent', () => {
  let fixture: ComponentFixture<SidebarComponent>;
  let router: Router;
  let navigated: number;

  async function render(collapsed: boolean, url = '/transactions'): Promise<void> {
    await router.navigateByUrl(url);
    fixture = TestBed.createComponent(SidebarComponent);
    fixture.componentRef.setInput('collapsed', collapsed);
    navigated = 0;
    fixture.componentInstance.navigated.subscribe(() => navigated++);
    await settle();
  }

  async function settle(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const query = (selector: string) =>
    (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(selector);
  const dashboard = () => query('a.sidebar__parent[href="/dashboard"]');

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'dashboard', component: BlankComponent },
          { path: 'transactions', component: BlankComponent },
        ]),
        { provide: AuthService, useValue: { ensureSession: () => of(true) } },
      ],
    });
    TestBed.inject(UserService).setSession({
      user: {
        id: 'usr_1',
        email: 'admin@example.test',
        name: 'Admin',
        role: 'admin',
        merchantId: null,
        status: 'ACTIVE',
        lastLoginAt: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      merchant: null,
      permissions: Object.values(PAGE_PERMISSIONS).map((pair) => ({
        ...pair,
        canView: true,
        canWrite: false,
      })),
    });
    router = TestBed.inject(Router);
  });

  for (const collapsed of [false, true]) {
    it(`opens the dashboard directly from the ${collapsed ? 'icon rail' : 'expanded menu'}`, async () => {
      await render(collapsed);
      const link = dashboard();
      expect(link).toBeTruthy();
      expect(link?.hasAttribute('aria-expanded')).toBe(false);
      expect(link?.hasAttribute('aria-current')).toBe(false);
      expect(link?.querySelector('.sidebar__chevron')).toBeNull();
      expect(link?.closest('li')?.querySelector('.sidebar__submenu')).toBeNull();
      expect(link?.getAttribute('aria-label')).toBe(collapsed ? 'Dashboard' : null);

      link?.click();
      await settle();
      expect(router.url).toBe('/dashboard');
      expect(navigated).toBe(1);
      expect(query('.sidebar__flyout')).toBeNull();
      expect(dashboard()?.getAttribute('aria-current')).toBe('page');
      expect(dashboard()?.classList).toContain('sidebar__parent--active');
    });
  }

  it('keeps the submenu of the other parents', async () => {
    await render(false);
    const payments = query('button[aria-controls="sidebar-submenu-payments"]');
    expect(payments?.getAttribute('aria-expanded')).toBe('true');
    expect(query('#sidebar-submenu-payments')?.textContent?.trim()).toBe('Transactions');
  });

  it('opens a flyout for the other parents on the icon rail', async () => {
    await render(true);
    query('button[aria-label="Payments"]')?.click();
    await settle();
    expect(query('.sidebar__flyout')?.textContent).toContain('Transactions');
  });
});
