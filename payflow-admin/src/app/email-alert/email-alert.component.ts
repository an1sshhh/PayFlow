import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  FormArray,
  FormControl,
  FormGroup,
  NonNullableFormBuilder,
  ReactiveFormsModule,
  Validators,
} from '@angular/forms';
import { Observable, Subscription, finalize } from 'rxjs';

import { MENU_PERMISSIONS } from '../app.permissions';
import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfChipComponent,
  PfEmptyStateComponent,
  PfInputComponent,
  PfListItem,
  PfListViewComponent,
  PfModalComponent,
  PfMultiSelectComponent,
  PfPageHeaderComponent,
  PfSearchBarComponent,
  PfSelectComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableColumn,
  PfTableComponent,
} from '../shared/components';
import { PageChangeEvent, SelectOption } from '../shared/models';
import { DialogService, SimpleAccessService, ToasterService } from '../shared/services';
import { amountValidator, apiErrorMessage, isApiPending, paginateRows, revealErrors } from '../shared/utils';
import {
  ACTIVE_OPTIONS,
  EMAIL_ALERT_PAGE_SIZE,
  EMAIL_ALERT_SEARCH_DEBOUNCE_MS,
  EmailAlertFormValue,
  EmailAlertRow,
  EmailAlertRuleCondition,
  EmailAlertRuleField,
  EmailAlertRuleFormValue,
  EmailAlertRuleOperator,
  RULE_CONDITION_OPTIONS,
  RULE_FIELD_OPTIONS,
  RULE_OPERATOR_OPTIONS,
  TIME_PATTERN,
} from './email-alert.models';
import { EmailAlertService } from './email-alert.service';

type RuleGroup = FormGroup<{
  field: FormControl<EmailAlertRuleField | null>;
  operator: FormControl<EmailAlertRuleOperator | null>;
  value: FormControl<string>;
  startTime: FormControl<string>;
  endTime: FormControl<string>;
}>;

/**
 * Configurations > Email Alert Configuration: who is emailed about which merchants'
 * transactions, for which transaction statuses, and under which amount / time rules.
 */
@Component({
  selector: 'app-email-alert',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfChipComponent,
    PfEmptyStateComponent,
    PfInputComponent,
    PfListViewComponent,
    PfModalComponent,
    PfMultiSelectComponent,
    PfPageHeaderComponent,
    PfSearchBarComponent,
    PfSelectComponent,
    PfTableComponent,
  ],
  templateUrl: './email-alert.component.html',
  styleUrls: ['./email-alert.component.scss'],
})
export class EmailAlertComponent implements OnInit {
  private readonly service = inject(EmailAlertService);
  private readonly toaster = inject(ToasterService);
  private readonly dialog = inject(DialogService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly fb = inject(NonNullableFormBuilder);

  protected readonly canEdit = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.emailAlert, 'Edit'),
  );

  protected readonly searchDebounceMs = EMAIL_ALERT_SEARCH_DEBOUNCE_MS;
  protected readonly activeOptions = ACTIVE_OPTIONS;
  protected readonly ruleFieldOptions = RULE_FIELD_OPTIONS;
  protected readonly ruleConditionOptions = RULE_CONDITION_OPTIONS;

  protected readonly apiPending = signal(false);
  protected readonly loading = signal(false);
  /** Every configuration of the current filter (the table pages through it in memory). */
  protected readonly rows = signal<EmailAlertRow[]>([]);
  protected readonly page = signal(1);
  protected readonly limit = signal(EMAIL_ALERT_PAGE_SIZE);
  protected readonly searchMid = signal('');
  protected readonly searchEmail = signal('');
  /** A MID or email search is applied (picks the empty-table copy). */
  protected readonly hasSearch = computed(() => !!this.searchMid().trim() || !!this.searchEmail().trim());

  protected readonly pageData = computed(() => paginateRows(this.rows(), this.page(), this.limit()));
  protected readonly pagination = computed(() =>
    this.rows().length > 0 ? this.pageData().pagination : null,
  );

  // Pickers
  protected readonly merchantOptions = signal<SelectOption[]>([]);
  protected readonly statusOptions = signal<SelectOption[]>([]);
  protected readonly optionsLoading = signal(false);

  // Add / Edit modal
  protected readonly formOpen = signal(false);
  protected readonly modalMode = signal<'add' | 'edit'>('add');
  protected readonly editRowId = signal<string | null>(null);
  protected readonly saving = signal(false);
  protected readonly emails = signal<string[]>([]);
  protected readonly emailError = signal('');
  protected readonly formTitle = computed(() =>
    this.modalMode() === 'add' ? 'Add email alert' : 'Edit email alert',
  );

  protected readonly form = this.fb.group({
    emailInput: this.fb.control(''),
    merchants: this.fb.control<string[]>([], Validators.required),
    statuses: this.fb.control<string[]>([]),
    isActive: this.fb.control(true),
    ruleCondition: this.fb.control<EmailAlertRuleCondition>('AND'),
    rules: this.fb.array<RuleGroup>([]),
  });

  protected readonly errorMessages = {
    merchants: { required: 'Please select at least one merchant' },
    time: { pattern: 'Use 24-hour HH:MM', required: 'Time is required' },
    amount: { required: 'Amount is required' },
  };

  // View modal
  protected readonly viewOpen = signal(false);
  protected readonly viewItems = signal<PfListItem[]>([]);

  protected readonly columns: PfTableColumn<EmailAlertRow>[] = [
    { key: 'emailsText', label: 'Emails' },
    { key: 'merchantIdsText', label: 'MID', mono: true, hideOn: 'mobile' },
    { key: 'merchantNamesText', label: 'Merchant names', hideOn: 'tablet' },
    { key: 'statusesText', label: 'Transaction status', hideOn: 'tablet' },
    {
      key: 'activeStatus',
      label: 'Status',
      type: 'badge',
      badgeMapping: { ACTIVE: 'success', INACTIVE: 'neutral' },
    },
    { key: 'createdAt', label: 'Created', type: 'date', hideOn: 'mobile' },
    { key: 'actions', label: '', type: 'action', align: 'right' },
  ];

  protected readonly actions = computed<PfTableAction<EmailAlertRow>[]>(() => {
    const view: PfTableAction<EmailAlertRow> = { id: 'view', label: 'View', icon: 'eye' };
    if (!this.canEdit()) {
      return [view];
    }
    return [
      { id: 'update', label: 'Update', icon: 'edit' },
      { id: 'delete', label: 'Delete', icon: 'trash', tone: 'warning' },
      view,
    ];
  });

  private listSubscription: Subscription | null = null;

  protected get ruleRows(): FormArray<RuleGroup> {
    return this.form.controls.rules;
  }

  ngOnInit(): void {
    this.loadOptions();
    this.loadAll();
    this.form.controls.emailInput.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((value) => this.onEmailTyped(value));
  }

  // ── List and filters ────────────────────────────────────────────────────

  protected reload(): void {
    this.applyFilter();
  }

  protected onSearchMid(term: string): void {
    this.searchMid.set(term);
    this.page.set(1);
    this.applyFilter();
  }

  protected onSearchEmail(term: string): void {
    this.searchEmail.set(term);
    this.page.set(1);
    this.applyFilter();
  }

  protected resetFilters(): void {
    this.searchMid.set('');
    this.searchEmail.set('');
    this.page.set(1);
    this.loadAll();
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
  }

  protected onAction(event: PfTableActionEvent<EmailAlertRow>): void {
    switch (event.action) {
      case 'update':
        this.openEdit(event.row);
        break;
      case 'delete':
        void this.confirmDelete(event.row);
        break;
      case 'view':
        this.openView(event.row);
        break;
    }
  }

  // ── Add / Edit ──────────────────────────────────────────────────────────

  protected openAdd(): void {
    this.modalMode.set('add');
    this.editRowId.set(null);
    this.resetForm();
    this.formOpen.set(true);
  }

  protected openEdit(row: EmailAlertRow): void {
    this.modalMode.set('edit');
    this.editRowId.set(row.id);
    this.resetForm();
    this.emails.set([...row.emails]);
    this.form.patchValue({
      merchants: [...row.merchantIds],
      statuses: [...row.statuses],
      isActive: row.isActive,
      ruleCondition: row.ruleCondition,
    });
    for (const rule of this.service.ruleFormValues(row.rules)) {
      this.ruleRows.push(this.createRuleGroup(rule));
    }
    this.formOpen.set(true);
  }

  protected onFormClosed(): void {
    this.editRowId.set(null);
    this.resetForm();
  }

  /** Enter or blur in the email box: every complete address becomes a chip. */
  protected commitEmailInput(): void {
    const text = this.form.controls.emailInput.value;
    if (!text.trim()) {
      this.emailError.set('');
      return;
    }
    const { added, invalid } = this.service.parseEmails(text, this.emails());
    if (added.length) {
      this.emails.update((list) => [...list, ...added]);
    }
    this.form.controls.emailInput.setValue(invalid.join(', '), { emitEvent: false });
    this.emailError.set(invalid.length ? 'Enter a valid email address' : '');
  }

  protected removeEmail(email: string): void {
    this.emails.update((list) => list.filter((item) => item !== email));
  }

  protected addRule(): void {
    this.ruleRows.push(this.createRuleGroup());
  }

  protected deleteRule(index: number): void {
    this.ruleRows.removeAt(index);
  }

  protected operatorOptions(group: RuleGroup): SelectOption<EmailAlertRuleOperator>[] {
    const field = group.controls.field.value;
    return field ? RULE_OPERATOR_OPTIONS[field] : [];
  }

  protected isBetween(group: RuleGroup): boolean {
    return group.controls.field.value === 'time' && group.controls.operator.value === 'between';
  }

  protected save(): void {
    if (this.saving()) {
      return;
    }
    this.commitEmailInput();
    if (this.emails().length === 0) {
      this.emailError.set('Please add at least one email address');
      this.toaster.warning('Please add at least one email address');
      revealErrors(this.form);
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      if (this.form.controls.merchants.invalid) {
        this.toaster.warning('Please select at least one merchant');
      }
      return;
    }

    const raw = this.form.getRawValue();
    const value: EmailAlertFormValue = {
      merchants: raw.merchants,
      statuses: raw.statuses,
      isActive: raw.isActive,
      ruleCondition: raw.ruleCondition,
      rules: raw.rules,
    };
    const payload = this.service.buildPayload(this.emails(), value);
    const id = this.editRowId();
    const request = id ? this.service.update(id, payload) : this.service.create(payload);
    const fallback = id ? 'Configuration updated successfully' : 'Configuration added successfully';

    this.saving.set(true);
    this.run(request, () => this.saving.set(false)).subscribe({
      next: (response) => {
        this.toaster.success(response.message || fallback);
        this.formOpen.set(false);
        this.applyFilter();
      },
      error: (error: unknown) =>
        this.onError(error, id ? 'Error updating configuration' : 'Error adding configuration'),
    });
  }

  // ── View ────────────────────────────────────────────────────────────────

  private openView(row: EmailAlertRow): void {
    this.viewItems.set([
      { label: 'Emails', value: row.emailsText, fullWidth: true },
      { label: 'MID', value: row.merchantIdsText, type: 'code' },
      { label: 'Merchant names', value: row.merchantNamesText },
      { label: 'Transaction status', value: row.statusesText, fullWidth: true },
      { label: 'Alert rules', value: this.service.describeRules(row.rules), fullWidth: true },
      { label: 'Rule condition', value: row.ruleCondition },
      { label: 'Status', value: row.isActive ? 'Active' : 'Inactive' },
      { label: 'Created', value: row.createdAt, type: 'date' },
      { label: 'Updated', value: row.updatedAt, type: 'date' },
    ]);
    this.viewOpen.set(true);
  }

  // ── Delete ──────────────────────────────────────────────────────────────

  private async confirmDelete(row: EmailAlertRow): Promise<void> {
    const confirmed = await this.dialog.confirm({
      title: 'Delete configuration',
      message: 'Are you sure you want to delete this configuration?',
      confirmLabel: 'Delete',
      tone: 'warning',
    });
    if (!confirmed) {
      return;
    }
    this.loading.set(true);
    this.run(this.service.remove(row.id), () => this.loading.set(false)).subscribe({
      next: (response) => {
        this.toaster.success(response.message || 'Configuration deleted successfully');
        this.applyFilter();
      },
      error: (error: unknown) => this.onError(error, 'Error deleting configuration'),
    });
  }

  // ── Internals ───────────────────────────────────────────────────────────

  private loadOptions(): void {
    this.optionsLoading.set(true);
    let pending = 2;
    const done = () => {
      pending -= 1;
      if (pending === 0) {
        this.optionsLoading.set(false);
      }
    };
    this.service
      .merchantOptions()
      .pipe(finalize(done), takeUntilDestroyed(this.destroyRef))
      .subscribe((options) => this.merchantOptions.set(options));
    this.service
      .statusOptions()
      .pipe(finalize(done), takeUntilDestroyed(this.destroyRef))
      .subscribe((options) => this.statusOptions.set(options));
  }

  /** The search boxes decide the source: the full list, or the filter endpoint. */
  private applyFilter(): void {
    const filter = this.service.buildFilter(this.searchMid(), this.searchEmail());
    if (!filter) {
      this.loadAll();
      return;
    }
    this.fetch(this.service.filter(filter));
  }

  private loadAll(): void {
    this.fetch(this.service.list());
  }

  private fetch(source: Observable<EmailAlertRow[]>): void {
    this.listSubscription?.unsubscribe();
    this.loading.set(true);
    this.listSubscription = source
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (rows) => {
          this.apiPending.set(false);
          this.rows.set(rows);
        },
        error: (error: unknown) => {
          this.rows.set([]);
          this.onError(error, 'Error fetching configurations');
        },
      });
  }

  private run<T>(request: Observable<T>, onDone: () => void): Observable<T> {
    return request.pipe(finalize(onDone), takeUntilDestroyed(this.destroyRef));
  }

  private onError(error: unknown, fallback: string): void {
    if (isApiPending(error)) {
      this.apiPending.set(true);
      return;
    }
    this.toaster.error(apiErrorMessage(error, fallback));
  }

  /**
   * Typing (or pasting) a comma or semicolon turns the addresses before it into chips. When one
   * of them is not a valid address the text stays in the box with a message.
   */
  private onEmailTyped(value: string): void {
    const lastSeparator = Math.max(value.lastIndexOf(','), value.lastIndexOf(';'));
    if (lastSeparator < 0) {
      if (this.emailError() && !value.trim()) {
        this.emailError.set('');
      }
      return;
    }
    const { added, invalid } = this.service.parseEmails(
      value.slice(0, lastSeparator),
      this.emails(),
    );
    if (invalid.length) {
      this.emailError.set('Enter a valid email address');
      return;
    }
    if (added.length) {
      this.emails.update((list) => [...list, ...added]);
    }
    this.form.controls.emailInput.setValue(value.slice(lastSeparator + 1).trimStart(), {
      emitEvent: false,
    });
    this.emailError.set('');
  }

  private resetForm(): void {
    this.ruleRows.clear();
    this.form.reset({
      emailInput: '',
      merchants: [],
      statuses: [],
      isActive: true,
      ruleCondition: 'AND',
    });
    this.emails.set([]);
    this.emailError.set('');
  }

  private createRuleGroup(value?: EmailAlertRuleFormValue): RuleGroup {
    const group: RuleGroup = this.fb.group({
      field: this.fb.control<EmailAlertRuleField | null>(value?.field ?? null, Validators.required),
      operator: this.fb.control<EmailAlertRuleOperator | null>(
        value?.operator ?? null,
        Validators.required,
      ),
      value: this.fb.control(value?.value ?? ''),
      startTime: this.fb.control(value?.startTime ?? ''),
      endTime: this.fb.control(value?.endTime ?? ''),
    });
    this.applyRuleValidators(group);

    // A new field clears the operator and the values (the operators differ per field).
    group.controls.field.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      group.patchValue(
        { operator: null, value: '', startTime: '', endTime: '' },
        { emitEvent: false },
      );
      this.applyRuleValidators(group);
    });
    group.controls.operator.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.applyRuleValidators(group));
    return group;
  }

  /** Amount rules need an amount; time rules a time, or a start and end time for `between`. */
  private applyRuleValidators(group: RuleGroup): void {
    const { value, startTime, endTime } = group.controls;
    const field = group.controls.field.value;
    const between = this.isBetween(group);
    const timeValidators = [Validators.required, Validators.pattern(TIME_PATTERN)];

    value.setValidators(
      field === 'amount'
        ? [Validators.required, amountValidator]
        : field === 'time' && !between
          ? timeValidators
          : null,
    );
    startTime.setValidators(between ? timeValidators : null);
    endTime.setValidators(between ? timeValidators : null);
    for (const control of [value, startTime, endTime]) {
      control.updateValueAndValidity({ emitEvent: false });
    }
  }
}
