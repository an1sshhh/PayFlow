import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { finalize } from 'rxjs/operators';

import { MENU_PERMISSIONS } from '../app.permissions';
import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfInputComponent,
  PfModalComponent,
  PfPageHeaderComponent,
  PfSearchBarComponent,
  PfSpinnerComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableComponent,
} from '../shared/components';
import { PageChangeEvent, Pagination } from '../shared/models';
import { SimpleAccessService, ToasterService } from '../shared/services';
import { apiErrorMessage, isApiPending, revealErrors } from '../shared/utils';
import { MerchantTemplateRow, TemplateMode } from './merchant-templates.models';
import {
  MerchantTemplatesService,
  TEMPLATE_COLUMNS,
  TEMPLATE_PAGE_SIZE,
  TEMPLATE_TITLES,
} from './merchant-templates.service';

/** Masters > Merchant SL Templates: search by template id and name; add, view and edit. */
@Component({
  selector: 'app-merchant-templates',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfInputComponent,
    PfModalComponent,
    PfPageHeaderComponent,
    PfSearchBarComponent,
    PfSpinnerComponent,
    PfTableComponent,
  ],
  templateUrl: './merchant-templates.component.html',
  styleUrls: ['./merchant-templates.component.scss'],
})
export class MerchantTemplatesComponent implements OnInit {
  private readonly service = inject(MerchantTemplatesService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly canEdit = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.merchantTemplates, 'Edit'),
  );

  protected readonly loading = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly rows = signal<MerchantTemplateRow[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly page = signal(1);
  protected readonly limit = signal(TEMPLATE_PAGE_SIZE);

  protected readonly columns = TEMPLATE_COLUMNS;
  protected readonly actions = computed<PfTableAction<MerchantTemplateRow>[]>(() => [
    { id: 'view', label: 'View', icon: 'eye' },
    ...(this.canEdit() ? [{ id: 'edit', label: 'Edit', icon: 'edit' as const }] : []),
  ]);

  protected readonly filters = new FormGroup({
    id: new FormControl('', { nonNullable: true }),
    itemName: new FormControl('', { nonNullable: true }),
  });

  /** Any filter set: the empty table then suggests clearing them. */
  protected filtersActive(): boolean {
    return Object.values(this.filters.getRawValue()).some(
      (value) => value !== null && String(value).trim() !== '',
    );
  }

  // Add / View / Edit modal
  protected readonly form = this.service.form();
  protected readonly modalOpen = signal(false);
  protected readonly mode = signal<TemplateMode>('create');
  protected readonly selectedId = signal<string | null>(null);
  protected readonly recordLoading = signal(false);
  protected readonly saving = signal(false);
  protected readonly modalTitle = computed(() => TEMPLATE_TITLES[this.mode()]);
  protected readonly isView = computed(() => this.mode() === 'view');

  private listSubscription: Subscription | null = null;
  private recordSubscription: Subscription | null = null;

  ngOnInit(): void {
    this.load();
  }

  protected load(): void {
    this.listSubscription?.unsubscribe();
    this.loading.set(true);
    this.listSubscription = this.service
      .list(this.filters.getRawValue(), this.page(), this.limit())
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: ({ rows, pagination }) => {
          this.apiPending.set(false);
          this.rows.set(rows);
          this.pagination.set(pagination);
        },
        error: (error: unknown) => {
          this.rows.set([]);
          this.pagination.set(null);
          this.handleError(error, 'Failed to load templates');
        },
      });
  }

  protected search(): void {
    this.page.set(1);
    this.load();
  }

  protected reset(): void {
    this.filters.reset({ id: '', itemName: '' }, { emitEvent: false });
    this.limit.set(TEMPLATE_PAGE_SIZE);
    this.search();
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
    this.load();
  }

  protected onAction(event: PfTableActionEvent<MerchantTemplateRow>): void {
    if (event.action === 'view') {
      this.openView(event.row);
    } else if (event.action === 'edit') {
      this.openEdit(event.row);
    }
  }

  // ── Modal ───────────────────────────────────────────────────────────────

  protected addNew(): void {
    this.recordSubscription?.unsubscribe();
    this.mode.set('create');
    this.selectedId.set(null);
    this.recordLoading.set(false);
    this.form.enable();
    this.form.reset({ id: '', itemName: '' });
    this.modalOpen.set(true);
  }

  /** View shows the row as listed, read-only. */
  private openView(row: MerchantTemplateRow): void {
    this.recordSubscription?.unsubscribe();
    this.mode.set('view');
    this.selectedId.set(null);
    this.recordLoading.set(false);
    this.form.reset({ id: row.templateId, itemName: row.itemName });
    this.form.disable();
    this.modalOpen.set(true);
  }

  /** Edit loads the stored record first. */
  private openEdit(row: MerchantTemplateRow): void {
    this.recordSubscription?.unsubscribe();
    this.mode.set('edit');
    this.selectedId.set(row.id);
    this.form.enable();
    this.form.reset({ id: '', itemName: '' });
    this.recordLoading.set(true);
    this.modalOpen.set(true);
    this.recordSubscription = this.service
      .byId(row.id)
      .pipe(
        finalize(() => this.recordLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (record) => {
          if (!record) {
            this.modalOpen.set(false);
            this.toaster.error('Failed to load template details');
            return;
          }
          this.selectedId.set(record._id);
          this.form.reset({ id: record.id ?? '', itemName: record.itemName ?? '' });
        },
        error: (error: unknown) => {
          this.modalOpen.set(false);
          this.handleError(error, 'Failed to load template details');
        },
      });
  }

  protected save(): void {
    if (this.isView() || !this.canEdit() || this.saving() || this.recordLoading()) {
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      this.toaster.warning('Both template ID and template name are required');
      return;
    }
    const editing = this.mode() === 'edit';
    this.saving.set(true);
    this.service
      .save(this.service.toData(this.form, this.selectedId()))
      .pipe(
        finalize(() => this.saving.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.toaster.success(
            editing ? 'Template updated successfully' : 'Template created successfully',
          );
          this.modalOpen.set(false);
          this.load();
        },
        error: (error: unknown) => this.handleError(error, 'Failed to save template'),
      });
  }

  protected closeModal(): void {
    this.modalOpen.set(false);
  }

  protected onModalClosed(): void {
    this.recordSubscription?.unsubscribe();
    this.selectedId.set(null);
    this.form.enable();
  }

  private handleError(error: unknown, fallback: string): void {
    if (isApiPending(error)) {
      this.apiPending.set(true);
      return;
    }
    this.toaster.error(apiErrorMessage(error, fallback));
  }
}
