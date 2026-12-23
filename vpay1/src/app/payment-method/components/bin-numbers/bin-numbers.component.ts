import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Subscription, of } from 'rxjs';
import { catchError, finalize } from 'rxjs/operators';

import { MENU_PERMISSIONS } from '../../../app.permissions';
import {
  PfButtonComponent,
  PfModalComponent,
  PfNotificationBannerComponent,
  PfSearchBarComponent,
  PfSelectComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableColumn,
  PfTableComponent,
} from '../../../shared/components';
import {
  BinRange,
  PageChangeEvent,
  Pagination,
  PaymentMethodOption,
  SelectOption,
} from '../../../shared/models';
import { DialogService, SimpleAccessService, ToasterService } from '../../../shared/services';
import { ApiError } from '../../../shared/services/api.service';
import { apiErrorMessage } from '../../../shared/utils';
import { PaymentMethodConfigService } from '../../payment-method-config.service';
import { BinRow, BinUploadIssue, EditEntity, EntityConfig } from '../../payment-method.models';
import {
  BIN_COLUMNS,
  BIN_UPLOAD_ISSUES_SHOWN,
  DEFAULT_BIN_SORT,
  METHOD_PAGE_SIZE,
  PaymentMethodService,
  statusFilterOptions,
} from '../../payment-method.service';
import { CommonEditComponent } from '../common-edit/common-edit.component';

const ISSUE_COLUMNS: PfTableColumn<BinUploadIssue>[] = [
  { key: 'where', label: 'Row', width: '90px' },
  { key: 'column', label: 'Column', mono: true, width: '110px' },
  { key: 'message', label: 'Problem' },
];

/**
 * Bin Numbers Mapping tab: BIN ranges (country, BIN from / to, bank code, card type, status) with
 * add / edit / activate / deactivate / delete, a sample CSV download and an all-or-nothing CSV
 * upload whose row-level problems are listed under the buttons. Data only: payments never read it.
 */
@Component({
  selector: 'app-bin-numbers',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    CommonEditComponent,
    PfButtonComponent,
    PfModalComponent,
    PfNotificationBannerComponent,
    PfSearchBarComponent,
    PfSelectComponent,
    PfTableComponent,
  ],
  templateUrl: './bin-numbers.component.html',
  styleUrls: ['./bin-numbers.component.scss'],
})
export class BinNumbersComponent implements OnInit {
  private readonly service = inject(PaymentMethodService);
  private readonly configService = inject(PaymentMethodConfigService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly toaster = inject(ToasterService);
  private readonly dialog = inject(DialogService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly canEdit = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.paymentMethods, 'Edit'),
  );
  /** Reference panel: create (form or CSV upload) is allowed with Add or Edit access. */
  protected readonly canAdd = computed(
    () => this.canEdit() || this.simpleAccess.can(MENU_PERMISSIONS.paymentMethods, 'Add'),
  );
  protected readonly canDelete = computed(
    () => this.canEdit() || this.simpleAccess.can(MENU_PERMISSIONS.paymentMethods, 'Delete'),
  );

  protected readonly loading = signal(false);
  protected readonly records = signal<BinRange[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly page = signal(1);
  protected readonly limit = signal(METHOD_PAGE_SIZE);
  /** API sort: binFrom | -binFrom | createdAt | -createdAt. */
  protected readonly sort = signal<string>(DEFAULT_BIN_SORT);
  /** True when the last list request failed (the empty state then says so). */
  protected readonly loadError = signal(false);
  /** Filters sent with the last list request (the live form may hold unapplied edits). */
  private readonly appliedFilters = signal<{
    search: string;
    country: string | null;
    status: string | null;
  }>({ search: '', country: null, status: null });

  /** Active bank masters: bank names in the table (the stored bank code is free text). */
  private readonly banks = signal<PaymentMethodOption[]>([]);
  private readonly bankNames = computed(() => this.service.bankNameMap(this.banks()));
  protected readonly rows = computed<BinRow[]>(() => {
    const names = this.bankNames();
    return this.records().map((record) => this.service.toBinRow(record, names));
  });

  protected readonly filters = new FormGroup({
    search: new FormControl('', { nonNullable: true }),
    country: new FormControl<string | null>(null),
    status: new FormControl<string | null>(null),
  });
  protected readonly statusOptions: SelectOption<string>[] = statusFilterOptions('Inactive');
  protected readonly countryOptions = this.configService.countries;

  /** Count in the toolbar above the table, e.g. "12 BIN mappings"; empty until a list loaded. */
  protected readonly countText = computed(() => {
    const total = this.pagination()?.totalItems;
    if (total === undefined || total === null) {
      return '';
    }
    return `${total} ${total === 1 ? 'BIN mapping' : 'BIN mappings'}`;
  });

  protected readonly columns = BIN_COLUMNS;
  protected readonly actions = computed<PfTableAction<BinRow>[]>(() => {
    const busy = (row: BinRow) => this.busyId() === row.id;
    const actions: PfTableAction<BinRow>[] = this.canEdit()
      ? [
          { id: 'edit', label: 'Edit', icon: 'edit' },
          {
            id: 'deactivate',
            label: 'Deactivate',
            icon: 'pause',
            hidden: (row) => !row.active,
            disabled: busy,
          },
          {
            id: 'activate',
            label: 'Activate',
            icon: 'play',
            hidden: (row) => row.active,
            disabled: busy,
          },
        ]
      : [{ id: 'view', label: 'View', icon: 'eye' }];
    if (this.canDelete()) {
      actions.push({
        id: 'delete',
        label: 'Delete',
        icon: 'trash',
        tone: 'warning',
        disabled: busy,
      });
    }
    return actions;
  });

  // ── Add / edit modal ──────────────────────────────────────────────────
  protected readonly editOpen = signal(false);
  protected readonly editEntity = signal<EditEntity | null>(null);
  protected readonly editReadOnly = signal(false);
  protected readonly editBusy = signal(false);
  protected readonly editTitle = computed(() => {
    if (!this.editEntity()) {
      return 'Add BIN mapping';
    }
    return this.editReadOnly() ? 'View BIN mapping' : 'Edit BIN mapping';
  });
  protected readonly editConfig: EntityConfig = this.configService.getBinNumbersConfig();

  // ── CSV upload ────────────────────────────────────────────────────────
  protected readonly uploading = signal(false);
  protected readonly uploadIssues = signal<BinUploadIssue[]>([]);
  protected readonly uploadFileName = signal('');
  protected readonly shownIssues = computed(() =>
    this.uploadIssues().slice(0, BIN_UPLOAD_ISSUES_SHOWN),
  );
  protected readonly hiddenIssueCount = computed(() =>
    Math.max(0, this.uploadIssues().length - BIN_UPLOAD_ISSUES_SHOWN),
  );
  protected readonly issueColumns = ISSUE_COLUMNS;
  protected readonly busyId = signal<string | null>(null);

  private listSubscription: Subscription | null = null;

  ngOnInit(): void {
    this.loadBanks();
    this.load();
  }

  protected load(): void {
    this.listSubscription?.unsubscribe();
    this.loading.set(true);
    this.loadError.set(false);
    const filters = this.filters.getRawValue();
    this.appliedFilters.set(filters);
    this.listSubscription = this.service
      .listBins(filters, this.page(), this.limit(), this.sort())
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (result) => {
          this.records.set(result.rows);
          this.pagination.set(result.pagination);
        },
        error: (error: unknown) => {
          this.records.set([]);
          this.pagination.set(null);
          this.loadError.set(true);
          this.toaster.error(apiErrorMessage(error));
        },
      });
  }

  /** Title of the table's empty state. */
  protected emptyTitle(): string {
    return this.loadError() ? 'Could not load BIN mappings' : 'No BIN mappings found';
  }

  /** Hint under the table's empty-state title (from the filters of the list on screen). */
  protected emptyHint(): string {
    if (this.loadError()) {
      return 'The list could not be loaded. Use Reset or reload the page to try again.';
    }
    const { search, country, status } = this.appliedFilters();
    if (search.trim().length > 0 || country !== null || status !== null) {
      return 'Change or reset the filters to see more.';
    }
    return this.canAdd()
      ? 'Add a BIN mapping or upload a CSV file (download the sample for the format).'
      : 'No BIN mappings have been added yet.';
  }

  protected search(): void {
    this.page.set(1);
    this.load();
  }

  protected resetFilters(): void {
    this.filters.reset({ search: '', country: null, status: null }, { emitEvent: false });
    this.page.set(1);
    this.limit.set(METHOD_PAGE_SIZE);
    this.sort.set(DEFAULT_BIN_SORT);
    this.load();
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
    this.load();
  }

  protected onSort(sort: string): void {
    this.sort.set(sort);
    this.search();
  }

  protected onAction(event: PfTableActionEvent<BinRow>): void {
    switch (event.action) {
      case 'edit':
        this.openEdit(event.row, false);
        break;
      case 'view':
        this.openEdit(event.row, true);
        break;
      case 'activate':
        this.setActive(event.row, true);
        break;
      case 'deactivate':
        this.setActive(event.row, false);
        break;
      case 'delete':
        void this.deleteBin(event.row);
        break;
    }
  }

  protected addNew(): void {
    if (!this.canAdd()) {
      this.toaster.error(
        'You do not have permission to create new bin mappings. Please contact your administrator for access.',
      );
      return;
    }
    this.editEntity.set(null);
    this.editReadOnly.set(false);
    this.editOpen.set(true);
  }

  protected onSaved(message: string): void {
    this.toaster.success(message);
    this.closeEdit();
    this.load();
  }

  protected closeEdit(): void {
    this.editBusy.set(false);
    this.editOpen.set(false);
  }

  protected onEditClosed(): void {
    this.editEntity.set(null);
    this.editReadOnly.set(false);
    this.editBusy.set(false);
  }

  protected downloadSample(): void {
    this.service.downloadBinSample();
  }

  protected dismissIssues(): void {
    this.uploadIssues.set([]);
    this.uploadFileName.set('');
  }

  protected async onCsvSelected(event: Event): Promise<void> {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) {
      return;
    }
    const file = target.files?.length === 1 ? target.files[0] : null;
    target.value = '';
    if (!file) {
      return;
    }
    this.dismissIssues();
    this.uploading.set(true);
    const problem = await this.service.checkBinCsv(file);
    if (problem) {
      this.uploading.set(false);
      this.toaster.warning(problem);
      return;
    }
    this.service
      .uploadBins(file)
      .pipe(
        finalize(() => this.uploading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (result) => {
          this.toaster.success(
            `Uploaded ${result.created} BIN range${result.created === 1 ? '' : 's'} from ${file.name}`,
          );
          this.search();
        },
        error: (error: unknown) => {
          const issues = this.service.binUploadIssues(error);
          if (issues.length) {
            this.uploadFileName.set(file.name);
            this.uploadIssues.set(issues);
            return;
          }
          this.toaster.error(apiErrorMessage(error, 'Failed to upload the BIN mapping file'));
        },
      });
  }

  private openEdit(row: BinRow, readOnly: boolean): void {
    this.editEntity.set(this.service.toBinEntity(row));
    this.editReadOnly.set(readOnly || !this.canEdit());
    this.editOpen.set(true);
  }

  private setActive(row: BinRow, active: boolean): void {
    if (!this.canEdit() || this.busyId()) {
      return;
    }
    this.busyId.set(row.id);
    this.service
      .setBinActive(row.id, active)
      .pipe(
        finalize(() => this.busyId.set(null)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.toaster.success(
            `BIN range ${row.binFrom} - ${row.binTo} ${active ? 'activated' : 'deactivated'}`,
          );
          this.load();
        },
        error: (error: unknown) => {
          const conflict = this.service.conflictMessage(error);
          this.toaster.error(
            conflict ? `Cannot activate: ${conflict.message}` : apiErrorMessage(error),
          );
        },
      });
  }

  private async deleteBin(row: BinRow): Promise<void> {
    if (!this.canDelete()) {
      this.toaster.error(
        'You do not have permission to delete bin mappings. Please contact your administrator for access.',
      );
      return;
    }
    const confirmed = await this.dialog.confirm({
      title: 'Delete BIN mapping',
      message: `Are you sure you want to delete the BIN mapping ${row.binFrom} - ${row.binTo}? This cannot be undone.`,
      confirmLabel: 'Delete',
      tone: 'warning',
    });
    if (!confirmed) {
      return;
    }
    this.busyId.set(row.id);
    this.service
      .deleteBin(row.id)
      .pipe(
        finalize(() => this.busyId.set(null)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.toaster.success('BIN mapping deleted');
          this.load();
        },
        error: (error: unknown) => {
          if (error instanceof ApiError && error.status === 404) {
            this.load();
          }
          this.toaster.error(apiErrorMessage(error));
        },
      });
  }

  /** Active bank masters for the bank names; a failure leaves the codes as they are. */
  private loadBanks(): void {
    this.service
      .options('banks')
      .pipe(
        catchError(() => of<PaymentMethodOption[]>([])),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((banks) => this.banks.set(banks));
  }
}
