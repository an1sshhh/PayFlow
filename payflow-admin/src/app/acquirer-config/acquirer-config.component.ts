import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { finalize } from 'rxjs/operators';

import { MENU_PERMISSIONS, PAGE_PERMISSIONS } from '../app.permissions';
import {
  PfApiPendingBannerComponent,
  PfBadgeComponent,
  PfButtonComponent,
  PfModalComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfSearchBarComponent,
  PfSelectComponent,
  PfSpinnerComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
} from '../shared/components';
import { Gateway, PageChangeEvent, SelectOption } from '../shared/models';
import { ApiService, SimpleAccessService, ToasterService, UserService } from '../shared/services';
import {
  ACQUIRER_ONBOARDING_DOC,
  ACQUIRER_PAGE_SIZE,
  ACQUIRER_STATUS_OPTIONS,
  AcquirerConfigService,
  AcquirerFilters,
  AcquirerRow,
  AcquirerStatus,
} from './acquirer-config.service';
import { CreateAcquirerComponent } from './components/create-acquirer/create-acquirer.component';
import { CredentialFieldsComponent } from './components/credential-fields/credential-fields.component';
import { EditAcquirerComponent } from './components/edit-acquirer/edit-acquirer.component';
import { apiErrorMessage, isApiPending, paginateRows } from '../shared/utils';
import { AcquirerListExtras, AcquirerModalMode } from './acquirer-config.models';

/** Delay before the modal closes after a save, so the success toast is seen first. */
const CLOSE_AFTER_SAVE_MS = 500;

/**
 * Acquirer Management: every acquirer the API registers, filtered and paginated in the
 * browser (the API returns them all at once). A row opens the Edit Acquirer modal. Acquirers
 * that process payments are onboarded in the API's code; Create acquirer adds a credentials-only
 * acquirer (`POST /gateways`, CreateAcquirerComponent) and then opens its Credential fields.
 */
@Component({
  selector: 'app-acquirer-config',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    CreateAcquirerComponent,
    CredentialFieldsComponent,
    EditAcquirerComponent,
    PfApiPendingBannerComponent,
    PfBadgeComponent,
    PfButtonComponent,
    PfModalComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfSearchBarComponent,
    PfSelectComponent,
    PfSpinnerComponent,
    PfTableCellDirective,
    PfTableComponent,
  ],
  templateUrl: './acquirer-config.component.html',
  styleUrls: ['./acquirer-config.component.scss'],
})
export class AcquirerConfigComponent implements OnInit {
  private readonly service = inject(AcquirerConfigService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly userService = inject(UserService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly canEdit = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.acquirerConfig, 'Edit'),
  );
  protected readonly canViewPerformance = computed(() =>
    this.userService.canViewPage(PAGE_PERMISSIONS.gatewayPerformance),
  );
  protected readonly onboardingDoc = ACQUIRER_ONBOARDING_DOC;
  protected readonly onboardingNote =
    `Acquirers that process payments are onboarded in code. See ${ACQUIRER_ONBOARDING_DOC}. ` +
    "Create acquirer adds a credentials-only acquirer: it stores merchants' credentials and cannot process payments.";

  protected readonly loading = signal(false);
  protected readonly loadError = signal<string | null>(null);
  protected readonly gateways = signal<Gateway[]>([]);
  /** The list request in flight; a newer load (refresh, retry, after a save) cancels it. */
  private listRequest: Subscription | null = null;

  // ── Filters (client-side) ───────────────────────────────────────────────
  protected readonly statusOptions: SelectOption<AcquirerStatus>[] = ACQUIRER_STATUS_OPTIONS;
  protected readonly filters = new FormGroup({
    status: new FormControl<AcquirerStatus | null>(null),
    code: new FormControl('', { nonNullable: true }),
    name: new FormControl('', { nonNullable: true }),
  });
  private readonly filterState = signal<AcquirerFilters>({ status: null, code: '', name: '' });
  private readonly page = signal(1);

  private readonly allRows = computed(() =>
    this.service.toRows(this.gateways(), this.extras()),
  );
  private readonly filteredRows = computed(() =>
    this.service.filterRows(this.allRows(), this.filterState()),
  );
  private readonly pageData = computed(() =>
    paginateRows(this.filteredRows(), this.page(), ACQUIRER_PAGE_SIZE),
  );
  protected readonly rows = computed(() => this.pageData().rows);
  /** Hint under the list's empty state: the filters, a failed load or how acquirers are added. */
  protected readonly emptyHint = computed(() => {
    const { status, code, name } = this.filterState();
    if (status || code.trim().length > 0 || name.trim().length > 0) {
      return 'Change or reset the filters to see more.';
    }
    if (this.loadError()) {
      return 'Use Retry above to load the list again.';
    }
    return `Acquirers that process payments are onboarded in code. See ${this.onboardingDoc}.`;
  });
  protected readonly pagination = computed(() =>
    !this.loading() && this.filteredRows().length > 0 ? this.pageData().pagination : null,
  );

  /** Integration type and saved status per code (planned `base/filter`, model `acquirer`). */
  private readonly extras = signal<Record<string, AcquirerListExtras>>({});
  protected readonly typesPending = signal(false);

  protected readonly columns = computed<PfTableColumn<AcquirerRow>[]>(() => {
    const extras = this.extras();
    return [
      { key: 'code', label: 'Code', type: 'code' },
      { key: 'name', label: 'Name' },
      {
        key: 'type',
        label: 'Type',
        hideOn: 'tablet',
        format: (row: AcquirerRow) => extras[row.code]?.type ?? '-',
      },
      { key: 'baseCurrency', label: 'Base currency', hideOn: 'mobile' },
      { key: 'priority', label: 'Priority', type: 'number', align: 'right', hideOn: 'tablet' },
      { key: 'status', label: 'Status', type: 'badge', badgeDomain: 'merchant' },
      ...(this.canEdit() ? [{ key: 'fields', label: 'Credentials' }] : []),
      { key: 'actions', label: '', type: 'action', align: 'right' },
    ];
  });
  protected readonly actions = computed<PfTableAction<AcquirerRow>[]>(() => [
    this.canEdit()
      ? { id: 'open', label: 'Edit', icon: 'edit' }
      : { id: 'open', label: 'View', icon: 'eye' },
  ]);

  // ── Edit modal ──────────────────────────────────────────────────────────
  protected readonly fieldEditor = signal<AcquirerRow | null>(null);
  /** The Create acquirer dialog (a credentials-only acquirer) is open. */
  protected readonly creating = signal(false);
  protected readonly modalOpen = signal(false);
  protected readonly modalMode = signal<AcquirerModalMode>('edit');
  /** Blank acquirer the Create Acquirer form starts from. */
  private readonly draft = signal<Gateway | null>(null);
  protected readonly modalBusy = signal(false);
  private readonly selectedCode = signal<string | null>(null);
  protected readonly selected = computed(() =>
    this.modalMode() === 'create'
      ? this.draft()
      : (this.gateways().find((gateway) => gateway.code === this.selectedCode()) ?? null),
  );
  protected readonly modalTitle = computed(() =>
    this.modalMode() === 'create'
      ? 'Create acquirer'
      : this.canEdit()
        ? 'Edit acquirer'
        : 'View acquirer',
  );
  private closeTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Set by a save: the list is reloaded once the modal has closed, so the open form never gets
   * a new [gateway] (or none, if the reload fails) while it shows its success state.
   */
  private reloadOnClose = false;

  constructor() {
    this.filters.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      const { status, code, name } = this.filters.getRawValue();
      this.filterState.set({ status, code, name });
      this.page.set(1);
    });
    this.destroyRef.onDestroy(() => {
      this.clearCloseTimer();
      this.listRequest?.unsubscribe();
    });
  }

  ngOnInit(): void {
    this.load();
    this.loadTypes();
  }

  /**
   * Type and InActive status: quiet planned call; while it is not served the Type
   * column shows "-" and Status follows `enabled`.
   */
  protected loadTypes(): void {
    this.service.listExtras().subscribe({
      next: (extras) => {
        this.typesPending.set(false);
        this.extras.set(extras);
      },
      error: (error: unknown) => {
        if (isApiPending(error)) {
          this.typesPending.set(true);
          return;
        }
        this.toaster.error(apiErrorMessage(error));
      },
    });
  }

  /** Create acquirer: the dialog of a credentials-only acquirer (code, name, description). */
  protected openCreate(): void {
    this.creating.set(true);
  }

  /** Created: show it in the list and continue with its credential fields. */
  protected onAcquirerCreated(gateway: Gateway): void {
    this.creating.set(false);
    this.gateways.update((gateways) => [...gateways.filter((item) => item.code !== gateway.code), gateway]);
    this.load();
    this.fieldEditor.set(this.service.toRows([gateway], this.extras())[0] ?? null);
  }

  protected load(): void {
    this.listRequest?.unsubscribe();
    this.loading.set(true);
    this.loadError.set(null);
    this.listRequest = this.service
      .list(true)
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (gateways) => this.gateways.set(gateways),
        error: (error: unknown) => {
          this.gateways.set([]);
          this.loadError.set(ApiService.toApiError(error).message);
        },
      });
  }

  protected resetFilters(): void {
    this.filters.reset({ status: null, code: '', name: '' });
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
  }

  protected onAction(event: PfTableActionEvent<AcquirerRow>): void {
    this.open(event.row);
  }

  protected open(row: AcquirerRow): void {
    this.clearCloseTimer();
    this.selectedCode.set(row.code);
    this.draft.set(null);
    this.modalMode.set(this.canEdit() ? 'edit' : 'view');
    this.modalOpen.set(true);
  }

  protected onModalClosed(): void {
    this.clearCloseTimer();
    this.selectedCode.set(null);
    this.draft.set(null);
    this.modalMode.set('edit');
    if (this.reloadOnClose) {
      this.reloadOnClose = false;
      this.load();
    }
  }

  /** Created: refresh the list (and its types) and close the modal after the success toast. */
  protected onCreated(): void {
    this.load();
    this.loadTypes();
    this.clearCloseTimer();
    this.closeTimer = setTimeout(() => {
      this.closeTimer = null;
      this.modalOpen.set(false);
      this.onModalClosed();
    }, CLOSE_AFTER_SAVE_MS);
  }

  /**
   * Saved: show the saved acquirer in its row now, close the modal shortly after the success
   * toast and reload the list once it is closed (also when the user closes it first).
   */
  protected onSaved(gateway: Gateway): void {
    this.replace(gateway);
    this.reloadOnClose = true;
    this.clearCloseTimer();
    this.closeTimer = setTimeout(() => {
      this.closeTimer = null;
      this.modalOpen.set(false);
      this.onModalClosed();
    }, CLOSE_AFTER_SAVE_MS);
  }

  /** Health check or circuit reset from the Performance tab. */
  protected onChanged(gateway: Gateway): void {
    this.replace(gateway);
  }

  private replace(gateway: Gateway): void {
    this.gateways.update((gateways) =>
      gateways.map((item) => (item.code === gateway.code ? gateway : item)),
    );
  }

  private clearCloseTimer(): void {
    if (this.closeTimer !== null) {
      clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
  }
}
