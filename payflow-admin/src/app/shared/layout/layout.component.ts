import { Component, OnInit, OnDestroy, Inject, PLATFORM_ID } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { Router, RouterModule, NavigationEnd } from '@angular/router';
import { Subject, takeUntil, filter } from 'rxjs';
import { AuthService } from '../../shared/services/auth.service';
import { MainLayoutComponent } from '../../layouts/main-layout.component';

interface NavigationItem {
  label: string;
  route: string;
  icon: string;
  children?: NavigationItem[];
}

@Component({
  selector: 'app-layout',
  standalone: true,
  imports: [RouterModule, MainLayoutComponent],
  templateUrl: './layout.component.html',
  styleUrls: ['./layout.component.scss']
})
export class LayoutComponent implements OnInit, OnDestroy {
  sidebarCollapsed = false;
  showUserDropdown = false;
  currentPageTitle = 'Dashboard';
  notificationCount = 3;
  isMobile = false;

  navigationItems: NavigationItem[] = [
    {
      label: 'Dashboard',
      route: '/dashboard',
      icon: '📊'
    },
    {
      label: 'Users',
      route: '/users',
      icon: '👥'
    },
    {
      label: 'Reports',
      route: '/reports',
      icon: '📈'
    },
    {
      label: 'UI Components',
      route: '/ui-components',
      icon: '🎨'
    },
    {
      label: 'Settings',
      route: '/settings',
      icon: '⚙️'
    }
  ];

  private readonly destroy$ = new Subject<void>();

  constructor(
    private readonly authService: AuthService,
    private readonly router: Router,
    @Inject(PLATFORM_ID) private readonly platformId: Object
  ) {
    // Don't call checkMobile() here - it will be called in ngOnInit
  }

  ngOnInit(): void {
    // Check mobile status only in browser environment
    if (isPlatformBrowser(this.platformId)) {
      this.checkMobile();
      
      // Handle window resize
      window.addEventListener('resize', () => {
        this.checkMobile();
      });

      // Close dropdowns when clicking outside
      document.addEventListener('click', (event) => {
        const target = event.target as HTMLElement;
        if (!target.closest('.user-dropdown')) {
          this.showUserDropdown = false;
        }
      });
    }

    // Listen for route changes to update page title
    this.router.events
      .pipe(
        filter(event => event instanceof NavigationEnd),
        takeUntil(this.destroy$)
      )
      .subscribe((event: NavigationEnd) => {
        this.updatePageTitle(event.url);
      });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  private checkMobile(): void {
    if (isPlatformBrowser(this.platformId) && typeof window !== 'undefined') {
      this.isMobile = window.innerWidth < 768;
      if (this.isMobile) {
        this.sidebarCollapsed = true;
      }
    }
  }

  private updatePageTitle(url: string): void {
    const route = url.split('?')[0]; // Remove query params
    const navItem = this.navigationItems.find(item => item.route === route);
    this.currentPageTitle = navItem?.label || 'Dashboard'; // NOSONAR
  }

  toggleSidebar(): void {
    this.sidebarCollapsed = !this.sidebarCollapsed;
  }

  closeSidebar(): void {
    if (this.isMobile) {
      this.sidebarCollapsed = true;
    }
  }

  toggleUserDropdown(): void {
    this.showUserDropdown = !this.showUserDropdown;
  }

  getCurrentUserName(): string {
    const user = this.authService.getCurrentUser();
    return user ? `${user.firstName} ${user.lastName}` : 'User';
  }

  getCurrentUserRole(): string {
    const user = this.authService.getCurrentUser();
    return user ? user.role.charAt(0).toUpperCase() + user.role.slice(1) : '';
  }

  getUserInitials(): string {
    const user = this.authService.getCurrentUser();
    if (user) {
      return `${user.firstName.charAt(0)}${user.lastName.charAt(0)}`.toUpperCase();
    }
    return 'U';
  }

  logout(): void {
    this.authService.logout();
  }
}
