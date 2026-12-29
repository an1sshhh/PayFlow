import { Component, OnInit, ChangeDetectionStrategy, inject } from '@angular/core';
import { ActivatedRouteSnapshot, NavigationEnd, Router, RouterOutlet } from '@angular/router';
import { filter } from 'rxjs/operators';
import { PerformanceOptimizationService } from './shared/services/performance-optimization.service';
import { IdleTimeoutService } from './shared/services/idle-timeout.service';
import { ActivityLogService } from './shared/services/activity-log.service';
import { ActivityContextService } from './shared/services/activity-context.service';
import { ThemeService } from './ui/theme/theme.service';
import { environment } from '../environments/environment';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet],
  templateUrl: './app.component.html',
  styleUrl: './app.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AppComponent implements OnInit {
  title = 'PayFlow';
  /** Started here so that every page follows the device and other tabs. */
  protected readonly theme = inject(ThemeService);

  private readonly performanceService = inject(PerformanceOptimizationService);
  private readonly activityLog = inject(ActivityLogService);
  private readonly activityContext = inject(ActivityContextService);

  ngOnInit(): void {
    // Set dynamic favicon
    this.setDynamicFavicon();

    // Initialize performance optimizations
    this.performanceService.optimizeComponent();
    this.performanceService.trackWebVitals();

    // Check on initial load
    this.checkAuthGuardAndStartIdle();

    // Check on navigation changes
    this.router.events.pipe(
      filter((event: any) => event instanceof NavigationEnd)
    ).subscribe(() => {
      this.checkAuthGuardAndStartIdle();
      this.logCurrentPageView();
    });

  }

  /**
   * Track the current protected page for audit attribution. Uses each route's
   * data.permission {parentLabel, childLabel} as the friendly label, falling
   * back to a humanized URL segment for utility pages without permission
   * metadata. Only runs for guarded (authenticated) routes.
   *
   * NOTE: Page-view ("View") audit logging is DISABLED — we only remember the
   * page label so mutating requests can be attributed to it via the
   * x-activity-page header. To re-enable per-page View logging, restore the
   * this.activityLog.logPageView(...) call below.
   */
  private logCurrentPageView(): void {
    const root = this.router.routerState.snapshot.root;
    if (!this.checkForAuthGuard(root)) {
      return;
    }

    let node: ActivatedRouteSnapshot | null = root;
    let permission: { parentLabel?: string; childLabel?: string } | null = null;
    while (node) {
      const perm = node.data?.['permission'];
      if (perm) {
        permission = perm;
      }
      node = node.firstChild;
    }

    const url = this.router.url.split('?')[0];
    const parentLabel = permission?.parentLabel ?? '';
    const childLabel = permission?.childLabel ?? this.humanizeUrl(url);
    // Remember which page we're on so mutating requests can be attributed to it
    // (see ActivityContextService + AuthInterceptor's x-activity-page header).
    this.activityContext.setPageLabel(childLabel || parentLabel);
    // Page-view logging disabled — do NOT emit a View beacon.
    // this.activityLog.logPageView(parentLabel, childLabel, url);
  }

  /**
   * Derive a readable page label from a URL that carries no permission metadata
   * (detail/utility pages). Skips id-like segments (Mongo ObjectId, numeric,
   * UUID) and generic action words so e.g. `/transactions/pageview/<id>` becomes
   * "Transactions" instead of the raw id.
   */
  private humanizeUrl(url: string): string {
    const GENERIC = new Set(['pageview', 'view', 'detail', 'details', 'edit', 'new', 'create', 'add']);
    const isId = (s: string) =>
      /^[0-9a-fA-F]{24}$/.test(s) ||                                             // Mongo ObjectId
      /^\d+$/.test(s) ||                                                          // numeric id
      /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/i.test(s); // UUID

    const segments = url.split('/').filter(Boolean).filter((s) => !isId(s));
    // Prefer the deepest segment that isn't a generic action word.
    let label = segments[segments.length - 1] ?? '';
    for (let i = segments.length - 1; i >= 0; i--) {
      if (!GENERIC.has(segments[i].toLowerCase())) {
        label = segments[i];
        break;
      }
    }
    return (label || 'Dashboard')
      .replace(/[-_]+/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());
  }

  private checkAuthGuardAndStartIdle(): void {
    const currentSnapshot = this.router.routerState.snapshot.root;
    const hasAuthGuard = this.checkForAuthGuard(currentSnapshot);
    if (hasAuthGuard) {
      this.idleService.startWatching();
    } else {
      this.idleService.stopWatching();
    }
  }

  private setDynamicFavicon(): void {
    const link = document.querySelector("link[rel*='icon']") as HTMLLinkElement;
    if (link) {
      const uploaded = new Image();
      uploaded.onload = () => { link.type = ''; link.href = uploaded.src; };
      uploaded.src = `${environment.apiUrl}/base/site/image/fevicon.png`;
    }
  }

  private checkForAuthGuard(snapshot: ActivatedRouteSnapshot): boolean {
    if (snapshot.routeConfig?.canActivate?.length) {
      return true;
    }

    for (const child of snapshot.children) {
      if (this.checkForAuthGuard(child)) {
        return true;
      }
    }

    return false;
  }

  constructor(private readonly idleService: IdleTimeoutService, private readonly router: Router) {}
}
