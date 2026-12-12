import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Observable, forkJoin } from 'rxjs';
import { finalize } from 'rxjs/operators';

import { PAGE_PERMISSIONS } from '../app.permissions';
import { GatewayConfigService } from '../gateway-config/gateway-config.service';
import {
  PfBadgeComponent,
  PfButtonComponent,
  PfChipComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfSelectComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
} from '../shared/components';
import {
  ApiResponse,
  DEFAULT_ROUTING_WEIGHTS,
  PageChangeEvent,
  Pagination,
  ROUTING_STRATEGIES,
  RoutingRule,
  RoutingRuleListQuery,
  RoutingRuleScope,
  RoutingStrategy,
  RoutingStrategyInfo,
  SelectOption,
} from '../shared/models';
import { DatePipe } from '../shared/pipes';
import { ApiService, DialogService, ToasterService, UserService } from '../shared/services';
import { RuleFormComponent } from './rule-form/rule-form.component';
import { RoutingRulesService } from './routing-rules.service';

const PAGE_LIMIT = 50;

/**
 * Routing rules, evaluated by priority (lowest first, the first match wins). Merchant users see
 * their own rules and the global ones but change only their own; a platform admin without a
 * selected merchant manages the global rules.
 */
@Component({
  selector: 'app-routing-rules',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    DatePipe,
    RuleFormComponent,
    PfBadgeComponent,
    PfButtonComponent,
    PfChipComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfSelectComponent,
    PfTableCellDirective,
    PfTableComponent,
  ],
  templateUrl: './routing-rules.component.html',
  styleUrls: ['./routing-rules.component.scss'],
})
export class RoutingRulesComponent implements OnInit {
  protected readonly service = inject(RoutingRulesService);
  private readonly gatewayService = inject(GatewayConfigService);
  protected readonly userService = inject(UserService);
  private readonly dialog = inject(DialogService);
  private readonly toaster = inject(ToasterService);
  private readonly router = inject(Router);

  protected readonly canWrite = this.userService.canWritePage(PAGE_PERMISSIONS.routingRules);
  protected readonly isAdmin = this.userService.isAdmin;
  protected readonly allMerchants = this.userService.isAllMerchants;

  protected readonly loading = signal(false);
  protected readonly loadError = signal<string | null>(null);
  protected readonly rules = signal<RoutingRule[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly busyRule = signal<string | null>(null);
  protected readonly query = signal<RoutingRuleListQuery>({
    page: 1,
    limit: PAGE_LIMIT,
    sort: 'priority',
    scope: 'all',
  });

  protected readonly gatewayOptions = signal<SelectOption[]>([]);
  protected readonly strategies = signal<RoutingStrategyInfo[]>(this.service.defaultStrategies());

  protected readonly drawerOpen = signal(false);
  protected readonly editing = signal<RoutingRule | null>(null);
  protected readonly nextPriority = computed(() => {
    const priorities = this.rules()
      .filter((rule) => this.canEdit(rule))
      .map((rule) => rule.priority);
    return Math.min(1000, (priorities.length ? Math.max(...priorities) : 0) + 10);
  });
  protected readonly defaultWeights = DEFAULT_ROUTING_WEIGHTS;

  protected readonly filters = new FormGroup({
    scope: new FormControl<RoutingRuleScope>('all', { nonNullable: true }),
    strategy: new FormControl<RoutingStrategy | null>(null),
    enabled: new FormControl<string | null>(null),
  });
  protected readonly scopeOptions: SelectOption<RoutingRuleScope>[] = [
    { value: 'all', label: 'All rules' },
    { value: 'merchant', label: 'Merchant rules' },
    { value: 'global', label: 'Global rules' },
  ];
  protected readonly strategyOptions = computed<SelectOption<RoutingStrategy>[]>(() =>
    ROUTING_STRATEGIES.map((strategy) => ({
      value: strategy,
      label: this.service.strategyLabel(strategy),
    })),
  );
  protected readonly enabledOptions: SelectOption[] = [
    { value: 'true', label: 'Enabled' },
    { value: 'false', label: 'Disabled' },
  ];

  protected readonly columns: PfTableColumn<RoutingRule>[] = [
    { key: 'priority', label: 'Priority', width: '88px', sortable: true },
    { key: 'name', label: 'Rule', subKey: 'description', sortable: true },
    { key: 'conditions', label: 'When' },
    { key: 'strategy', label: 'Strategy', format: (row) => this.service.strategyLabel(row.strategy) },
    { key: 'gateways', label: 'Gateways', hideOn: 'tablet' },
    { key: 'matchCount', label: 'Matches', align: 'right', hideOn: 'mobile' },
    { key: 'enabled', label: 'Status', type: 'badge', badgeDomain: 'enabled' },
    { key: 'actions', label: '', type: 'action', align: 'right' },
  ];

  protected readonly actions: PfTableAction<RoutingRule>[] = [
    { id: 'edit', label: 'Edit', icon: 'edit', hidden: (row) => !this.canEdit(row) },
    { id: 'view', label: 'View', icon: 'eye', hidden: (row) => this.canEdit(row) },
    {
      id: 'disable',
      label: 'Disable',
      icon: 'pause',
      hidden: (row) => !this.canEdit(row) || !row.enabled,
    },
    {
      id: 'enable',
      label: 'Enable',
      icon: 'play',
      hidden: (row) => !this.canEdit(row) || row.enabled,
    },
    {
      id: 'up',
      label: 'Move up',
      icon: 'arrow-up',
      hidden: (row) => !this.canEdit(row),
      disabled: (row) => this.indexOf(row) <= 0,
    },
    {
      id: 'down',
      label: 'Move down',
      icon: 'arrow-down',
      hidden: (row) => !this.canEdit(row),
      disabled: (row) => this.indexOf(row) >= this.rules().length - 1,
    },
    {
      id: 'delete',
      label: 'Delete',
      icon: 'trash',
      tone: 'warning',
      hidden: (row) => !this.canEdit(row),
    },
  ];

  ngOnInit(): void {
    this.load();
    this.gatewayService.list(true).subscribe({
      next: (gateways) => this.gatewayOptions.set(this.gatewayService.gatewayOptions(gateways)),
      error: () => this.gatewayOptions.set([]),
    });
    this.service.strategies().subscribe((strategies) => this.strategies.set(strategies));
  }

  protected load(): void {
    this.loading.set(true);
    this.loadError.set(null);
    this.service
      .list(this.query())
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (response) => {
          this.rules.set(response.data);
          this.pagination.set(response.pagination ?? null);
        },
        error: (error: unknown) => {
          this.rules.set([]);
          this.loadError.set(ApiService.toApiError(error).message);
        },
      });
  }

  protected apply(): void {
    const { scope, strategy, enabled } = this.filters.getRawValue();
    this.query.update((query) => ({
      ...query,
      page: 1,
      scope,
      strategy: strategy ?? undefined,
      enabled: enabled === null ? undefined : enabled === 'true',
    }));
    this.load();
  }

  protected reset(): void {
    this.filters.reset({ scope: 'all', strategy: null, enabled: null });
    this.apply();
  }

  protected onPage(event: PageChangeEvent): void {
    this.query.update((query) => ({ ...query, ...event }));
    this.load();
  }

  protected onSort(sort: string): void {
    this.query.update((query) => ({ ...query, sort, page: 1 }));
    this.load();
  }

  /** Merchant users may change their own rules only; global rules belong to the platform admin. */
  protected canEdit(rule: RoutingRule): boolean {
    return this.canWrite && (this.isAdmin() || rule.merchantId !== null);
  }

  protected create(): void {
    this.editing.set(null);
    this.drawerOpen.set(true);
  }

  protected open(rule: RoutingRule): void {
    this.editing.set(rule);
    this.drawerOpen.set(true);
  }

  protected openSimulator(): void {
    void this.router.navigate(['/routing-simulator']);
  }

  protected onSaved(): void {
    this.drawerOpen.set(false);
    this.load();
  }

  protected onAction(event: PfTableActionEvent<RoutingRule>): void {
    const rule = event.row;
    switch (event.action) {
      case 'edit':
      case 'view':
        this.open(rule);
        break;
      case 'enable':
      case 'disable':
        void this.setEnabled(rule, event.action === 'enable');
        break;
      case 'up':
        this.move(rule, -1);
        break;
      case 'down':
        this.move(rule, 1);
        break;
      case 'delete':
        void this.delete(rule);
        break;
    }
  }

  protected scopeLabel(rule: RoutingRule): string {
    if (rule.merchantId === null) {
      return 'Global';
    }
    return this.allMerchants() ? rule.merchantId : 'Merchant';
  }

  private indexOf(rule: RoutingRule): number {
    return this.rules().findIndex((item) => item.id === rule.id);
  }

  private async setEnabled(rule: RoutingRule, enabled: boolean): Promise<void> {
    if (!enabled) {
      const confirmed = await this.dialog.confirm({
        title: `Disable "${rule.name}"`,
        message: 'Payments that matched this rule fall through to the next rule or the default strategy.',
        confirmLabel: 'Disable rule',
        tone: 'warning',
      });
      if (!confirmed) {
        return;
      }
    }
    this.runOnRule(rule, this.service.patch(rule.id, { enabled }));
  }

  /**
   * Moves a rule one place up or down: swaps priorities with the neighbour when both can be
   * changed, otherwise places the rule just before / after the neighbour.
   */
  private move(rule: RoutingRule, direction: -1 | 1): void {
    const rules = this.rules();
    const neighbour = rules[this.indexOf(rule) + direction];
    if (!neighbour) {
      return;
    }
    if (this.canEdit(neighbour) && neighbour.priority !== rule.priority) {
      this.runOnRule(
        rule,
        forkJoin([
          this.service.patch(rule.id, { priority: neighbour.priority }),
          this.service.patch(neighbour.id, { priority: rule.priority }),
        ]),
        'Priority changed',
      );
      return;
    }
    const target = Math.min(1000, Math.max(1, neighbour.priority + direction));
    if (target === rule.priority) {
      this.toaster.info(
        direction < 0
          ? 'This rule already has the highest possible priority.'
          : 'This rule already has the lowest possible priority.',
      );
      return;
    }
    this.runOnRule(rule, this.service.patch(rule.id, { priority: target }), 'Priority changed');
  }

  private async delete(rule: RoutingRule): Promise<void> {
    const confirmed = await this.dialog.confirm({
      title: `Delete "${rule.name}"`,
      message: 'The rule is removed for good. Payments it matched use the next rule or the default strategy.',
      confirmLabel: 'Delete rule',
      tone: 'warning',
      icon: 'trash',
    });
    if (!confirmed) {
      return;
    }
    this.runOnRule(rule, this.service.remove(rule.id));
  }

  private runOnRule(
    rule: RoutingRule,
    request: Observable<ApiResponse<unknown> | ApiResponse<unknown>[]>,
    message?: string,
  ): void {
    this.busyRule.set(rule.id);
    request.pipe(finalize(() => this.busyRule.set(null))).subscribe({
      next: (response) => {
        const apiMessage = Array.isArray(response) ? '' : response.message;
        this.toaster.success(message ?? (apiMessage || 'Rule updated'));
        this.load();
      },
    });
  }
}
