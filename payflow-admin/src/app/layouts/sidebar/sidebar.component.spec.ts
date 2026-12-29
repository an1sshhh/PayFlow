import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SimpleAccessService } from '../../shared/services/simpleaccess.service';
import { SidebarComponent } from './sidebar.component';

const componentAccess = [
  { label: 'Dashboard', icon: '/assets/x/dashboard.svg', children: [{ label: 'Dashboard', route: '/dashboard' }] },
  {
    label: 'Masters',
    icon: '/assets/x/medal.svg',
    children: [
      { label: 'Card Vaults', route: '/card-vault' },
      { label: 'Bin List', route: '/bin-list' },
    ],
  },
];

describe('SidebarComponent', () => {
  let fixture: ComponentFixture<SidebarComponent>;
  let page: HTMLElement;
  let loading: boolean[];

  function create(access: unknown[]): void {
    loading = [];
    TestBed.configureTestingModule({
      imports: [SidebarComponent],
      providers: [
        provideRouter([]),
        { provide: SimpleAccessService, useValue: { loadUserAccess: () => of({ componentAccess: access }) } },
      ],
    });
    fixture = TestBed.createComponent(SidebarComponent);
    fixture.componentInstance.sidebarToggle.subscribe(value => loading.push(value));
    page = fixture.nativeElement;
    fixture.detectChanges();
  }

  const group = () => page.querySelector<HTMLButtonElement>('.section button.item')!;

  // jsdom has no matchMedia: answer as a desktop window.
  beforeEach(() => {
    vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: true, addListener: vi.fn(), removeListener: vi.fn() }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('links a lone child named after its parent directly', () => {
    create(componentAccess);
    expect(page.querySelector('a.item')?.getAttribute('href')).toBe('/dashboard');
    expect(loading).toEqual([false]);
  });

  it('keeps the layout loading while there is no menu', () => {
    create([]);
    expect(loading).toEqual([true]);
  });

  it('opens and closes a group', () => {
    create(componentAccess);
    expect(group().getAttribute('aria-expanded')).toBe('false');
    group().click();
    fixture.detectChanges();
    expect(group().getAttribute('aria-expanded')).toBe('true');
    expect(Array.from(page.querySelectorAll('.child'), a => a.getAttribute('href'))).toEqual(['/card-vault', '/bin-list']);
    group().click();
    fixture.detectChanges();
    expect(group().getAttribute('aria-expanded')).toBe('false');
  });

  it('shows a group as a menu beside its icon when collapsed', () => {
    create(componentAccess);
    fixture.componentInstance.toggleSidebar();
    fixture.detectChanges();
    expect(page.classList).toContain('is-compact');
    expect(group().getAttribute('aria-haspopup')).toBe('menu');
    group().click();
    fixture.detectChanges();
    expect(document.querySelectorAll('[role=menu] [role=menuitem]').length).toBe(2);
  });

  it('starts with the search, and the dashboard stands above the groups', () => {
    create(componentAccess);
    const opened = vi.fn();
    fixture.componentInstance.searchOpen.subscribe(opened);
    page.querySelector<HTMLButtonElement>('.menu > :first-child')!.click();
    expect(opened).toHaveBeenCalledTimes(1);
    expect(Array.from(page.querySelectorAll('.heading'), e => e.textContent)).toEqual(['Setup']);
  });
});
