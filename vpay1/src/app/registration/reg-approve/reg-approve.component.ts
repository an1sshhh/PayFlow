import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { finalize } from 'rxjs/operators';

import { MENU_PERMISSIONS } from '../../app.permissions';
import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfModalComponent,
  PfPageHeaderComponent,
  PfSearchBarComponent,
  PfSelectComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableComponent,
} from '../../shared/components';
import { PageChangeEvent, Pagination } from '../../shared/models';
import { ToasterService } from '../../shared/services';
import { SimpleAccessService } from '../../shared/services/simple-access.service';
import { apiErrorMessage, isApiPending } from '../../shared/utils';
import { RegApproveModalComponent } from './reg-approve-modal/reg-approve-modal.component';
import { ApproveFilters, ApproveRow, ApproveStatusFilter } from './reg-approve.models';
import {
  APPROVE_COLUMNS,
  APPROVE_STATUS_OPTIONS,
  REG_APPROVE_PAGE_SIZE,
  RegApproveService,
} from './reg-approve.service';

/** Registrations > Check/Approve Request: review registrations field by field. */
@Component({
  selector: 'app-reg-approve',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    RegApproveModalComponent,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfModalComponent,
    PfPageHeaderComponent,
    PfSearchBarComponent,
    PfSelectComponent,
    PfTableComponent,
  ],
  templateUrl: './reg-approve.component.html',
  styleUrls: ['./reg-approve.component.scss'],
})
export class RegApproveComponent implements OnInit {
  private readonly service = inject(RegApproveService);
  private readonly toaster = inject(ToasterService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly canEdit = computed(() => this.simpleAccess.can(MENU_PERMISSIONS.registrationApprove, 'Edit'));

  protected readonly statusOptions = APPROVE_STATUS_OPTIONS;
  protected readonly columns = APPROVE_COLUMNS;
  /** Reviewers with Edit access get "Edit", everyone else "View". */
  protected readonly actions = computed<PfTableAction<ApproveRow>[]>(() =>
    this.canEdit() ? [{ id: 'edit', label: 'Edit', icon: 'edit' }] : [{ id: 'view', label: 'View', icon: 'eye' }],
  );

  protected readonly loading = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly rows = signal<ApproveRow[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly page = signal(1);
  protected readonly limit = signal(REG_APPROVE_PAGE_SIZE);

  /** The filters the last load ran with (not the live form, which changes while typing). */
  private readonly appliedFilters = signal<ApproveFilters>({ status: 'ALL REQUESTS', search: '' });
  /** The last load ran with a status or search filter (picks the empty-table copy). */
  protected readonly hasFilters = computed(() => {
    const { status, search } = this.appliedFilters();
    return status !== 'ALL REQUESTS' || !!search.trim();
  });

  protected readonly filters = new FormGroup({
    status: new FormControl<ApproveStatusFilter>('ALL REQUESTS', { nonNullable: true }),
    search: new FormControl('', { nonNullable: true }),
  });

  protected readonly modalOpen = signal(false);
  protected readonly modalBusy = signal(false);
  protected readonly selected = signal<ApproveRow | null>(null);

  private listSubscription: Subscription | null = null;

  ngOnInit(): void {
    this.load();
  }

  protected load(): void {
    this.listSubscription?.unsubscribe();
    this.loading.set(true);
    const filters = this.currentFilters();
    this.appliedFilters.set(filters);
    this.listSubscription = this.service
      .list(filters, this.page(), this.limit())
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
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.toaster.error(apiErrorMessage(error, 'Failed to load registration data. Please try again.'));
        },
      });
  }

  protected search(): void {
    this.page.set(1);
    this.load();
  }

  protected hasActiveFilters(): boolean {
    const { status, search } = this.filters.getRawValue();
    return status !== 'ALL REQUESTS' || !!search.trim() || this.page() !== 1;
  }

  protected resetFilters(): void {
    if (!this.hasActiveFilters()) return;
    this.filters.reset({ status: 'ALL REQUESTS', search: '' }, { emitEvent: false });
    this.limit.set(REG_APPROVE_PAGE_SIZE);
    this.search();
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
    this.load();
  }

  protected onAction(event: PfTableActionEvent<ApproveRow>): void {
    if (event.action !== 'edit' && event.action !== 'view') return;
    if (this.service.isClosed(event.row)) {
      this.toaster.info('Approved merchants cannot be edited.');
      return;
    }
    this.selected.set(event.row);
    this.modalOpen.set(true);
  }

  protected closeModal(): void {
    this.modalOpen.set(false);
    this.modalBusy.set(false);
    this.selected.set(null);
  }

  protected onSaved(): void {
    this.closeModal();
    this.load();
  }

  private currentFilters(): ApproveFilters {
    return this.filters.getRawValue();
  }
}
