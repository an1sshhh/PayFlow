import { Component, DestroyRef, inject, signal } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { filter } from 'rxjs/operators';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

import { ApiService } from '../shared/services/api.service';
import { StorageKeys, StorageService } from '../shared/services/storage.service';
import { SidebarComponent } from './sidebar/sidebar.component';
import { TopbarComponent } from './topbar/topbar.component';

/**
 * Application frame: sidebar + top bar + scrolling content area (projected).
 * Desktop: the sidebar is fixed and can collapse to an icon rail (remembered).
 * Below desktop: the sidebar is an off-canvas panel opened from the top bar.
 */
@Component({
  selector: 'app-main-layout',
  standalone: true,
  imports: [SidebarComponent, TopbarComponent],
  templateUrl: './main-layout.component.html',
  styleUrls: ['./main-layout.component.scss'],
})
export class MainLayoutComponent {
  private readonly storage = inject(StorageService);
  protected readonly api = inject(ApiService);

  protected readonly collapsed = signal(
    this.storage.get<boolean>(StorageKeys.SIDEBAR_COLLAPSED) ?? false,
  );
  protected readonly mobileOpen = signal(false);

  constructor() {
    inject(Router)
      .events.pipe(
        filter((event) => event instanceof NavigationEnd),
        takeUntilDestroyed(inject(DestroyRef)),
      )
      .subscribe(() => this.mobileOpen.set(false));
  }

  protected toggleCollapsed(): void {
    this.collapsed.update((collapsed) => !collapsed);
    this.storage.set(StorageKeys.SIDEBAR_COLLAPSED, this.collapsed());
  }

  protected toggleMobile(): void {
    this.mobileOpen.update((open) => !open);
  }

  protected closeMobile(): void {
    this.mobileOpen.set(false);
  }
}
