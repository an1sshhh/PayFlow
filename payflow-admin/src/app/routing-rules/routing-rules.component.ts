import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Observable, Subscription, forkJoin } from 'rxjs';
import { finalize } from 'rxjs/operators';

import { MENU_PERMISSIONS } from '../app.permissions';
import {
  PfBadgeComponent,
  PfButtonComponent,
  PfChipComponent,
  PfIconComponent,
  PfModalComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfSearchBarComponent,
  PfSelectComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
} from '../shared/components';
import {
  ApiResponse,
  PageChangeEvent,
  RoutingRule,
  RoutingRuleScope,
  SelectOption,
} from '../shared/models';
import {
  ApiService,
  DialogService,
  SimpleAccessService,
  ToasterService,
  UserService,
} from '../shared/services';
import { EditRoutingRuleComponent } from './components/edit-routing-rule/edit-routing-rule.component';
import {
  RULES_PAGE_SIZE,
  RULE_SCOPE_OPTIONS,
  RULE_STATUS_OPTIONS,
  RoutingRuleFilters,
  RoutingRulesService,
  RuleStatus,
} from './routing-rules.service';
import { paginateRows } from '../shared/utils';

/**
 * Routing Rules: global rules and, for a selected merchant, its own rules, evaluated by
 * priority (lowest first; the first match wins). Routing is manual: a rule forces, prefers or
 * blocks acquirers; when no rule matches, the merchant's acquirer priority decides the order. The reference panel's "Routing Rules List"
 * card and its add / edit modal, on a page of its own because PayFlow also has global rules.
 */
@Component({
  selector: 'app-routing-rules',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    EditRoutingRuleComponent,
    PfBadgeComponent,
    PfButtonComponent,
    PfChipComponent,
    PfIconComponent,
    PfModalComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfSearchBarComponent,
    PfSelectComponent,
    PfTableCellDirective,
    PfTableComponent,
  ],
  templateUrl: './routing-rules.component.html',
  styleUrls: ['./routing-rules.component.scss'],
})
export class RoutingRulesComponent implements OnInit {
  protected readonly service = inject(RoutingRulesService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly userService = inject(UserService);
  private readonly dialog = inject(DialogService);
  private readonly toaster = inject(ToasterService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly canWrite = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.routingRules, 'Edit'),
  );
  protected readonly allMerchants = this.userService.isAllMerchants;

  protected readonly loading = signal(false);
  protected readonly loadError = signal<string | null>(null);
  protected readonly rules = signal<RoutingRule[]>([]);
  protected readonly busyRule = signal<string | null>(null);
  /** The list request in flight; a newer load (filter change, refresh) cancels it. */
  private listRequest: Subscription | null = null;

  protected readonly gatewayOptions = signal<SelectOption[]>([]);

  // ── Filters ─────────────────────────────────────────────────────────────
  protected readonly scopeOptions = RULE_SCOPE_OPTIONS;
  protected readonly statusOptions: SelectOption<RuleStatus>[] = RULE_STATUS_OPTIONS;
  protected readonly filters = new FormGroup({
    scope: new FormControl<RoutingRuleScope>('all', { nonNullable: true }),
    status: new FormControl<RuleStatus | null>(null),
  });
  protected readonly search = new FormControl('', { nonNullable: true });
  private readonly searchTerm = signal('');
  private readonly page = signal(1);

  private readonly searched = computed(() =>
    this.service.searchRules(this.rules(), this.searchTerm()),
  );
  private readonly pageData = computed(() =>
    paginateRows(this.searched(), this.page(), RULES_PAGE_SIZE),
  );
  protected readonly visibleRules = computed(() => this.pageData().rows);
  protected readonly pagination = computed(() =>
    !this.loading() && this.searched().length > 0 ? this.pageData().pagination : null,
  );

  protected readonly columns: PfTableColumn<RoutingRule>[] = [
    { key: 'priority', label: 'Priority', width: '80px' },
    { key: 'name', label: 'Rule name' },
    { key: 'conditions', label: 'When' },
    { key: 'gateways', label: 'Acquirers' },
    { key: 'merchantId', label: 'Scope', hideOn: 'mobile' },
    { key: 'createdAt', label: 'Created on', type: 'date', dateFormat: 'date', hideOn: 'tablet' },
    { key: 'enabled', label: 'Status' },
    { key: 'actions', label: '', type: 'action', align: 'right' },
  ];

  protected readonly actions = computed<PfTableAction<RoutingRule>[]>(() => {
    const write = this.canWrite();
    return [
      write
        ? { id: 'edit', label: 'Edit', icon: 'edit' }
        : { id: 'view', label: 'View', icon: 'eye' },
      { id: 'disable', label: 'Disable', icon: 'pause', hidden: (row) => !write || !row.enabled },
      { id: 'enable', label: 'Enable', icon: 'play', hidden: (row) => !write || row.enabled },
      {
        id: 'up',
        label: 'Move up',
        icon: 'arrow-up',
        hidden: () => !write,
        disabled: (row) => this.scopeIndexOf(row) <= 0,
      },
      {
        id: 'down',
        label: 'Move down',
        icon: 'arrow-down',
        hidden: () => !write,
        disabled: (row) => this.scopeIndexOf(row) >= this.sameScope(row).length - 1,
      },
      { id: 'delete', label: 'Delete', icon: 'trash', tone: 'warning', hidden: () => !write },
    ];
  });

  // ── Modal ───────────────────────────────────────────────────────────────
  protected readonly modalOpen = signal(false);
  protected readonly modalBusy = signal(false);
  protected readonly editing = signal<RoutingRule | null>(null);
  protected readonly modalTitle = computed(() => {
    if (!this.editing()) {
      return 'Add routing rule';
    }
    return this.canWrite() ? 'Edit routing rule' : 'View routing rule';
  });
  /** Scope a new rule gets: the merchant chosen in the top bar, or global. */
  protected readonly newRuleMerchantId = computed(() =>
    this.userService.isAllMerchants() ? null : this.userService.activeMerchantId(),
  );
  protected readonly nextPriority = computed(() => {
    const scope = this.newRuleMerchantId();
    const priorities = this.rules()
      .filter((rule) => rule.merchantId === scope)
      .map((rule) => rule.priority);
    return Math.min(1000, (priorities.length ? Math.max(...priorities) : 0) + 10);
  });

  constructor() {
    this.filters.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.page.set(1);
      this.load();
    });
    this.search.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((term) => {
      this.searchTerm.set(term);
      this.page.set(1);
    });
    this.destroyRef.onDestroy(() => this.listRequest?.unsubscribe());
  }

  ngOnInit(): void {
    this.load();
    this.service
      .acquirerOptions()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((options) => this.gatewayOptions.set(options));
  }

  protected load(): void {
    const { scope, status } = this.filters.getRawValue();
    const filters: RoutingRuleFilters = { scope, status };
    this.listRequest?.unsubscribe();
    this.loading.set(true);
    this.loadError.set(null);
    this.listRequest = this.service
      .listAll(filters)
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (rules) => this.rules.set(rules),
        error: (error: unknown) => {
          this.rules.set([]);
          this.loadError.set(ApiService.toApiError(error).message);
        },
      });
  }

  protected resetFilters(): void {
    this.search.setValue('', { emitEvent: true });
    this.filters.reset({ scope: 'all', status: null });
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
  }

  protected addRule(): void {
    this.editing.set(null);
    this.modalOpen.set(true);
  }

  protected openRule(rule: RoutingRule): void {
    this.editing.set(rule);
    this.modalOpen.set(true);
  }

  protected openSimulator(): void {
    void this.router.navigate(['/routing-simulator']);
  }

  protected closeModal(): void {
    this.modalOpen.set(false);
    this.editing.set(null);
  }

  protected onSaved(): void {
    this.closeModal();
    this.load();
  }

  protected onAction(event: PfTableActionEvent<RoutingRule>): void {
    const rule = event.row;
    switch (event.action) {
      case 'edit':
      case 'view':
        this.openRule(rule);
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
    const merchant = this.userService.merchants().find((item) => item.id === rule.merchantId);
    return merchant?.name ?? 'Merchant';
  }

  /**
   * Rules in the same scope as `rule` (global, or the same merchant), in list (priority) order.
   * Move up / down only reorders within one scope: swapping with a rule of another scope would
   * silently change that rule's priority.
   */
  private sameScope(rule: RoutingRule): RoutingRule[] {
    return this.rules().filter((item) => item.merchantId === rule.merchantId);
  }

  private scopeIndexOf(rule: RoutingRule): number {
    return this.sameScope(rule).findIndex((item) => item.id === rule.id);
  }

  private async setEnabled(rule: RoutingRule, enabled: boolean): Promise<void> {
    if (!enabled) {
      const confirmed = await this.dialog.confirm({
        title: 'Disable rule',
        message: `Disable the rule "${rule.name}"? Payments it matched fall through to the next rule or the merchant's acquirer priority.`,
        confirmLabel: 'Disable',
        tone: 'warning',
      });
      if (!confirmed) {
        return;
      }
    }
    this.runOnRule(rule, this.service.patch(rule.id, { enabled }), 'Rule saved.');
  }

  /**
   * Moves a rule one place up or down within its scope: swaps priorities with the neighbour of
   * the same scope when they differ, otherwise places the rule just before / after it.
   */
  private move(rule: RoutingRule, direction: -1 | 1): void {
    const neighbour = this.sameScope(rule)[this.scopeIndexOf(rule) + direction];
    if (!neighbour) {
      return;
    }
    if (neighbour.priority !== rule.priority) {
      this.runOnRule(
        rule,
        forkJoin([
          this.service.patch(rule.id, { priority: neighbour.priority }),
          this.service.patch(neighbour.id, { priority: rule.priority }),
        ]),
        'Priority updated.',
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
    this.runOnRule(rule, this.service.patch(rule.id, { priority: target }), 'Priority updated.');
  }

  private async delete(rule: RoutingRule): Promise<void> {
    const confirmed = await this.dialog.confirm({
      title: 'Delete rule',
      message: `Are you sure you want to delete the rule "${rule.name}"? This action cannot be undone.`,
      confirmLabel: 'Delete',
      tone: 'warning',
      icon: 'trash',
    });
    if (!confirmed) {
      return;
    }
    this.busyRule.set(rule.id);
    this.service
      .remove(rule.id)
      .pipe(finalize(() => this.busyRule.set(null)))
      .subscribe({
        next: () => {
          this.toaster.success('Rule deleted.');
          this.load();
        },
        error: (error: unknown) => {
          this.toaster.error(ApiService.toApiError(error).message || 'Failed to delete rule.');
        },
      });
  }

  private runOnRule(
    rule: RoutingRule,
    request: Observable<ApiResponse<RoutingRule> | ApiResponse<RoutingRule>[]>,
    message: string,
  ): void {
    this.busyRule.set(rule.id);
    request.pipe(finalize(() => this.busyRule.set(null))).subscribe({
      next: () => {
        this.toaster.success(message);
        this.load();
      },
      error: () => this.load(),
    });
  }
}
