import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { Subscription, finalize } from 'rxjs';

import {
  PfButtonComponent,
  PfChipComponent,
  PfDatePickerComponent,
  PfInputComponent,
  PfMultiSelectComponent,
  PfMultiSelectValue,
  PfPageHeaderComponent,
  PfSelectComponent,
  PfTableColumn,
  PfTableComponent,
  PfTableExpandDirective,
} from '../shared/components';
import { GatewayOption, PageChangeEvent, Pagination, Refund, SelectOption } from '../shared/models';
import { DatePipe } from '../shared/pipes';
import { ToasterService, UserService } from '../shared/services';
import {
  DATE_PRESETS,
  DatePresetKey,
  humanize,
  istTodayValue,
  presetRangeValues,
} from '../shared/utils';
import { actorTypeLabel } from '../transactions/transactions.service';
import {
  REFUNDS_PAGE_SIZE,
  REFUNDS_SORT,
  REFUND_STATUS_OPTIONS,
  RefundFilters,
  RefundPaging,
  RefundsService,
} from './refunds.service';

/**
 * Payments > Refunds: refunds issued against transactions. Filters apply on 'Search' only
 * (Today on entry); a row links to the transaction view.
 */
@Component({
  selector: 'app-refunds',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    DatePipe,
    PfButtonComponent,
    PfChipComponent,
    PfDatePickerComponent,
    PfInputComponent,
    PfMultiSelectComponent,
    PfPageHeaderComponent,
    PfSelectComponent,
    PfTableComponent,
    PfTableExpandDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './refunds.component.html',
  styleUrls: ['./refunds.component.scss'],
})
export class RefundsComponent implements OnInit {
  private readonly service = inject(RefundsService);
  private readonly route = inject(ActivatedRoute);
  private readonly fb = inject(FormBuilder);
  private readonly toaster = inject(ToasterService);
  private readonly userService = inject(UserService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly presets = DATE_PRESETS;
  protected readonly statusOptions = REFUND_STATUS_OPTIONS;
  protected readonly maxDate = signal(istTodayValue());

  protected readonly loading = signal(false);
  protected readonly rows = signal<Refund[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly paging = signal<RefundPaging>({
    page: 1,
    limit: REFUNDS_PAGE_SIZE,
    sort: REFUNDS_SORT,
  });
  protected readonly gateways = signal<GatewayOption[]>([]);
  protected readonly preset = signal<DatePresetKey>('today');
  /** Filters as of the last Search / Reset. */
  private readonly applied = signal<RefundFilters>(this.service.todayFilters());
  private request: Subscription | null = null;
  private patching = false;

  protected readonly gatewayOptions = computed<SelectOption[]>(() =>
    this.gateways().map((gateway) => ({ value: gateway.code, label: gateway.name })),
  );

  protected readonly columns = computed<PfTableColumn<Refund>[]>(() => {
    const gateways = this.gateways();
    const columns: PfTableColumn<Refund>[] = [
      { key: 'id', label: 'Refund ID', type: 'code', copyable: true },
      {
        key: 'paymentId',
        label: 'Transaction ID',
        type: 'code',
        copyable: true,
        link: (row) => ['/transactions', 'pageview', row.paymentId],
      },
      { key: 'amount', label: 'Amount', type: 'money', align: 'right' },
      { key: 'status', label: 'Status', type: 'badge', badgeDomain: 'refund' },
      { key: 'createdAt', label: 'Created', type: 'date' },
      {
        key: 'gatewayCode',
        label: 'Acquirer',
        format: (row) => this.service.acquirerName(row.gatewayCode, gateways),
        hideOn: 'mobile',
      },
    ];
    if (this.userService.isStaff()) {
      columns.push({
        key: 'merchantId',
        label: 'Merchant',
        format: (row) => this.merchantName(row.merchantId),
        hideOn: 'tablet',
      });
    }
    // The reason (free text) is shown in the expanded row: as a column it pushed the table past
    // 1440px wide and clipped the last column.
    return columns;
  });

  protected readonly filters = this.fb.nonNullable.group({
    from: [''],
    to: [''],
    status: this.fb.nonNullable.control<PfMultiSelectValue[]>([]),
    gatewayCode: this.fb.control<string | null>(null),
    paymentId: [''],
  });

  constructor() {
    for (const control of [this.filters.controls.from, this.filters.controls.to]) {
      control.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
        if (!this.patching) {
          this.preset.set('custom');
        }
      });
    }
    this.destroyRef.onDestroy(() => this.request?.unsubscribe());
  }

  ngOnInit(): void {
    this.writeFilters(this.service.fromParams(this.route.snapshot.queryParamMap));
    this.commit();
    this.load();
    this.service
      .gateways()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((gateways) => this.gateways.set(gateways));
  }

  /** Preset chips only fill From / To; 'Search' runs the search. */
  protected setPreset(key: DatePresetKey): void {
    this.preset.set(key);
    if (key !== 'custom') {
      this.patching = true;
      this.filters.patchValue(presetRangeValues(key));
      this.patching = false;
    }
  }

  protected onSearch(): void {
    const problem = this.service.validate(this.current());
    if (problem) {
      this.toaster.error(problem);
      return;
    }
    this.commit();
    this.paging.update((paging) => ({ ...paging, page: 1 }));
    this.load();
  }

  protected onReset(): void {
    this.writeFilters(this.service.todayFilters());
    this.commit();
    this.paging.update((paging) => ({ ...paging, page: 1 }));
    this.load();
  }

  /** Enter inside a filter field never runs a search; only the Search button does. */
  protected blockEnter(event: Event): void {
    const target = event.target as HTMLElement | null;
    if (target?.tagName === 'INPUT') {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  protected onPage(event: PageChangeEvent): void {
    this.paging.update((paging) => ({ ...paging, page: event.page, limit: event.limit }));
    this.load();
  }

  protected failureLabel(code: string): string {
    return humanize(code);
  }

  /** 'api_key' -> 'API key' (same wording as the transaction audit trail). */
  protected actorLabel(type: string): string {
    return actorTypeLabel(type);
  }

  private load(): void {
    this.request?.unsubscribe();
    this.loading.set(true);
    this.request = this.service
      .list(this.service.buildQuery(this.applied(), this.paging()))
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (response) => {
          const rows = response.data ?? [];
          if (rows.length === 0 && this.paging().page > 1) {
            this.paging.update((paging) => ({ ...paging, page: 1 }));
            this.load();
            return;
          }
          this.rows.set(rows);
          this.pagination.set(response.pagination ?? null);
        },
        error: () => {
          this.rows.set([]);
          this.pagination.set(null);
        },
      });
  }

  private current(): RefundFilters {
    const raw = this.filters.getRawValue();
    return {
      preset: this.preset(),
      from: raw.from,
      to: raw.to,
      status: raw.status.map(String),
      gatewayCode: raw.gatewayCode || null,
      paymentId: raw.paymentId.trim(),
    };
  }

  private commit(): void {
    this.applied.set(this.current());
  }

  private writeFilters(filters: RefundFilters): void {
    this.patching = true;
    this.preset.set(filters.preset);
    this.filters.setValue({
      from: filters.from,
      to: filters.to,
      status: filters.status,
      gatewayCode: filters.gatewayCode,
      paymentId: filters.paymentId,
    });
    this.patching = false;
    this.maxDate.set(istTodayValue());
  }

  private merchantName(merchantId: string): string {
    return (
      this.userService.merchants().find((merchant) => merchant.id === merchantId)?.name ??
      merchantId
    );
  }
}
