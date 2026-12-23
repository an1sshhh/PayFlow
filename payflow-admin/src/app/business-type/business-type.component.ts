import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Subscription, finalize } from 'rxjs';

import { MENU_PERMISSIONS } from '../app.permissions';
import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfModalComponent,
  PfPageHeaderComponent,
  PfSearchBarComponent,
  PfSelectComponent,
  PfTableActionEvent,
  PfTableCellDirective,
  PfTableComponent,
} from '../shared/components';
import { PageChangeEvent, Pagination } from '../shared/models';
import { SimpleAccessService } from '../shared/services/simple-access.service';
import { ToasterService } from '../shared/services/toaster.service';
import { apiErrorMessage, isApiPending } from '../shared/utils';
import { BusinessTypeRow, BusinessTypeStatusValue } from './business-type.models';
import {
  BUSINESS_TYPE_COLUMNS,
  BUSINESS_TYPE_PAGE_SIZE,
  BUSINESS_TYPE_PAGE_SIZE_OPTIONS,
  BusinessTypeService,
  STATUS_OPTIONS,
  businessTypeActions,
  emptyFilters,
} from './business-type.service';
import { EditBusinessTypeComponent } from './components/edit-business-type/edit-business-type.component';

/**
 * Masters > Business Type: list of business types with code, name and status filters (applied
 * as you type), add and edit (code, name, image, status) in a modal.
 */
@Component({
  selector: 'app-business-type',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    EditBusinessTypeComponent,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfModalComponent,
    PfPageHeaderComponent,
    PfSearchBarComponent,
    PfSelectComponent,
    PfTableCellDirective,
    PfTableComponent,
  ],
  templateUrl: './business-type.component.html',
  styleUrls: ['./business-type.component.scss'],
})
export class BusinessTypeComponent implements OnInit {
  private readonly service = inject(BusinessTypeService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly canEdit = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.businessType, 'Edit'),
  );
  protected readonly actions = computed(() => businessTypeActions(this.canEdit()));

  protected readonly columns = BUSINESS_TYPE_COLUMNS;
  protected readonly pageSizeOptions = BUSINESS_TYPE_PAGE_SIZE_OPTIONS;
  protected readonly statusOptions = STATUS_OPTIONS;

  protected readonly filters = new FormGroup({
    code: new FormControl('', { nonNullable: true }),
    name: new FormControl('', { nonNullable: true }),
    status: new FormControl<BusinessTypeStatusValue | null>(null),
  });

  protected readonly loading = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly rows = signal<BusinessTypeRow[]>([]);
  protected readonly total = signal(0);
  protected readonly page = signal(1);
  protected readonly limit = signal(BUSINESS_TYPE_PAGE_SIZE);
  protected readonly pagination = computed<Pagination | null>(() =>
    this.total() > 0
      ? {
          currentPage: this.page(),
          limit: this.limit(),
          totalItems: this.total(),
          totalPages: Math.max(1, Math.ceil(this.total() / this.limit())),
        }
      : null,
  );

  /** The filters the last load ran with (not the live form, which changes while typing). */
  private readonly appliedFilters = signal(emptyFilters());
  /** The last load ran with a code, name or status filter (picks the empty-table copy). */
  protected readonly hasFilters = computed(() => {
    const { code, name, status } = this.appliedFilters();
    return !!(code.trim() || name.trim() || status);
  });

  protected readonly editOpen = signal(false);
  /** The modal's save is running (the modal cannot be closed meanwhile). */
  protected readonly editSaving = signal(false);
  /** The row in the modal; null adds a new business type. */
  protected readonly editRow = signal<BusinessTypeRow | null>(null);
  protected readonly editTitle = computed(() =>
    this.editRow() ? 'Edit business type' : 'Add business type',
  );

  private listSubscription: Subscription | null = null;

  constructor() {
    this.filters.controls.status.valueChanges
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.applyFilters());
  }

  ngOnInit(): void {
    this.load();
  }

  protected load(): void {
    this.listSubscription?.unsubscribe();
    this.loading.set(true);
    const value = this.filters.getRawValue();
    this.appliedFilters.set(value);
    this.listSubscription = this.service
      .list({ code: value.code, name: value.name, status: value.status }, this.page(), this.limit())
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (page) => {
          this.apiPending.set(false);
          this.rows.set(page.rows);
          this.total.set(page.total);
        },
        error: (error: unknown) => {
          this.rows.set([]);
          this.total.set(0);
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.toaster.error(apiErrorMessage(error));
        },
      });
  }

  /** Code / name search and status change: back to page 1. */
  protected applyFilters(): void {
    this.page.set(1);
    this.load();
  }

  protected resetFilters(): void {
    this.filters.reset(emptyFilters(), { emitEvent: false });
    this.page.set(1);
    this.load();
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
    this.load();
  }

  protected onAction(event: PfTableActionEvent<BusinessTypeRow>): void {
    if (event.action === 'edit' && this.canEdit()) {
      this.editRow.set(event.row);
      this.editOpen.set(true);
    }
  }

  protected addNew(): void {
    if (!this.canEdit()) {
      return;
    }
    this.editRow.set(null);
    this.editOpen.set(true);
  }

  protected closeEdit(): void {
    this.editOpen.set(false);
    this.editSaving.set(false);
    this.editRow.set(null);
  }

  protected onSaved(message: string): void {
    this.closeEdit();
    this.toaster.success(message);
    this.load();
  }
}
