import { Component, DestroyRef, OnInit, computed, inject, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { finalize } from 'rxjs/operators';

import { MENU_PERMISSIONS } from '../app.permissions';
import {
  PfButtonComponent,
  PfModalComponent,
  PfPageHeaderComponent,
  PfSearchBarComponent,
  PfSelectComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableComponent,
} from '../shared/components';
import { PageChangeEvent, Pagination } from '../shared/models';
import { SimpleAccessService, ToasterService } from '../shared/services';
import {
  EditStatusCodesComponent,
  STATUS_CODE_FORM_ID,
} from './components/edit-status-codes/edit-status-codes.component';
import { StatusCodeMode, StatusCodeResult, StatusCodeRow } from './status-codes.models';
import {
  STATUS_CODE_COLUMNS,
  STATUS_CODE_PAGE_SIZE,
  STATUS_CODE_TITLES,
  STATUS_OPTIONS,
  StatusCodesService,
} from './status-codes.service';

/** Status Codes > Status Codes List: filter by status, code and description; create and edit. */
@Component({
  selector: 'app-status-codes',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    EditStatusCodesComponent,
    PfButtonComponent,
    PfModalComponent,
    PfPageHeaderComponent,
    PfSearchBarComponent,
    PfSelectComponent,
    PfTableComponent,
  ],
  templateUrl: './status-codes.component.html',
  styleUrls: ['./status-codes.component.scss'],
})
export class StatusCodesComponent implements OnInit {
  private readonly service = inject(StatusCodesService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly canEdit = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.statusCodes, 'Edit'),
  );
  protected readonly loading = signal(false);
  protected readonly rows = signal<StatusCodeRow[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly page = signal(1);
  protected readonly limit = signal(STATUS_CODE_PAGE_SIZE);

  protected readonly columns = STATUS_CODE_COLUMNS;
  protected readonly statusOptions = STATUS_OPTIONS;
  protected readonly actions = computed<PfTableAction<StatusCodeRow>[]>(() => [
    this.canEdit()
      ? { id: 'edit', label: 'Edit', icon: 'edit' }
      : { id: 'view', label: 'View', icon: 'eye' },
  ]);

  protected readonly filters = new FormGroup({
    status: new FormControl<'true' | 'false' | null>(null),
    code: new FormControl('', { nonNullable: true }),
    description: new FormControl('', { nonNullable: true }),
  });

  /** Any filter set: the empty table then suggests clearing them. */
  protected filtersActive(): boolean {
    return Object.values(this.filters.getRawValue()).some(
      (value) => value !== null && String(value).trim() !== '',
    );
  }

  protected readonly modalOpen = signal(false);
  protected readonly modalMode = signal<StatusCodeMode>('create');
  protected readonly selectedId = signal<string | null>(null);
  /** New instance of the edit component on every opening. */
  protected readonly modalKey = signal(0);
  protected readonly modalTitle = computed(() => STATUS_CODE_TITLES[this.modalMode()]);
  /** The form in the modal; the footer buttons submit it and follow its state. */
  private readonly codeForm = viewChild(EditStatusCodesComponent);
  protected readonly codeFormId = STATUS_CODE_FORM_ID;
  protected readonly codeViewMode = computed(() => this.codeForm()?.isViewMode() ?? true);
  protected readonly codeSaving = computed(() => this.codeForm()?.saving() ?? false);
  protected readonly codeLoading = computed(() => this.codeForm()?.loading() ?? false);
  protected readonly codeSubmitLabel = computed(() => this.codeForm()?.submitLabel() ?? 'Save');

  private listSubscription: Subscription | null = null;

  constructor() {
    // The status filter applies on change.
    this.filters.controls.status.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.search());
  }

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
          this.rows.set(rows);
          this.pagination.set(pagination);
        },
        // The interceptor already reported the error.
        error: () => {
          this.rows.set([]);
          this.pagination.set(null);
        },
      });
  }

  protected search(): void {
    this.page.set(1);
    this.load();
  }

  protected reset(): void {
    this.filters.reset({ status: null, code: '', description: '' }, { emitEvent: false });
    this.limit.set(STATUS_CODE_PAGE_SIZE);
    this.search();
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
    this.load();
  }

  protected navigateToCreate(): void {
    this.openModal('create', null);
  }

  protected onAction(event: PfTableActionEvent<StatusCodeRow>): void {
    if (event.action === 'edit' || event.action === 'view') {
      this.openModal(event.action, event.row.id);
    }
  }

  private openModal(mode: StatusCodeMode, id: string | null): void {
    this.modalMode.set(mode);
    this.selectedId.set(id);
    this.modalKey.update((key) => key + 1);
    this.modalOpen.set(true);
  }

  /** null = cancelled (or the record could not be loaded); otherwise a successful save. */
  protected closeModal(result: StatusCodeResult | null): void {
    this.modalOpen.set(false);
    if (result?.saved) {
      this.toaster.success(result.message);
      this.load();
    }
  }
}
