import { Component, DestroyRef, OnInit, computed, inject, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subscription, finalize } from 'rxjs';

import { MENU_PERMISSIONS } from '../app.permissions';
import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfModalComponent,
  PfPageHeaderComponent,
  PfTableActionEvent,
  PfTableComponent,
} from '../shared/components';
import { PageChangeEvent, Pagination } from '../shared/models';
import { SimpleAccessService } from '../shared/services/simple-access.service';
import { ToasterService } from '../shared/services/toaster.service';
import { apiErrorMessage, isApiPending } from '../shared/utils';
import { AddKycConfigComponent, KYC_RULE_FORM_ID } from './add-kyc-config/add-kyc-config.component';
import { BusinessType, KycRuleRecord, KycRuleRow } from './kyc-configuration.models';
import {
  KYC_COLUMNS,
  KYC_PAGE_SIZE,
  KYC_PAGE_SIZE_OPTIONS,
  KycConfigurationService,
  kycActions,
  toKycRow,
} from './kyc-configuration.service';

/**
 * Configurations > KYC Configuration: per business type, the documents a merchant uploads
 * (document type, name, description, mandatory). Add and edit open in a modal.
 */
@Component({
  selector: 'app-kyc-configuration',
  standalone: true,
  imports: [
    AddKycConfigComponent,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfModalComponent,
    PfPageHeaderComponent,
    PfTableComponent,
  ],
  templateUrl: './kyc-configuration.component.html',
  styleUrls: ['./kyc-configuration.component.scss'],
})
export class KycConfigurationComponent implements OnInit {
  private readonly service = inject(KycConfigurationService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly canEdit = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.kycConfig, 'Edit'),
  );
  protected readonly actions = computed(() => kycActions(this.canEdit()));

  protected readonly columns = KYC_COLUMNS;
  protected readonly pageSizeOptions = KYC_PAGE_SIZE_OPTIONS;

  protected readonly loading = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly businessTypes = signal<BusinessType[]>([]);
  protected readonly businessTypesLoading = signal(false);
  private readonly businessTypeNames = computed(
    () => new Map(this.businessTypes().map((type) => [type._id, type.name])),
  );
  /** The last page as loaded, mapped again once the business type names arrive. */
  private lastRecords: KycRuleRecord[] = [];
  protected readonly rows = signal<KycRuleRow[]>([]);
  protected readonly total = signal(0);
  protected readonly page = signal(1);
  protected readonly limit = signal(KYC_PAGE_SIZE);
  protected readonly pagination = computed<Pagination | null>(() =>
    this.rows().length
      ? {
          currentPage: this.page(),
          limit: this.limit(),
          totalItems: this.total(),
          totalPages: Math.max(1, Math.ceil(this.total() / this.limit())),
        }
      : null,
  );

  protected readonly modalOpen = signal(false);
  /** Id of the rule in the modal; null = a new rule. */
  protected readonly editId = signal<string | null>(null);
  /** The form in the modal; its footer buttons submit it and follow its loading / saving state. */
  private readonly ruleForm = viewChild(AddKycConfigComponent);
  protected readonly ruleFormId = KYC_RULE_FORM_ID;
  protected readonly ruleSaving = computed(() => this.ruleForm()?.saving() ?? false);
  protected readonly ruleLoading = computed(() => this.ruleForm()?.loading() ?? false);
  protected readonly modalTitle = computed(() => {
    if (!this.editId()) {
      return 'Add KYC rule';
    }
    return this.canEdit() ? 'Edit KYC rule' : 'View KYC rule';
  });

  private listSubscription: Subscription | null = null;

  ngOnInit(): void {
    this.loadBusinessTypes();
    this.loadRules();
  }

  /** A newer load (refresh, paging) cancels the one in flight, so only the latest answer shows. */
  protected loadRules(): void {
    this.listSubscription?.unsubscribe();
    this.loading.set(true);
    this.listSubscription = this.service
      .listRules(this.page(), this.limit())
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (page) => {
          this.apiPending.set(false);
          const names = this.businessTypeNames();
          this.rows.set(page.items.map((record) => toKycRow(record, names)));
          this.lastRecords = page.items;
          this.total.set(page.total);
        },
        error: (error: unknown) => {
          this.rows.set([]);
          this.total.set(0);
          this.handleError(error);
        },
      });
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
    this.loadRules();
  }

  protected addRule(): void {
    this.editId.set(null);
    this.modalOpen.set(true);
  }

  protected onAction(event: PfTableActionEvent<KycRuleRow>): void {
    this.editId.set(event.row.id);
    this.modalOpen.set(true);
  }

  protected onSaved(message: string): void {
    this.toaster.success(message);
    this.closeModal();
    this.loadRules();
  }

  protected closeModal(): void {
    this.modalOpen.set(false);
    this.editId.set(null);
  }

  private loadBusinessTypes(): void {
    this.businessTypesLoading.set(true);
    this.service
      .listBusinessTypes()
      .pipe(
        finalize(() => this.businessTypesLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (types) => {
          this.businessTypes.set(types);
          // Names may arrive after the rules: map the rows again.
          const names = this.businessTypeNames();
          this.rows.set(this.lastRecords.map((record) => toKycRow(record, names)));
        },
        error: (error: unknown) => this.handleError(error),
      });
  }

  private handleError(error: unknown): void {
    if (isApiPending(error)) {
      this.apiPending.set(true);
      return;
    }
    this.toaster.error(apiErrorMessage(error));
  }
}
