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
import { SimpleAccessService } from '../../shared/services/simple-access.service';
import { ToasterService } from '../../shared/services';
import { apiErrorMessage, isApiPending } from '../../shared/utils';
import { EditRegNewreqComponent } from './component/edit-reg-newreq/edit-reg-newreq.component';
import { NewRequestStatusFilter, RegistrationFilters, RegistrationRow } from './reg-newreq.models';
import {
  NEW_REQUEST_STATUS_OPTIONS,
  REGISTRATION_COLUMNS,
  REG_NEWREQ_PAGE_SIZE,
  RegNewreqService,
} from './reg-newreq.service';

/** Registrations > New Requests: unapproved merchant registrations with a read-only "View" modal. */
@Component({
  selector: 'app-reg-newreq',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    EditRegNewreqComponent,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfModalComponent,
    PfPageHeaderComponent,
    PfSearchBarComponent,
    PfSelectComponent,
    PfTableComponent,
  ],
  templateUrl: './reg-newreq.component.html',
  styleUrls: ['./reg-newreq.component.scss'],
})
export class RegNewreqComponent implements OnInit {
  private readonly service = inject(RegNewreqService);
  private readonly toaster = inject(ToasterService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly canView = computed(() => this.simpleAccess.can(MENU_PERMISSIONS.registrationNewRequests, 'View'));

  protected readonly statusOptions = NEW_REQUEST_STATUS_OPTIONS;
  protected readonly columns = REGISTRATION_COLUMNS;
  protected readonly actions: PfTableAction<RegistrationRow>[] = [{ id: 'view', label: 'View', icon: 'eye' }];

  protected readonly loading = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly rows = signal<RegistrationRow[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly page = signal(1);
  protected readonly limit = signal(REG_NEWREQ_PAGE_SIZE);

  /** The filters the last load ran with (not the live form, which changes while typing). */
  private readonly appliedFilters = signal<RegistrationFilters>({ status: 'All', email: '', companyName: '' });
  /** The last load ran with a status or search filter (picks the empty-table copy). */
  protected readonly hasFilters = computed(() => {
    const { status, email, companyName } = this.appliedFilters();
    return status !== 'All' || !!email.trim() || !!companyName.trim();
  });

  protected readonly filters = new FormGroup({
    status: new FormControl<NewRequestStatusFilter>('All', { nonNullable: true }),
    email: new FormControl('', { nonNullable: true }),
    companyName: new FormControl('', { nonNullable: true }),
  });

  protected readonly viewOpen = signal(false);
  protected readonly selected = signal<RegistrationRow | null>(null);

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
          this.toaster.error(apiErrorMessage(error));
        },
      });
  }

  /** Status select and both searches start again at page 1. */
  protected search(): void {
    this.page.set(1);
    this.load();
  }

  /** "All" is the default status, so it is not an active filter. */
  protected hasActiveFilters(): boolean {
    const { status, email, companyName } = this.filters.getRawValue();
    return !!email.trim() || !!companyName.trim() || status !== 'All' || this.page() !== 1;
  }

  protected resetFilters(): void {
    if (!this.hasActiveFilters()) return;
    this.filters.reset({ status: 'All', email: '', companyName: '' }, { emitEvent: false });
    this.limit.set(REG_NEWREQ_PAGE_SIZE);
    this.search();
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
    this.load();
  }

  protected onAction(event: PfTableActionEvent<RegistrationRow>): void {
    if (event.action === 'view') {
      this.selected.set(event.row);
      this.viewOpen.set(true);
    }
  }

  protected closeView(): void {
    this.viewOpen.set(false);
    this.selected.set(null);
  }

  private currentFilters(): RegistrationFilters {
    return this.filters.getRawValue();
  }
}
