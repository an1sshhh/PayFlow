import {
  Component,
  DestroyRef,
  OnInit,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControlStatus, ReactiveFormsModule } from '@angular/forms';
import { Observable, of } from 'rxjs';
import { catchError, finalize, map } from 'rxjs/operators';

import {
  PfButtonComponent,
  PfCardComponent,
  PfFieldGroupComponent,
  PfInputComponent,
  PfModalComponent,
  PfNotificationBannerComponent,
  PfProgressBarComponent,
  PfSpinnerComponent,
  PfSwitchComponent,
} from '../../../../../shared/components';
import {
  Merchant,
  MerchantMonitoringRules,
  MerchantMonitoringRulesData,
  MerchantVelocityLimitsData,
  MonitoringRuleList,
} from '../../../../../shared/models';
import { ApiService, ToasterService } from '../../../../../shared/services';
import { MerchantTabSave } from '../../../../merchant.models';
import { AddRuleComponent } from './add-rule/add-rule.component';
import {
  LimitPairForm,
  METHOD_ROWS,
  PERIOD_ROWS,
  RULE_CARDS,
  RuleCard,
  UsageView,
  VELOCITY_MESSAGES,
  ruleCardOf,
} from './velocity-monitoring.models';
import { VelocityMonitoringService } from './velocity-monitoring.service';
import { ViewRulesComponent } from './view-rules/view-rules.component';

/**
 * VELOCITY & MONITORING tab (staff, Pay-In only): the merchant's monitoring rules (saved from
 * their dialogs as you go) and velocity limits with the current usage per period (saved by the
 * page footer). The API checks both when a payment is created and refuses a payment that breaks
 * one as FAILED, without calling an acquirer.
 */
@Component({
  selector: 'app-velocity-monitoring',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    AddRuleComponent,
    ViewRulesComponent,
    PfButtonComponent,
    PfCardComponent,
    PfFieldGroupComponent,
    PfInputComponent,
    PfModalComponent,
    PfNotificationBannerComponent,
    PfProgressBarComponent,
    PfSpinnerComponent,
    PfSwitchComponent,
  ],
  templateUrl: './velocity-monitoring.component.html',
  styleUrls: ['./velocity-monitoring.component.scss'],
})
export class VelocityMonitoringComponent implements OnInit, MerchantTabSave {
  private readonly service = inject(VelocityMonitoringService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  readonly merchant = input.required<Merchant>();
  readonly readOnly = input<boolean>(false);

  // Copies: a field set to a bare imported constant is not rewritten by the test runner.
  protected readonly ruleCards = [...RULE_CARDS];
  protected readonly periodRows = [...PERIOD_ROWS];
  protected readonly methodRows = [...METHOD_ROWS];
  protected readonly messages = { ...VELOCITY_MESSAGES };

  // ── Monitoring rules ──────────────────────────────────────────────────────
  protected readonly rulesLoading = signal(false);
  protected readonly rulesError = signal<string | null>(null);
  protected readonly rules = signal<MerchantMonitoringRules | null>(null);
  protected readonly counts = computed(() => {
    const rules = this.rules();
    return rules ? this.service.counts(rules) : null;
  });

  // ── Velocity limits ───────────────────────────────────────────────────────
  protected readonly velocityForm = this.service.createVelocityForm();
  protected readonly limitsLoading = signal(false);
  protected readonly limitsError = signal<string | null>(null);
  protected readonly limits = signal<MerchantVelocityLimitsData | null>(null);
  protected readonly saveError = signal('');
  protected readonly usage = computed<UsageView[]>(() => {
    const limits = this.limits();
    return limits ? this.service.usageViews(limits) : [];
  });
  protected readonly currency = computed(() => this.limits()?.velocityLimits.currency ?? '');
  protected readonly currencyNotice = computed(() => {
    const limits = this.limits();
    return limits
      ? this.service.currencyNotice(limits, this.merchant().settings?.defaultCurrency)
      : '';
  });
  private readonly formStatus = signal<FormControlStatus>('VALID');

  /** The footer's Save waits for the limits and a valid form. */
  readonly invalid = computed(() => !this.limits() || this.formStatus() === 'INVALID');

  // ── Rule dialog ───────────────────────────────────────────────────────────
  protected readonly modalOpen = signal(false);
  /** The dialog's add or delete is on its way: the dialog cannot be closed meanwhile. */
  protected readonly modalBusy = signal(false);
  protected readonly modalMode = signal<'add' | 'view'>('add');
  protected readonly modalList = signal<MonitoringRuleList>('whitelistIps');
  protected readonly modalTitle = computed(() => {
    const card = ruleCardOf(this.modalList());
    return this.modalMode() === 'add' ? card.addTitle : card.title;
  });

  constructor() {
    effect(() => {
      const readOnly = this.readOnly();
      untracked(() => {
        if (readOnly) {
          this.velocityForm.disable({ emitEvent: false });
        } else {
          this.velocityForm.enable({ emitEvent: false });
        }
      });
    });
  }

  ngOnInit(): void {
    this.velocityForm.statusChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((status) => this.formStatus.set(status));
    this.loadRules();
    this.loadLimits();
  }

  protected loadRules(): void {
    this.rulesLoading.set(true);
    this.rulesError.set(null);
    this.service
      .loadRules(this.merchant().id)
      .pipe(
        finalize(() => this.rulesLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (data) => this.rules.set(data.monitoringRules),
        error: (error: unknown) =>
          this.rulesError.set(ApiService.toApiError(error).message || 'Failed to load the rules.'),
      });
  }

  protected loadLimits(): void {
    this.limitsLoading.set(true);
    this.limitsError.set(null);
    this.service
      .loadLimits(this.merchant().id)
      .pipe(
        finalize(() => this.limitsLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (data) => this.applyLimits(data),
        error: (error: unknown) =>
          this.limitsError.set(
            ApiService.toApiError(error).message || 'Failed to load the limits.',
          ),
      });
  }

  /** Saves the velocity limits (the whole object); the rules save from their dialogs. */
  save(): Observable<Merchant | null> {
    if (this.readOnly() || !this.limits()) {
      return of(null);
    }
    this.saveError.set('');
    if (this.velocityForm.invalid) {
      this.velocityForm.markAllAsTouched();
      this.saveError.set(VELOCITY_MESSAGES.fixBeforeSave);
      return of(null);
    }
    const body = this.service.buildVelocityBody(this.velocityForm);
    return this.service.saveLimits(this.merchant().id, body).pipe(
      map((data) => {
        this.applyLimits(data);
        this.toaster.success(VELOCITY_MESSAGES.limitsSaved);
        return null;
      }),
      catchError((error: unknown) => {
        this.saveError.set(
          this.service.velocityErrorMessage(this.velocityForm, ApiService.toApiError(error)),
        );
        return of(null);
      }),
    );
  }

  protected pairProblem(pair: LimitPairForm): string {
    return this.service.pairProblem(pair);
  }

  protected periodPair(key: (typeof PERIOD_ROWS)[number]['key']): LimitPairForm {
    return this.velocityForm.controls.velocityLimits.controls.periods.controls[key];
  }

  protected methodPair(key: (typeof METHOD_ROWS)[number]['key']): LimitPairForm {
    return this.velocityForm.controls.velocityLimits.controls.perTransaction.controls[key];
  }

  protected openRule(card: RuleCard, mode: 'add' | 'view'): void {
    this.modalList.set(card.list);
    this.modalMode.set(mode);
    this.modalBusy.set(false);
    this.modalOpen.set(true);
  }

  /** A dialog saved the rules: the tab shows the saved object. */
  protected onRulesSaved(data: MerchantMonitoringRulesData, close: boolean): void {
    this.rules.set(data.monitoringRules);
    if (close) {
      this.modalBusy.set(false);
      this.modalOpen.set(false);
    }
  }

  private applyLimits(data: MerchantVelocityLimitsData): void {
    this.limits.set(data);
    this.service.fillVelocityForm(this.velocityForm, data);
    if (this.readOnly()) {
      this.velocityForm.disable({ emitEvent: false });
    }
    this.formStatus.set(this.velocityForm.status);
  }
}
