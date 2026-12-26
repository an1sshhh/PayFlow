import { Component, OnInit, ChangeDetectionStrategy, inject } from '@angular/core';
import { ActivatedRoute, ActivatedRouteSnapshot, NavigationEnd, Router, RouterOutlet } from '@angular/router';
import { FormBuilder, FormsModule, FormArray, FormGroup, Validators } from '@angular/forms';
import { filter } from 'rxjs/operators';
import { VmsRuleTableColumn } from './shared/components/forms-components/vms-rule-table/vms-rule-table.component';
import { VmsSelectOption } from './shared/components/forms-components/vms-select/vms-select.component';
import { PerformanceOptimizationService } from './shared/services/performance-optimization.service';
import { IdleTimeoutService } from './shared/services/idle-timeout.service';
import { ActivityLogService } from './shared/services/activity-log.service';
import { ActivityContextService } from './shared/services/activity-context.service';
import { environment } from '../environments/environment';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, FormsModule],
  templateUrl: './app.component.html',
  styleUrl: './app.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AppComponent implements OnInit {
  title = 'VMS Admin Panel';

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

  countryOptions = [
    { id: 'IN', itemName: '+91', image: 'https://vsccpanelapi.clubclass.io/uploads/images/countries/IN.jpg', priority: true },
    { id: 'US', itemName: '+1', image: 'https://vsccpanelapi.clubclass.io/uploads/images/countries/IN.jpg' },
    { id: 'UK', itemName: '+1234', image: 'https://vsccpanelapi.clubclass.io/uploads/images/countries/IN.jpg' },
    { id: 'CA', itemName: '+124', image: 'https://vsccpanelapi.clubclass.io/uploads/images/countries/IN.jpg' },
    { id: 'AU', itemName: '+44', image: 'https://vsccpanelapi.clubclass.io/uploads/images/countries/IN.jpg', priority: true },
  ];

  columns: VmsRuleTableColumn[] = [
    { key: 'category1', label: 'Category 1', type: 'select', selectType: 'single', width: '30%' },
    { key: 'category2', label: 'Category 2', type: 'select', selectType: 'multi', width: '30%' },
    { key: 'daily', label: 'Daily', type: 'input' },
    { key: 'weekly', label: 'Weekly', type: 'input' },
    { key: 'monthly', label: 'Monthly', type: 'input' }
  ];

  dropdownOptions: Record<string, VmsSelectOption[]> = {
    category1: [
      { id: 'airports', itemName: 'Airports' },
      { id: 'business', itemName: 'Business Services' },
      { id: 'eating', itemName: 'Eating Places' }
    ],
    category2: [
      { id: 'sample1', itemName: 'Sample 1' },
      { id: 'sample2', itemName: 'Sample 2' },
      { id: 'sample3', itemName: 'Sample 3' }
    ]
  };

  selectType: Record<string, 'single' | 'multi'> = {
    category1: 'single',
    category2: 'multi'
  };

  rulesFormArray: FormArray;

  constructor(private readonly fb: FormBuilder, private readonly idleService: IdleTimeoutService, private readonly router: Router, private readonly route: ActivatedRoute) {
    this.rulesFormArray = this.fb.array([
      this.createRuleGroup(),
      this.createRuleGroup()
    ]);
  }

  createRuleGroup(): FormGroup {
    return this.fb.group({
      category1: ['', Validators.required],
      category2: [[], Validators.required],
      daily: ['', Validators.required],
      weekly: ['', Validators.required],
      monthly: ['', Validators.required]
    });
  }

  getFilteredOptions(rowIndex: number, columnKey: string): VmsSelectOption[] {
    // Get all selected pairs except current row
    const selectedPairs = this.rulesFormArray.controls
      .filter((_, i) => i !== rowIndex)
      .map(group => ({
        category1: group.get('category1')?.value,
        category2: group.get('category2')?.value
      }));

    if (columnKey === 'category1') {
      const currentCategory2 = this.rulesFormArray.at(rowIndex).get('category2')?.value;
      return this.dropdownOptions['category1'].filter(opt => {
        // For multi-select, check if any selected category2 in current row forms a pair
        if (Array.isArray(currentCategory2)) {
          return !selectedPairs.some(pair => pair.category1 === opt.id && Array.isArray(pair.category2) && pair.category2.some((cat2: string) => currentCategory2.includes(cat2)));
        }
        return !selectedPairs.some(pair => pair.category1 === opt.id && pair.category2 === currentCategory2);
      });
    }
    if (columnKey === 'category2') {
      const currentCategory1 = this.rulesFormArray.at(rowIndex).get('category1')?.value;
      return this.dropdownOptions['category2'].filter(opt => {
        // For multi-select, check if any selected category2 in other rows forms a pair
        return !selectedPairs.some(pair => pair.category1 === currentCategory1 && (Array.isArray(pair.category2) ? pair.category2.includes(opt.id) : pair.category2 === opt.id));
      });
    }
    return this.dropdownOptions[columnKey] || [];
  }

  onDropdownChange(event: { rowIndex: number, columnKey: string, value: unknown }) {
    // Handle dropdown value change if needed
  }

  addRule() {
    this.rulesFormArray.push(this.createRuleGroup());
  }

  removeRule(index: number) {
    this.rulesFormArray.removeAt(index);
  }

  markAllAsTouchedAndSave() {
    this.rulesFormArray.controls.forEach(group => {
      (group as FormGroup).markAllAsTouched();
    });

  }

  private getCurrentRoute(route: ActivatedRoute): ActivatedRoute {
    while (route.firstChild) {
      route = route.firstChild;
    }
    return route;
  }
}
