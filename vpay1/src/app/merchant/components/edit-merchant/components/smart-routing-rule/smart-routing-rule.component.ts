import {
  Component,
  DestroyRef,
  OnInit,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { finalize } from 'rxjs/operators';

import {
  PfBadgeComponent,
  PfButtonComponent,
  PfCardComponent,
  PfModalComponent,
  PfNotificationBannerComponent,
  PfSearchBarComponent,
  PfSelectComponent,
  PfSelectValue,
  PfSwitchComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
} from '../../../../../shared/components';
import {
  Merchant,
  MerchantAcquirer,
  MerchantRoutingSettings,
  RoutingRule,
  SelectOption,
} from '../../../../../shared/models';
import { DialogService, ToasterService } from '../../../../../shared/services';
import { MerchantService } from '../../../../merchant.service';
import { EditSmartRoutingRuleComponent } from './components/edit-smart-routing-rule/edit-smart-routing-rule.component';

/**
 * SMART ROUTING RULE tab: the merchant's routing rules (the rule engine) and the default priority
 * used when no rule matches. Routing is manual: the order is the matching rule's acquirer, then the
 * merchant's acquirer priority (edited on the ACQUIRERS tab).
 */
@Component({
  selector: 'app-smart-routing-rule',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    EditSmartRoutingRuleComponent,
    PfBadgeComponent,
    PfButtonComponent,
    PfCardComponent,
    PfModalComponent,
    PfNotificationBannerComponent,
    PfSearchBarComponent,
    PfSelectComponent,
    PfSwitchComponent,
    PfTableCellDirective,
    PfTableComponent,
  ],
  templateUrl: './smart-routing-rule.component.html',
  styleUrls: ['./smart-routing-rule.component.scss'],
})
export class SmartRoutingRuleComponent implements OnInit {
  private readonly service = inject(MerchantService);
  private readonly dialog = inject(DialogService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);
  private rulesRequest: Subscription | null = null;
  private priorityRequest: Subscription | null = null;

  readonly merchant = input.required<Merchant>();
  readonly readOnly = input<boolean>(false);
  /** The merchant with refreshed settings after the fallback changed. */
  readonly changed = output<Merchant>();

  // ── Routing Rules List ────────────────────────────────────────────────────
  protected readonly rules = signal<RoutingRule[]>([]);
  protected readonly rulesLoading = signal(false);
  protected readonly rulesError = signal(false);
  protected readonly search = signal('');
  protected readonly visibleRules = computed(() => {
    const text = this.search().trim().toLowerCase();
    return text
      ? this.rules().filter((rule) => rule.name.toLowerCase().includes(text))
      : this.rules();
  });
  protected readonly columns: PfTableColumn<RoutingRule>[] = [
    { key: 'name', label: 'Rule name' },
    { key: 'priority', label: 'Priority', type: 'number' },
    {
      key: 'forcedGateways',
      label: 'Acquirer',
      format: (rule) => this.service.targetGatewayOf(rule) ?? 'Any',
      hideOn: 'mobile',
    },
    { key: 'createdAt', label: 'Created on', type: 'date', dateFormat: 'date', hideOn: 'tablet' },
    { key: 'enabled', label: 'Status' },
    { key: 'actions', label: '', type: 'action', align: 'right' },
  ];
  protected readonly actions = computed<PfTableAction<RoutingRule>[]>(() =>
    this.readOnly()
      ? [{ id: 'view', label: 'View', icon: 'eye' }]
      : [
          { id: 'edit', label: 'Edit', icon: 'edit' },
          { id: 'delete', label: 'Delete', icon: 'trash', tone: 'warning' },
        ],
  );

  protected readonly ruleOpen = signal(false);
  /** The rule editor's save is on its way: the dialog cannot be closed meanwhile. */
  protected readonly ruleBusy = signal(false);
  protected readonly editingRuleId = signal<string | null>(null);
  protected readonly ruleTitle = computed(() => {
    if (!this.editingRuleId()) {
      return 'New routing rule';
    }
    return this.readOnly() ? 'View routing rule' : 'Edit routing rule';
  });

  // ── Default priority (no rule matched) ────────────────────────────────────
  protected readonly priorityOrder = signal<MerchantAcquirer[]>([]);
  protected readonly priorityLoading = signal(false);
  protected readonly priorityError = signal(false);
  // Fixed priority width: with no rows the table falls back to auto widths and the headers drift.
  protected readonly priorityColumns: PfTableColumn<MerchantAcquirer>[] = [
    { key: 'priority', label: 'Priority', type: 'number', width: '96px' },
    { key: 'title', label: 'Acquirer', subKey: 'gatewayName' },
  ];
  protected readonly routingBusy = signal(false);
  protected readonly fallbackControl = new FormControl(true, { nonNullable: true });
  protected readonly attemptsControl = new FormControl<number>(3, { nonNullable: true });
  protected readonly attemptOptions: SelectOption<number>[] = [
    { value: 1, label: '1 attempt' },
    { value: 2, label: '2 attempts' },
    { value: 3, label: '3 attempts' },
  ];

  constructor() {
    effect(() => {
      const routing = this.merchant().settings?.routing;
      const readOnly = this.readOnly();
      untracked(() => this.resetRouting(routing, readOnly));
    });
  }

  ngOnInit(): void {
    this.loadRules();
    this.loadPriority();
  }

  protected loadRules(): void {
    // A reload (Retry, or after a save or delete) replaces a list request still on its way.
    this.rulesRequest?.unsubscribe();
    this.rulesLoading.set(true);
    this.rulesError.set(false);
    this.rulesRequest = this.service
      .listRules(this.merchant().id)
      .pipe(
        finalize(() => this.rulesLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (rules) => this.rules.set(rules),
        error: () => {
          this.rules.set([]);
          this.rulesError.set(true);
        },
      });
  }

  protected loadPriority(): void {
    this.priorityRequest?.unsubscribe();
    this.priorityLoading.set(true);
    this.priorityError.set(false);
    this.priorityRequest = this.service
      .acquirers(this.merchant().id)
      .pipe(
        finalize(() => this.priorityLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (data) => this.priorityOrder.set(this.service.defaultPriorityOrder(data)),
        error: () => {
          this.priorityOrder.set([]);
          this.priorityError.set(true);
        },
      });
  }

  protected addRule(): void {
    this.editingRuleId.set(null);
    this.ruleBusy.set(false);
    this.ruleOpen.set(true);
  }

  protected onAction(event: PfTableActionEvent<RoutingRule>): void {
    if (event.action === 'delete') {
      void this.deleteRule(event.row);
      return;
    }
    this.editingRuleId.set(event.row.id);
    this.ruleBusy.set(false);
    this.ruleOpen.set(true);
  }

  protected onRuleSaved(): void {
    this.ruleBusy.set(false);
    this.ruleOpen.set(false);
    this.loadRules();
  }

  protected onFallback(enabled: boolean): void {
    this.saveRouting({ fallbackEnabled: enabled });
  }

  protected onAttempts(attempts: PfSelectValue): void {
    if (typeof attempts === 'number') {
      this.saveRouting({ maxAttempts: attempts });
    }
  }

  private saveRouting(routing: Partial<MerchantRoutingSettings>): void {
    const merchant = this.merchant();
    this.routingBusy.set(true);
    this.service
      .updateSettings(merchant.id, { routing })
      .pipe(finalize(() => this.routingBusy.set(false)))
      .subscribe({
        next: (settings) => {
          this.toaster.success('Fallback settings updated successfully.');
          this.changed.emit({ ...merchant, settings });
        },
        error: () => {
          this.toaster.error('Failed to update the fallback settings. Please try again.');
          this.resetRouting(merchant.settings?.routing, this.readOnly());
        },
      });
  }

  private async deleteRule(rule: RoutingRule): Promise<void> {
    const confirmed = await this.dialog.confirm({
      title: 'Delete rule',
      message: `Are you sure you want to delete the rule "${rule.name}"? This action cannot be undone.`,
      confirmLabel: 'Delete',
      cancelLabel: 'Cancel',
      tone: 'warning',
    });
    if (!confirmed) {
      return;
    }
    this.service.deleteRule(this.merchant().id, rule.id).subscribe({
      next: () => {
        this.toaster.success('Rule deleted successfully.');
        this.loadRules();
      },
      error: () => this.toaster.error('Failed to delete rule.'),
    });
  }

  private resetRouting(routing: MerchantRoutingSettings | undefined, readOnly: boolean): void {
    this.fallbackControl.setValue(routing?.fallbackEnabled ?? true, { emitEvent: false });
    this.attemptsControl.setValue(routing?.maxAttempts ?? 3, { emitEvent: false });
    const controls = [this.fallbackControl, this.attemptsControl];
    for (const control of controls) {
      if (readOnly) {
        control.disable({ emitEvent: false });
      } else {
        control.enable({ emitEvent: false });
      }
    }
  }
}
