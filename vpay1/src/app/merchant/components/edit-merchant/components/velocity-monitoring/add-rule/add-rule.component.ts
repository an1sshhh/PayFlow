import { Component, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { outputFromObservable, toObservable } from '@angular/core/rxjs-interop';
import { ReactiveFormsModule } from '@angular/forms';
import { finalize } from 'rxjs/operators';

import {
  PfButtonComponent,
  PfInputComponent,
  PfMultiSelectComponent,
  PfMultiSelectValue,
  PfSwitchComponent,
  PfValidationMessageComponent,
} from '../../../../../../shared/components';
import {
  CURRENCY_OPTIONS,
  MerchantMonitoringRules,
  MerchantMonitoringRulesData,
  MonitoringRuleList,
  SelectOption,
} from '../../../../../../shared/models';
import { ApiService, ToasterService } from '../../../../../../shared/services';
import { RuleForm, RuleRow, VELOCITY_MESSAGES, ruleCardOf } from '../velocity-monitoring.models';
import { VelocityMonitoringService } from '../velocity-monitoring.service';

/**
 * Adds one monitoring rule entry (several currencies at once), or edits the entry `edit` points
 * at. The whole rule object is read again, changed and saved (`PUT .../monitoring-rules`).
 */
@Component({
  selector: 'app-add-rule',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfInputComponent,
    PfMultiSelectComponent,
    PfSwitchComponent,
    PfValidationMessageComponent,
  ],
  templateUrl: './add-rule.component.html',
  styleUrls: ['./add-rule.component.scss'],
})
export class AddRuleComponent implements OnInit {
  private readonly service = inject(VelocityMonitoringService);
  private readonly toaster = inject(ToasterService);

  readonly merchantId = input.required<string>();
  readonly list = input.required<MonitoringRuleList>();
  /** The rules as the tab shows them. */
  readonly rules = input.required<MerchantMonitoringRules>();
  readonly edit = input<RuleRow | null>(null);

  readonly saved = output<MerchantMonitoringRulesData>();
  readonly cancelled = output<void>();

  protected readonly card = computed(() => ruleCardOf(this.list()));
  protected readonly isEdit = computed(() => this.edit() !== null);
  /** Currencies not allowed yet. */
  protected readonly currencyOptions = computed<SelectOption<PfMultiSelectValue>[]>(() =>
    CURRENCY_OPTIONS.filter((option) => !this.rules().allowedCurrencies.includes(option.value)),
  );

  protected form!: RuleForm;
  protected readonly saving = signal(false);
  /** True while a save is on its way; the host passes it to pf-modal [busy] so the dialog stays open. */
  readonly busy = outputFromObservable(toObservable(this.saving));
  protected readonly error = signal('');

  ngOnInit(): void {
    this.form = this.service.createRuleForm(this.list(), this.rules(), this.edit());
  }

  protected rangeProblem(): string {
    return this.service.rangeProblem(this.form);
  }

  protected save(): void {
    if (this.saving()) {
      return;
    }
    this.error.set('');
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.error.set(VELOCITY_MESSAGES.fixBeforeSave);
      return;
    }
    const list = this.list();
    const edit = this.edit();
    const original = this.rules();
    let written: number[] = [];
    this.saving.set(true);
    this.service
      .updateRules(
        this.merchantId(),
        (rules) => this.service.applyRule(rules, list, this.form, edit, original),
        (indexes) => (written = indexes),
      )
      .pipe(finalize(() => this.saving.set(false)))
      .subscribe({
        next: (data) => {
          this.toaster.success(VELOCITY_MESSAGES.rulesSaved);
          this.saved.emit(data);
        },
        error: (error: unknown) => {
          const issues = this.service.ruleIssues(ApiService.toApiError(error), list, written);
          const banner = this.service.applyRuleIssues(this.form, issues);
          this.error.set(banner || VELOCITY_MESSAGES.checkFields);
        },
      });
  }
}
