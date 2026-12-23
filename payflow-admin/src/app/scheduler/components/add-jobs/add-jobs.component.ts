import {
  Component,
  DestroyRef,
  OnInit,
  computed,
  effect,
  inject,
  input,
  model,
  output,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { finalize } from 'rxjs';

import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfCheckboxComponent,
  PfDatePickerComponent,
  PfInputComponent,
  PfModalComponent,
  PfNotificationBannerComponent,
  PfSelectComponent,
  PfTextAreaComponent,
} from '../../../shared/components';
import { SelectOption } from '../../../shared/models';
import { ApiService, ToasterService, UserService } from '../../../shared/services';
import { apiErrorMessage, applyServerIssues, isApiPending, revealErrors } from '../../../shared/utils';
import {
  DEFAULT_CRON_EXPRESSION,
  DEFAULT_INTERVAL_MS,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_TIMEZONE,
  MIN_INTERVAL_MS,
  MIN_TIMEOUT_MS,
  SchedulerHandler,
  SchedulerJobFormValue,
  SchedulerJobRow,
  SchedulerTriggerType,
  TRIGGER_TYPE_OPTIONS,
} from '../../scheduler.models';
import { SchedulerService, buildJobPayload } from '../../scheduler.service';

const DUPLICATE_JOB_STATUS = 409;

/** "Add New Job" / "Edit Job" modal of Configurations > Scheduler. */
@Component({
  selector: 'app-add-jobs',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfCheckboxComponent,
    PfDatePickerComponent,
    PfInputComponent,
    PfModalComponent,
    PfNotificationBannerComponent,
    PfSelectComponent,
    PfTextAreaComponent,
  ],
  templateUrl: './add-jobs.component.html',
  styleUrls: ['./add-jobs.component.scss'],
})
export class AddJobsComponent implements OnInit {
  private readonly service = inject(SchedulerService);
  private readonly userService = inject(UserService);
  private readonly toaster = inject(ToasterService);
  private readonly fb = inject(FormBuilder);
  private readonly destroyRef = inject(DestroyRef);

  readonly open = model<boolean>(false);
  /** The job to edit; `null` adds a new one. */
  readonly editingJob = input<SchedulerJobRow | null>(null);
  readonly saved = output<void>();

  protected readonly isEditMode = computed(() => this.editingJob() !== null);
  protected readonly title = computed(() => (this.isEditMode() ? 'Edit job' : 'Add job'));
  protected readonly submitLabel = computed(() => (this.isEditMode() ? 'Save changes' : 'Add job'));

  protected readonly saving = signal(false);
  protected readonly submitError = signal('');
  protected readonly apiPending = signal(false);
  protected readonly handlersLoading = signal(false);
  protected readonly handlers = signal<SchedulerHandler[]>([]);
  protected readonly handlerOptions = computed<SelectOption[]>(() =>
    this.handlers().map((handler) => ({
      value: handler.id,
      label: handler.name || handler.id,
      description: handler.description ?? undefined,
    })),
  );
  protected readonly merchantOptions = this.userService.merchantOptions;
  protected readonly triggerTypeOptions = TRIGGER_TYPE_OPTIONS;

  protected readonly triggerType = signal<SchedulerTriggerType | null>(null);
  protected readonly handlerId = signal<string | null>(null);
  protected readonly useCustomDateRange = signal(false);
  /** Minimum of the End Date picker (the Start Date). */
  protected readonly minEndDate = signal('');

  protected readonly selectedHandler = computed(
    () => this.handlers().find((handler) => handler.id === this.handlerId()) ?? null,
  );
  protected readonly merchantRequired = computed(() => !!this.selectedHandler()?.requiresMerchant);
  protected readonly showDateRange = computed(
    () => !!this.selectedHandler()?.supportsCustomDateRange,
  );

  protected readonly messages = {
    jobId: { required: 'Job ID is required', minlength: 'Job ID must be at least 3 characters' },
    name: { required: 'Job name is required' },
    triggerType: { required: 'Trigger type is required' },
    handler: { required: 'Handler is required' },
    merchantId: { required: 'Merchant is required for this handler' },
    customStartDate: { required: 'Start date is required' },
    customEndDate: { required: 'End date is required' },
    cronExpression: { required: 'Cron expression is required' },
    timezone: { required: 'Timezone is required' },
    intervalMs: { required: 'Interval is required', min: `Interval must be at least ${MIN_INTERVAL_MS}ms` },
    retries: { required: 'Retries is required', min: 'Retries cannot be negative' },
    timeoutMs: { required: 'Timeout is required', min: `Timeout must be at least ${MIN_TIMEOUT_MS}ms` },
  };

  protected readonly form = this.fb.group({
    jobId: this.fb.nonNullable.control('', [Validators.required, Validators.minLength(3)]),
    name: this.fb.nonNullable.control('', [Validators.required]),
    description: this.fb.nonNullable.control(''),
    triggerType: this.fb.control<SchedulerTriggerType | null>(null, [Validators.required]),
    handler: this.fb.control<string | null>(null, [Validators.required]),
    merchantId: this.fb.control<string | null>(null),
    useCustomDateRange: this.fb.nonNullable.control(false),
    customStartDate: this.fb.nonNullable.control(''),
    customEndDate: this.fb.nonNullable.control(''),
    triggerConfig: this.fb.group({
      cronExpression: this.fb.nonNullable.control(DEFAULT_CRON_EXPRESSION, [Validators.required]),
      timezone: this.fb.nonNullable.control(DEFAULT_TIMEZONE, [Validators.required]),
      intervalMs: this.fb.control<number | null>(DEFAULT_INTERVAL_MS, [
        Validators.required,
        Validators.min(MIN_INTERVAL_MS),
      ]),
    }),
    retries: this.fb.control<number | null>(0, [Validators.required, Validators.min(0)]),
    timeoutMs: this.fb.control<number | null>(DEFAULT_TIMEOUT_MS, [
      Validators.required,
      Validators.min(MIN_TIMEOUT_MS),
    ]),
    isEnabled: this.fb.nonNullable.control(true),
  });

  constructor() {
    const controls = this.form.controls;
    controls.triggerType.valueChanges.pipe(takeUntilDestroyed()).subscribe((type) => {
      this.triggerType.set(type);
      this.applyTriggerType(type, true);
    });
    controls.handler.valueChanges.pipe(takeUntilDestroyed()).subscribe((handler) => {
      this.handlerId.set(handler);
      this.applyHandlerRules();
    });
    controls.useCustomDateRange.valueChanges.pipe(takeUntilDestroyed()).subscribe((use) => {
      this.useCustomDateRange.set(use);
      this.applyDateRangeRules();
    });
    controls.customStartDate.valueChanges.pipe(takeUntilDestroyed()).subscribe((start) => {
      this.minEndDate.set(start);
      const end = controls.customEndDate.value;
      if (start && end && end < start) {
        controls.customEndDate.setValue('');
      }
    });

    // Reset (add) or fill (edit) the form each time the modal opens.
    effect(() => {
      if (!this.open()) {
        return;
      }
      const job = this.editingJob();
      untracked(() => this.prepareForm(job));
    });
  }

  ngOnInit(): void {
    this.loadHandlers();
    if (!this.userService.merchants().length && !this.userService.merchantsLoading()) {
      this.userService.loadMerchants().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        error: () => undefined,
      });
    }
  }

  protected close(): void {
    if (!this.saving()) {
      this.open.set(false);
    }
  }

  protected submit(): void {
    this.submitError.set('');
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    const value: SchedulerJobFormValue = this.form.getRawValue();
    const job = this.editingJob();
    const payload = buildJobPayload(value, this.selectedHandler(), job?.jobId ?? null);
    const request$ = job ? this.service.updateJob(job.jobId, payload) : this.service.createJob(payload);

    this.saving.set(true);
    request$
      .pipe(
        finalize(() => this.saving.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message || (job ? 'Job updated' : 'Job created'));
          this.open.set(false);
          this.saved.emit();
        },
        error: (error: unknown) => {
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          const apiError = ApiService.toApiError(error);
          applyServerIssues(this.form, apiError.issues);
          const fallback = job
            ? 'Failed to update job. Please try again.'
            : 'Failed to create job. Please try again.';
          const message =
            apiError.status === DUPLICATE_JOB_STATUS
              ? apiError.message || 'A job with this Job ID already exists.'
              : apiErrorMessage(apiError, fallback);
          this.submitError.set(message);
          this.toaster.error(message);
        },
      });
  }

  private loadHandlers(): void {
    this.handlersLoading.set(true);
    this.service
      .listHandlers()
      .pipe(
        finalize(() => this.handlersLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (handlers) => {
          this.handlers.set(handlers);
          this.applyHandlerRules();
        },
        error: (error: unknown) => {
          this.handlers.set([]);
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.toaster.error(apiErrorMessage(error, 'Failed to load handlers'));
        },
      });
  }

  private prepareForm(job: SchedulerJobRow | null): void {
    this.submitError.set('');
    const controls = this.form.controls;
    if (!job) {
      this.form.reset(
        {
          jobId: '',
          name: '',
          description: '',
          triggerType: null,
          handler: null,
          merchantId: null,
          useCustomDateRange: false,
          customStartDate: '',
          customEndDate: '',
          triggerConfig: {
            cronExpression: DEFAULT_CRON_EXPRESSION,
            timezone: DEFAULT_TIMEZONE,
            intervalMs: DEFAULT_INTERVAL_MS,
          },
          retries: 0,
          timeoutMs: DEFAULT_TIMEOUT_MS,
          isEnabled: true,
        },
        { emitEvent: false },
      );
      controls.jobId.enable({ emitEvent: false });
    } else {
      const range = job.customDateRange;
      const hasRange = !!(range?.startDate && range?.endDate);
      this.form.reset(
        {
          jobId: job.jobId,
          name: job.name,
          description: job.description ?? '',
          triggerType: job.triggerType,
          handler: job.handler,
          merchantId: job.merchantId || null,
          useCustomDateRange: hasRange,
          customStartDate: hasRange ? (range?.startDate ?? '') : '',
          customEndDate: hasRange ? (range?.endDate ?? '') : '',
          triggerConfig: {
            cronExpression: job.triggerConfig?.cron?.cronExpression ?? DEFAULT_CRON_EXPRESSION,
            timezone: job.triggerConfig?.cron?.timezone ?? DEFAULT_TIMEZONE,
            intervalMs: job.triggerConfig?.interval?.intervalMs ?? DEFAULT_INTERVAL_MS,
          },
          retries: job.retries || 0,
          timeoutMs: job.timeoutMs || DEFAULT_TIMEOUT_MS,
          isEnabled: job.isEnabled,
        },
        { emitEvent: false },
      );
      controls.jobId.disable({ emitEvent: false });
    }
    const value = this.form.getRawValue();
    this.triggerType.set(value.triggerType);
    this.handlerId.set(value.handler);
    this.useCustomDateRange.set(value.useCustomDateRange);
    this.minEndDate.set(value.customStartDate);
    this.applyTriggerType(value.triggerType, false);
    this.applyHandlerRules();
  }

  /** Only the chosen trigger's settings are validated; a new choice starts from the defaults. */
  private applyTriggerType(type: SchedulerTriggerType | null, resetDefaults: boolean): void {
    const config = this.form.controls.triggerConfig.controls;
    const cron = type === 'cron';
    const interval = type === 'interval';
    for (const control of [config.cronExpression, config.timezone]) {
      if (cron) {
        control.enable({ emitEvent: false });
      } else {
        control.disable({ emitEvent: false });
      }
    }
    if (interval) {
      config.intervalMs.enable({ emitEvent: false });
    } else {
      config.intervalMs.disable({ emitEvent: false });
    }
    if (resetDefaults) {
      config.cronExpression.reset(DEFAULT_CRON_EXPRESSION, { emitEvent: false });
      config.timezone.reset(DEFAULT_TIMEZONE, { emitEvent: false });
      config.intervalMs.reset(DEFAULT_INTERVAL_MS, { emitEvent: false });
    }
  }

  /** Merchant is required for merchant handlers; the date range exists only where supported. */
  private applyHandlerRules(): void {
    const merchant = this.form.controls.merchantId;
    merchant.setValidators(this.merchantRequired() ? [Validators.required] : []);
    merchant.updateValueAndValidity({ emitEvent: false });
    // Until the handlers are known, an edited job keeps its date range.
    if (this.handlers().length && !this.showDateRange() && this.form.controls.useCustomDateRange.value) {
      this.form.controls.useCustomDateRange.setValue(false);
    } else {
      this.applyDateRangeRules();
    }
  }

  private applyDateRangeRules(): void {
    const { customStartDate: start, customEndDate: end } = this.form.controls;
    const supported = this.showDateRange() || !this.handlers().length;
    const required = this.useCustomDateRange() && supported;
    for (const control of [start, end]) {
      control.setValidators(required ? [Validators.required] : []);
      if (!required && control.value) {
        control.setValue('', { emitEvent: false });
      }
      control.updateValueAndValidity({ emitEvent: false });
    }
    if (!required) {
      this.minEndDate.set('');
    }
  }
}
