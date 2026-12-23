import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { finalize } from 'rxjs/operators';

import { MENU_PERMISSIONS } from '../app.permissions';
import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfCheckboxComponent,
  PfChipComponent,
  PfConfirmationDialogComponent,
  PfDatePickerComponent,
  PfInputComponent,
  PfJsonViewerComponent,
  PfListItem,
  PfListViewComponent,
  PfModalComponent,
  PfMultiSelectComponent,
  PfPageHeaderComponent,
  PfSpinnerComponent,
  PfTableActionEvent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
} from '../shared/components';
import { PageChangeEvent, Pagination } from '../shared/models';
import { SimpleAccessService, ToasterService } from '../shared/services';
import { apiErrorMessage, istTodayValue, isApiPending } from '../shared/utils';
import {
  StatusAdvancedFilters,
  StatusAdvancedKey,
  StatusApplied,
  StatusDatePreset,
  StatusResponseRow,
  StatusResponseView,
} from './acquirer-status-responses.models';
import {
  ADVANCED_KEYS,
  ADVANCED_LABELS,
  ADVANCED_PLACEHOLDERS,
  AcquirerStatusResponsesService,
  DATE_PRESET_CHIPS,
  PAGE_TITLE,
  STATUS_COLUMNS,
  STATUS_PAGE_SIZE,
  STATUS_ROW_ACTIONS,
  StatusFilterOptions,
  emptyAdvanced,
} from './acquirer-status-responses.service';

type DeleteMode = 'selected' | 'all';

/**
 * Masters > Acquirer Status Responses: the acquirer's raw answer to each transaction status
 * check. Date presets and range, merchant / acquirer filters, free-text and advanced search,
 * View popup with the raw response, CSV and PDF export, delete selected and delete all matching.
 */
@Component({
  selector: 'app-acquirer-status-responses',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfCheckboxComponent,
    PfChipComponent,
    PfConfirmationDialogComponent,
    PfDatePickerComponent,
    PfInputComponent,
    PfJsonViewerComponent,
    PfListViewComponent,
    PfModalComponent,
    PfMultiSelectComponent,
    PfPageHeaderComponent,
    PfSpinnerComponent,
    PfTableCellDirective,
    PfTableComponent,
  ],
  templateUrl: './acquirer-status-responses.component.html',
  styleUrls: ['./acquirer-status-responses.component.scss'],
})
export class AcquirerStatusResponsesComponent implements OnInit {
  private readonly service = inject(AcquirerStatusResponsesService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly title = PAGE_TITLE;
  protected readonly today = istTodayValue();

  protected readonly canDelete = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.acquirerStatusResponses, 'Delete'),
  );
  protected readonly canExport = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.acquirerStatusResponses, 'Export'),
  );

  // ── List ────────────────────────────────────────────────────────────────
  protected readonly loading = signal(true);
  protected readonly apiPending = signal(false);
  protected readonly rows = signal<StatusResponseRow[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly page = signal(1);
  protected readonly limit = signal(STATUS_PAGE_SIZE);
  protected readonly total = computed(() => this.pagination()?.totalItems ?? 0);
  /** Server time of the last list load; delete-all never touches newer records. */
  private readonly listAsOf = signal<string | null>(null);

  protected readonly columns = computed<PfTableColumn<StatusResponseRow>[]>(() =>
    this.canDelete()
      ? STATUS_COLUMNS
      : STATUS_COLUMNS.filter((column) => column.key !== 'select'),
  );
  protected readonly actions = STATUS_ROW_ACTIONS;

  // ── Filters (draft; applied by Search) ─────────────────────────────────
  protected readonly presets = DATE_PRESET_CHIPS;
  protected readonly preset = signal<StatusDatePreset>('all');
  protected readonly options = signal<StatusFilterOptions>({ mid: [], acquirer_id: [] });

  protected readonly filters = new FormGroup({
    from: new FormControl('', { nonNullable: true }),
    to: new FormControl('', { nonNullable: true }),
    mid: new FormControl<(string | number)[]>([], { nonNullable: true }),
    acquirer_id: new FormControl<(string | number)[]>([], { nonNullable: true }),
    search: new FormControl('', { nonNullable: true }),
  });

  protected readonly advancedKeys = ADVANCED_KEYS;
  protected readonly advancedLabels = ADVANCED_LABELS;
  protected readonly advancedPlaceholders = ADVANCED_PLACEHOLDERS;
  protected readonly advanced = new FormGroup({
    trans_id: new FormControl('', { nonNullable: true }),
    merchant_order_token: new FormControl('', { nonNullable: true }),
  });
  protected readonly searchPopupOpen = signal(false);

  private readonly applied = signal<StatusApplied>({ filters: {}, search: '' });
  private readonly appliedAdvanced = signal<StatusAdvancedFilters>(emptyAdvanced());
  protected readonly advancedChips = computed(() =>
    this.service.advancedChips(this.appliedAdvanced()),
  );

  // ── View popup ─────────────────────────────────────────────────────────
  protected readonly viewOpen = signal(false);
  protected readonly viewLoading = signal(false);
  protected readonly view = signal<StatusResponseView | null>(null);
  protected readonly viewItems = computed<PfListItem[]>(() => {
    const view = this.view();
    return view ? this.service.viewItems(view) : [];
  });

  // ── Selection + delete ─────────────────────────────────────────────────
  protected readonly selectedIds = signal<ReadonlySet<string>>(new Set());
  protected readonly allSelected = computed(
    () => this.rows().length > 0 && this.rows().every((row) => this.selectedIds().has(row.id)),
  );
  protected readonly deleteMode = signal<DeleteMode | null>(null);
  protected readonly deleting = signal(false);
  private pendingDeleteIds: string[] = [];
  protected readonly deleteTitle = signal('');
  protected readonly deleteMessage = signal('');
  protected readonly deleteConfirmLabel = signal('Delete');

  protected readonly exporting = signal<'csv' | 'pdf' | null>(null);

  private listSubscription: Subscription | null = null;
  private viewSubscription: Subscription | null = null;

  ngOnInit(): void {
    this.loadOptions();
    this.load();
  }

  // ── Data ────────────────────────────────────────────────────────────────

  private loadOptions(): void {
    this.service
      .options()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (options) => this.options.set(options),
        // The list reports a pending API; the filters just stay empty.
        error: () => undefined,
      });
  }

  /** A newer load cancels the one in flight, so only the latest answer is shown. */
  protected load(): void {
    this.listSubscription?.unsubscribe();
    this.loading.set(true);
    this.listSubscription = this.service
      .list(this.applied(), this.page(), this.limit())
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: ({ rows, pagination, asOf }) => {
          this.apiPending.set(false);
          this.rows.set(rows);
          this.pagination.set(pagination);
          this.listAsOf.set(asOf);
          this.selectedIds.set(new Set());
        },
        error: (error: unknown) => {
          this.rows.set([]);
          this.pagination.set(null);
          this.listAsOf.set(null);
          this.selectedIds.set(new Set());
          this.handleError(error, 'Could not load status responses.');
        },
      });
  }

  // ── Date presets ────────────────────────────────────────────────────────

  protected setPreset(preset: StatusDatePreset): void {
    this.preset.set(preset);
    const dates = this.service.presetDates(preset);
    if (dates) {
      this.filters.patchValue(dates, { emitEvent: false });
    }
  }

  protected onDateChange(): void {
    this.preset.set('custom');
  }

  // ── Apply / reset ───────────────────────────────────────────────────────

  protected apply(): void {
    const value = this.filters.getRawValue();
    const rangeError = this.service.validateRange(value.from, value.to);
    if (rangeError) {
      this.toaster.warning(rangeError);
      return;
    }
    const advanced = this.advanced.getRawValue();
    this.applied.set(
      this.service.buildApplied({
        from: value.from,
        to: value.to,
        selected: { mid: value.mid.map(String), acquirer_id: value.acquirer_id.map(String) },
        search: value.search,
        advanced,
      }),
    );
    this.appliedAdvanced.set({ ...advanced });
    this.page.set(1);
    this.load();
  }

  protected resetFilters(): void {
    this.setPreset('all');
    this.filters.reset(
      { from: '', to: '', mid: [], acquirer_id: [], search: '' },
      { emitEvent: false },
    );
    this.advanced.reset(emptyAdvanced());
    this.limit.set(STATUS_PAGE_SIZE);
    this.apply();
  }

  protected openSearchPopup(): void {
    this.searchPopupOpen.set(true);
  }

  /** Cancel drops the values typed since the last search, so they are not applied later. */
  protected onCancelAdvanced(): void {
    this.advanced.reset({ ...this.appliedAdvanced() });
    this.searchPopupOpen.set(false);
  }

  protected searchFromPopup(): void {
    this.searchPopupOpen.set(false);
    this.apply();
  }

  protected removeAdvancedFilter(key: StatusAdvancedKey): void {
    this.advanced.controls[key].setValue('');
    this.appliedAdvanced.update((value) => ({ ...value, [key]: '' }));
    this.applied.update((applied) => this.service.withoutAdvanced(applied, key));
    this.page.set(1);
    this.load();
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
    this.load();
  }

  // ── View ────────────────────────────────────────────────────────────────

  protected onAction(event: PfTableActionEvent<StatusResponseRow>): void {
    if (event.action === 'view') {
      this.openView(event.row.id);
    }
  }

  private openView(id: string): void {
    this.viewSubscription?.unsubscribe();
    this.view.set(null);
    this.viewLoading.set(true);
    this.viewOpen.set(true);
    this.viewSubscription = this.service
      .get(id)
      .pipe(
        finalize(() => this.viewLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (view) => {
          if (!view) {
            this.viewOpen.set(false);
            this.toaster.error('Record not found. It may have been deleted.');
            return;
          }
          this.view.set(view);
        },
        error: (error: unknown) => {
          this.viewOpen.set(false);
          this.handleError(error, 'Could not load the record.');
        },
      });
  }

  protected onViewClosed(): void {
    this.viewSubscription?.unsubscribe();
    this.view.set(null);
  }

  // ── Selection ───────────────────────────────────────────────────────────

  protected isSelected(row: StatusResponseRow): boolean {
    return this.selectedIds().has(row.id);
  }

  protected toggleRow(row: StatusResponseRow, selected: boolean): void {
    const next = new Set(this.selectedIds());
    if (selected) {
      next.add(row.id);
    } else {
      next.delete(row.id);
    }
    this.selectedIds.set(next);
  }

  protected toggleAll(selected: boolean): void {
    this.selectedIds.set(new Set(selected ? this.rows().map((row) => row.id) : []));
  }

  // ── Delete ──────────────────────────────────────────────────────────────

  protected confirmDeleteSelected(): void {
    if (!this.canDelete()) {
      this.toaster.error('You do not have permission to delete records.');
      return;
    }
    const ids = [...this.selectedIds()];
    if (!ids.length) {
      return;
    }
    this.pendingDeleteIds = ids;
    this.deleteTitle.set(ids.length > 1 ? 'Delete records' : 'Delete record');
    this.deleteMessage.set(
      `Are you sure you want to permanently delete ${ids.length} record${plural(ids.length)}? This cannot be undone.`,
    );
    this.deleteConfirmLabel.set('Delete');
    this.deleteMode.set('selected');
  }

  /** Bulk delete: every record matching the applied filters (all pages). */
  protected confirmDeleteAll(): void {
    if (!this.canDelete()) {
      this.toaster.error('You do not have permission to delete records.');
      return;
    }
    const total = this.total();
    if (!total || !this.listAsOf()) {
      return;
    }
    this.pendingDeleteIds = [];
    this.deleteTitle.set('Delete all matching records');
    this.deleteMessage.set(
      this.service.isFiltered(this.applied())
        ? `Are you sure you want to permanently delete all ${total} record${plural(total)} matching the current filters (across all pages)? This cannot be undone.`
        : `No filters are applied. Are you sure you want to permanently delete ALL ${total} record${plural(total)}? This cannot be undone.`,
    );
    this.deleteConfirmLabel.set('Delete all');
    this.deleteMode.set('all');
  }

  protected onDeleteConfirmed(): void {
    const mode = this.deleteMode();
    if (!mode || this.deleting()) {
      return;
    }
    const asOf = this.listAsOf();
    const ids = this.pendingDeleteIds;
    if ((mode === 'all' && !asOf) || (mode === 'selected' && !ids.length)) {
      return;
    }
    const request =
      mode === 'all' && asOf
        ? this.service.deleteMatching(this.applied(), asOf)
        : this.service.deleteIds(ids);
    this.deleting.set(true);
    request
      .pipe(
        finalize(() => {
          this.deleting.set(false);
          this.closeDeleteDialog();
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message || 'Records deleted.');
          if (mode === 'all') {
            this.page.set(1);
          } else if (ids.length >= this.rows().length && this.page() > 1) {
            // Step back a page when every row on the last page was removed.
            this.page.update((page) => page - 1);
          }
          this.load();
        },
        error: (error: unknown) => this.handleError(error, 'Failed to delete records.'),
      });
  }

  protected onDeleteCancelled(): void {
    if (!this.deleting()) {
      this.closeDeleteDialog();
    }
  }

  private closeDeleteDialog(): void {
    this.deleteMode.set(null);
    this.pendingDeleteIds = [];
  }

  // ── Export (every row matching the applied filters, capped by the server) ─

  protected exportAs(format: 'csv' | 'pdf'): void {
    if (!this.canExport()) {
      this.toaster.error('You do not have permission to export records.');
      return;
    }
    if (this.exporting()) {
      return;
    }
    const applied = this.applied();
    this.exporting.set(format);
    let answered = false;
    this.service
      .exportRows(applied)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: async (result) => {
          answered = true;
          try {
            if (!result.rows.length) {
              this.toaster.warning('No records match the current filters.');
              return;
            }
            if (format === 'csv') {
              this.service.downloadCsv(result.rows);
            } else {
              await this.service.downloadPdf(result.rows, applied);
            }
            if (result.truncated) {
              this.toaster.warning(
                `Exported the latest ${result.limit} of ${result.totalItems} records. Narrow the filters to export the rest.`,
              );
            }
          } catch {
            this.toaster.error('Export failed.');
          } finally {
            this.exporting.set(null);
          }
        },
        error: (error: unknown) => {
          this.exporting.set(null);
          this.handleError(error, 'Export failed.');
        },
        // Completed without an answer: nothing to download, so the buttons come back.
        complete: () => {
          if (!answered) {
            this.exporting.set(null);
          }
        },
      });
  }

  private handleError(error: unknown, fallback: string): void {
    if (isApiPending(error)) {
      this.apiPending.set(true);
      return;
    }
    this.toaster.error(apiErrorMessage(error, fallback));
  }
}

function plural(count: number): string {
  return count > 1 ? 's' : '';
}
