import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  inject,
  input,
  signal,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { Subscription, finalize, timer } from 'rxjs';

import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfCheckboxComponent,
  PfDatePickerComponent,
  PfSelectComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableColumn,
  PfTableComponent,
} from '../../../shared/components';
import { PageChangeEvent, Pagination, SelectOption } from '../../../shared/models/common.model';
import { ToasterService } from '../../../shared/services';
import {
  apiErrorMessage,
  isApiPending,
  istTodayValue,
  validateDateRange,
} from '../../../shared/utils';
import {
  ReconUpload,
  ReconUploadFilters,
  ReconUploadPrefill,
  ReconUploadTarget,
} from '../../reconciliation.models';
import {
  RECON_PAGE_SIZE,
  RECON_REFRESH_MS,
  ReconciliationService,
} from '../../reconciliation.service';
import { ReconciliationUploadComponent } from '../reconciliation-upload/reconciliation-upload.component';

/**
 * 'Uploaded files' tab of Payments > Reconcillation: CSV files reconciled against a merchant or
 * an acquirer (reference 'Upload File'), refreshed every 30 s. No PayFlow API yet.
 */
@Component({
  selector: 'app-reconciliation-uploads',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfCheckboxComponent,
    PfDatePickerComponent,
    PfSelectComponent,
    PfTableComponent,
    ReconciliationUploadComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './reconciliation-uploads.component.html',
  styleUrls: ['./reconciliation-uploads.component.scss'],
})
export class ReconciliationUploadsComponent implements OnInit {
  protected readonly service = inject(ReconciliationService);
  private readonly toaster = inject(ToasterService);
  private readonly fb = inject(FormBuilder);
  private readonly destroyRef = inject(DestroyRef);

  readonly merchants = input<SelectOption[]>([]);
  readonly acquirers = input<SelectOption[]>([]);
  readonly canEdit = input<boolean>(false);

  protected readonly today = istTodayValue();
  /** Read by the page header's refresh button while this tab is shown. */
  readonly loading = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly rows = signal<ReconUpload[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly uploadOpen = signal(false);
  protected readonly prefill = signal<ReconUploadPrefill | null>(null);
  private readonly page = signal(1);
  private readonly limit = signal(RECON_PAGE_SIZE);
  private readonly applied = signal<ReconUploadFilters>({
    from: '',
    to: '',
    target: null,
    targetId: null,
  });

  protected readonly filters = this.fb.nonNullable.group({
    from: [''],
    to: [''],
    byMerchant: [false],
    byAcquirer: [false],
    merchantId: this.fb.control<string | number | boolean | null>(null),
    gatewayCode: this.fb.control<string | number | boolean | null>(null),
  });
  protected readonly byMerchant = toSignal(this.filters.controls.byMerchant.valueChanges, {
    initialValue: false,
  });
  protected readonly byAcquirer = toSignal(this.filters.controls.byAcquirer.valueChanges, {
    initialValue: false,
  });

  protected readonly columns: PfTableColumn<ReconUpload>[] = [
    { key: 'createdAt', label: 'Recon date', type: 'date' },
    {
      key: 'target',
      label: 'Recon type',
      format: (row) => this.service.uploadTargetLabel(row.target),
      hideOn: 'tablet',
    },
    { key: 'name', label: 'Merchant/acquirer' },
    { key: 'fromDate', label: 'Start date', type: 'date', dateFormat: 'date', hideOn: 'mobile' },
    { key: 'toDate', label: 'End date', type: 'date', dateFormat: 'date', hideOn: 'mobile' },
    { key: 'status', label: 'Status', type: 'badge' },
  ];
  protected readonly actions: PfTableAction<ReconUpload>[] = [
    { id: 'edit', label: 'Edit', icon: 'edit', hidden: () => !this.canEdit() },
  ];

  private request: Subscription | null = null;
  private refresh: Subscription | null = null;

  ngOnInit(): void {
    this.filters.controls.byMerchant.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((checked) => {
        if (checked) {
          this.filters.controls.byAcquirer.setValue(false);
        } else {
          this.filters.controls.merchantId.setValue(null);
        }
      });
    this.filters.controls.byAcquirer.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((checked) => {
        if (checked) {
          this.filters.controls.byMerchant.setValue(false);
        } else {
          this.filters.controls.gatewayCode.setValue(null);
        }
      });
    this.destroyRef.onDestroy(() => {
      this.request?.unsubscribe();
      this.refresh?.unsubscribe();
    });
    this.load();
  }

  protected search(): void {
    const raw = this.filters.getRawValue();
    if ((raw.from || raw.to) && validateDateRange(raw.from, raw.to)) {
      this.toaster.warning(validateDateRange(raw.from, raw.to) ?? '');
      return;
    }
    const target: ReconUploadTarget | null = raw.byMerchant
      ? 'MERCHANT'
      : raw.byAcquirer
        ? 'ACQUIRER'
        : null;
    const id = target === 'MERCHANT' ? raw.merchantId : raw.gatewayCode;
    this.applied.set({
      from: raw.from,
      to: raw.to,
      target,
      targetId: typeof id === 'string' && id ? id : null,
    });
    this.page.set(1);
    this.load();
  }

  /** Back to the state the tab opened with: no dates, merchant or acquirer. */
  protected reset(): void {
    this.filters.reset({
      from: '',
      to: '',
      byMerchant: false,
      byAcquirer: false,
      merchantId: null,
      gatewayCode: null,
    });
    this.search();
  }

  /** The page header's refresh button on this tab. */
  reload(): void {
    this.load();
  }

  /** Opens the upload dialog (also the page header's 'Upload file' action). */
  openUpload(prefill: ReconUploadPrefill | null = null): void {
    this.prefill.set(prefill);
    this.uploadOpen.set(true);
  }

  protected onAction(event: PfTableActionEvent<ReconUpload>): void {
    if (event.action === 'edit') {
      const row = event.row;
      this.openUpload({
        from: (row.fromDate ?? '').slice(0, 10),
        to: (row.toDate ?? '').slice(0, 10),
        target: row.target,
        targetId: row.targetId || null,
      });
    }
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
    this.load();
  }

  protected load(silent = false): void {
    this.request?.unsubscribe();
    this.refresh?.unsubscribe();
    if (!silent) {
      this.loading.set(true);
    }
    this.request = this.service
      .listUploads(this.service.uploadListRequest(this.applied(), this.page(), this.limit()))
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (response) => {
          this.apiPending.set(false);
          this.rows.set(response.data);
          this.pagination.set(response.pagination ?? null);
          this.scheduleRefresh();
        },
        error: (error: unknown) => {
          if (isApiPending(error)) {
            // Nothing to refresh until the API serves the list.
            this.apiPending.set(true);
            this.rows.set([]);
            return;
          }
          if (!silent) {
            this.rows.set([]);
            this.toaster.error(apiErrorMessage(error));
          }
          this.scheduleRefresh();
        },
      });
  }

  private scheduleRefresh(): void {
    this.refresh?.unsubscribe();
    this.refresh = timer(RECON_REFRESH_MS)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.load(true));
  }
}
