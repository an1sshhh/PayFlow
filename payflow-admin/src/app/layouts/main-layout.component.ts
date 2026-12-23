import { DOCUMENT } from '@angular/common';
import {
  Component,
  DestroyRef,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { filter } from 'rxjs/operators';

import { PfSpinnerComponent } from '../shared/components/ui-components/pf-spinner/pf-spinner.component';
import { ApiService } from '../shared/services/api.service';
import { StorageKeys, StorageService } from '../shared/services/storage.service';
import { UserService } from '../shared/services/user.service';
import { SidebarComponent } from './sidebar/sidebar.component';
import { TopbarComponent } from './topbar/topbar.component';

const DESKTOP_MIN_WIDTH = 992;

/**
 * Application frame: sidebar + top bar + scrolling content area (projected).
 * Desktop: the sidebar is fixed and can collapse to an icon rail (remembered).
 * Below desktop: the sidebar is an off-canvas panel opened from the top bar; the overlay, Escape
 * and a link tap close it, and the page does not scroll while it is open.
 * A full-screen loader covers the frame until the menu and the signed-in user are loaded (the
 * page renders underneath, so charts and tables get their real size).
 */
@Component({
  selector: 'app-main-layout',
  standalone: true,
  imports: [SidebarComponent, TopbarComponent, PfSpinnerComponent],
  templateUrl: './main-layout.component.html',
  styleUrls: ['./main-layout.component.scss'],
  host: {
    '(document:keydown.escape)': 'closeMobile()',
    '(window:resize)': 'onResize()',
  },
})
export class MainLayoutComponent {
  private readonly storage = inject(StorageService);
  private readonly userService = inject(UserService);
  private readonly document = inject(DOCUMENT);
  protected readonly api = inject(ApiService);

  protected readonly collapsed = signal(
    this.storage.get<boolean>(StorageKeys.SIDEBAR_COLLAPSED) ?? false,
  );
  protected readonly mobileOpen = signal(false);
  private readonly menuReady = signal(false);
  /** False while the menu or the user is still loading: the loader covers the frame. */
  protected readonly ready = computed(() => this.menuReady() && this.userService.user() !== null);
  /**
   * Width / margin / slide transitions are switched on two frames after the first render, so a
   * stored collapsed preference applies instantly on load instead of animating 248 -> 64px.
   */
  protected readonly animated = signal(false);

  constructor() {
    const destroyRef = inject(DestroyRef);
    inject(Router)
      .events.pipe(
        filter((event) => event instanceof NavigationEnd),
        takeUntilDestroyed(destroyRef),
      )
      .subscribe(() => this.mobileOpen.set(false));

    effect(() => {
      this.document.body.classList.toggle('pf-nav-locked', this.mobileOpen());
    });
    destroyRef.onDestroy(() => this.document.body.classList.remove('pf-nav-locked'));

    afterNextRender(() => {
      const view = this.document.defaultView;
      if (!view) {
        this.animated.set(true);
        return;
      }
      // Two frames: the first one paints the initial (possibly collapsed) widths untransitioned.
      let frame = view.requestAnimationFrame(() => {
        frame = view.requestAnimationFrame(() => this.animated.set(true));
      });
      destroyRef.onDestroy(() => view.cancelAnimationFrame(frame));
    });
  }

  protected onMenuLoaded(): void {
    this.menuReady.set(true);
  }

  protected toggleCollapsed(): void {
    this.collapsed.update((collapsed) => !collapsed);
    this.storage.set(StorageKeys.SIDEBAR_COLLAPSED, this.collapsed());
  }

  protected toggleMobile(): void {
    this.mobileOpen.update((open) => !open);
  }

  closeMobile(): void {
    if (this.mobileOpen()) {
      this.mobileOpen.set(false);
    }
  }

  onResize(): void {
    if (this.mobileOpen() && window.innerWidth >= DESKTOP_MIN_WIDTH) {
      this.mobileOpen.set(false);
    }
  }
}
