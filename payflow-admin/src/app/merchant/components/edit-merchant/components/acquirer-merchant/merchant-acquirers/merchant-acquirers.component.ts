import { Component, DestroyRef, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ReactiveFormsModule } from '@angular/forms';
import { merge } from 'rxjs';
import { finalize } from 'rxjs/operators';

import {
  PfBadgeComponent,
  PfButtonComponent,
  PfCardComponent,
  PfCopyButtonComponent,
  PfEmptyStateComponent,
  PfInputComponent,
  PfModalComponent,
  PfNotificationBannerComponent,
  PfSelectComponent,
  PfSwitchComponent,
  PfTab,
  PfTabsComponent,
  PfValidationMessageComponent,
} from '../../../../../../shared/components';
import {
  GatewayCredentialField,
  Merchant,
  MerchantAcquirer,
  MerchantAcquirers,
  SelectOption,
} from '../../../../../../shared/models';
import { DatePipe } from '../../../../../../shared/pipes';
import { ApiService, DialogService, ToasterService } from '../../../../../../shared/services';
import { revealErrors } from '../../../../../../shared/utils';
import {
  ACQUIRER_MESSAGES,
  AcquirerRowForm,
  AcquirerRowValue,
  AcquirersPage,
  CREDENTIAL_MAX_LENGTH,
  MAX_ACQUIRERS,
  MAX_SESSION_TIMEOUT,
  MerchantAcquirersService,
  TITLE_MAX_LENGTH,
} from './merchant-acquirers.service';

/**
 * ACQUIRERS > Acquirers: the merchant's acquirer entries (title, acquirer, priority, status,
 * credentials, session timeout, refund permission) and the payments switch. The whole list is
 * saved at once with `PUT /merchants/:id/acquirers`; routing uses the active entries with
 * verified credentials, in priority order.
 */
@Component({
  selector: 'app-merchant-acquirers',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    DatePipe,
    PfBadgeComponent,
    PfButtonComponent,
    PfCardComponent,
    PfCopyButtonComponent,
    PfEmptyStateComponent,
    PfInputComponent,
    PfModalComponent,
    PfNotificationBannerComponent,
    PfSelectComponent,
    PfSwitchComponent,
    PfTabsComponent,
    PfValidationMessageComponent,
  ],
  templateUrl: './merchant-acquirers.component.html',
  styleUrls: ['./merchant-acquirers.component.scss'],
})
export class MerchantAcquirersComponent implements OnInit {
  private readonly service = inject(MerchantAcquirersService);
  private readonly dialog = inject(DialogService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  readonly merchant = input.required<Merchant>();
  readonly readOnly = input<boolean>(false);
  /** The merchant with `settings.paymentsEnabled` as saved. */
  readonly changed = output<Merchant>();

  protected readonly titleMaxLength = TITLE_MAX_LENGTH;
  protected readonly credentialMaxLength = CREDENTIAL_MAX_LENGTH;
  protected readonly maxSessionTimeout = MAX_SESSION_TIMEOUT;
  protected readonly emptyHint = 'Select "Add acquirer" to add one.';

  protected readonly loading = signal(false);
  protected readonly loadError = signal<string | null>(null);
  protected readonly saving = signal(false);
  /** Why the last save was refused (or what blocks it); shown in the card and the dialog. */
  protected readonly saveError = signal<string | null>(null);

  protected readonly form = this.service.createForm();
  protected readonly rows = this.form.controls.acquirers;
  private readonly page = signal<AcquirersPage | null>(null);
  /** Raw form values, refreshed on every change (drives the checks and the options). */
  protected readonly values = signal<AcquirerRowValue[]>([]);
  protected readonly paymentsEnabled = signal(true);

  protected readonly duplicates = computed(() => this.service.duplicatePriorities(this.values()));
  protected readonly duplicateMessage = computed(() =>
    this.service.duplicateMessage(this.duplicates()),
  );
  protected readonly canAdd = computed(() => {
    const page = this.page();
    return (
      !!page &&
      this.values().length < MAX_ACQUIRERS &&
      this.service.unusedIntegrations(page.integrations, this.values()).length > 0
    );
  });

  // Credentials dialog
  protected readonly credentialTabs: PfTab[] = [
    { id: 'credentials', label: 'Credentials' },
    { id: 'permissions', label: 'Permissions' },
  ];
  protected readonly credentialTab = signal<string>('credentials');
  protected readonly credentialsOpen = signal(false);
  protected readonly editing = signal<AcquirerRowForm | null>(null);
  protected readonly editingFields = signal<GatewayCredentialField[]>([]);
  protected readonly editingStored = signal<MerchantAcquirer | undefined>(undefined);
  protected readonly editingName = signal('');
  private snapshot: AcquirerRowValue | null = null;

  ngOnInit(): void {
    merge(this.form.valueChanges, this.form.statusChanges)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.refreshState());
    this.load();
  }

  protected load(): void {
    this.loading.set(true);
    this.loadError.set(null);
    this.service
      .load(this.merchant().id)
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (page) => this.apply(page),
        error: (error: unknown) => this.loadError.set(ApiService.toApiError(error).message),
      });
  }

  // ── Rows ──────────────────────────────────────────────────────────────────

  protected optionsOf(index: number): SelectOption<string>[] {
    const page = this.page();
    return page ? this.service.acquirerOptions(page, this.values(), index) : [];
  }

  protected storedOf(row: AcquirerRowForm): MerchantAcquirer | undefined {
    const page = this.page();
    return page ? this.service.storedOf(row.controls.gatewayCode.value, page.data) : undefined;
  }

  /** What is wrong with the row's credentials or session timeout (fixed in the dialog). */
  protected problemOf(row: AcquirerRowForm): string {
    const page = this.page();
    return page
      ? this.service.dialogProblem(row, this.service.fieldsOf(row.controls.gatewayCode.value, page))
      : '';
  }

  protected onAcquirerChosen(row: AcquirerRowForm): void {
    const page = this.page();
    if (page) {
      this.service.onAcquirerChosen(row, page);
    }
  }

  protected add(): void {
    const page = this.page();
    if (!page || !this.canAdd()) {
      return;
    }
    this.rows.push(this.service.newRow(page, this.values()));
    this.form.markAsDirty();
  }

  protected async remove(index: number): Promise<void> {
    const confirmed = await this.dialog.confirm({
      title: 'Remove acquirer',
      message:
        'Are you sure you want to remove this acquirer? It is deleted, with its credentials, when you save.',
      confirmLabel: 'Remove',
      tone: 'warning',
    });
    if (!confirmed) {
      return;
    }
    this.rows.removeAt(index);
    this.form.markAsDirty();
  }

  // ── Credentials dialog ────────────────────────────────────────────────────

  /** The dialog edits the row itself; Cancel puts the row back as it was. */
  protected openCredentials(row: AcquirerRowForm): void {
    const page = this.page();
    if (!page) {
      return;
    }
    const code = row.controls.gatewayCode.value;
    this.snapshot = row.getRawValue();
    this.editingFields.set(this.service.fieldsOf(code, page));
    this.editingStored.set(this.service.storedOf(code, page.data));
    this.editingName.set(code ? this.service.acquirerName(code, page) : '');
    this.credentialTab.set('credentials');
    this.editing.set(row);
    this.credentialsOpen.set(true);
  }

  protected fieldsNeedSetup(): boolean {
    const code = this.editing()?.controls.gatewayCode.value;
    return this.page()?.integrations.some((item) => item.code === code && item.usesMerchantCredentials) ?? false;
  }

  protected placeholderOf(field: GatewayCredentialField): string {
    return this.service.placeholderOf(field, this.editingStored());
  }

  protected hintOf(field: GatewayCredentialField): string {
    return this.service.hintOf(field, this.editingStored());
  }

  protected cancelCredentials(): void {
    const row = this.editing();
    if (row && this.snapshot && !this.readOnly()) {
      row.patchValue(this.snapshot);
      // A refusal of the values just put back no longer applies.
      this.saveError.set(null);
    }
    this.closeCredentials();
  }

  /** As in the reference: the dialog's values go into the row and the whole list is saved. */
  protected applyCredentials(): void {
    const row = this.editing();
    if (!row || this.readOnly()) {
      return;
    }
    if (row.controls.credentials.invalid || row.controls.sessionTimeout.invalid) {
      revealErrors(row);
      if (row.controls.sessionTimeout.invalid) {
        this.credentialTab.set('credentials');
      }
      return;
    }
    this.save();
  }

  protected onCredentialsClosed(): void {
    // Closed with Escape or the close button: same as Cancel.
    if (this.editing()) {
      this.cancelCredentials();
    }
  }

  // ── Save ──────────────────────────────────────────────────────────────────

  protected save(): void {
    const page = this.page();
    // Enter in the credentials form while a save is on its way must not send a second PUT.
    if (!page || this.readOnly() || this.saving()) {
      return;
    }
    if (this.duplicates().length) {
      // Shown under the rows; Save stays disabled until the priorities are unique.
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      this.saveError.set(ACQUIRER_MESSAGES.fixBeforeSave);
      return;
    }
    this.saveError.set(null);
    this.saving.set(true);
    this.service
      .save(this.merchant().id, this.service.buildBody(this.form, page))
      .pipe(finalize(() => this.saving.set(false)))
      .subscribe({
        next: (data) => {
          this.toaster.success(ACQUIRER_MESSAGES.saved);
          this.closeCredentials();
          this.apply({ data, integrations: page.integrations });
          this.emitChanged(data);
        },
        error: (error: unknown) =>
          this.saveError.set(
            this.service.saveErrorMessage(this.form, ApiService.toApiError(error)),
          ),
      });
  }

  private apply(page: AcquirersPage): void {
    this.page.set(page);
    this.service.fillForm(this.form, page);
    if (this.readOnly()) {
      this.form.disable({ emitEvent: false });
    } else {
      this.form.enable({ emitEvent: false });
    }
    this.saveError.set(null);
    this.refreshState();
  }

  private emitChanged(data: MerchantAcquirers): void {
    const merchant = this.merchant();
    if (merchant.settings) {
      this.changed.emit({
        ...merchant,
        settings: { ...merchant.settings, paymentsEnabled: data.paymentsEnabled },
      });
    }
  }

  private closeCredentials(): void {
    this.editing.set(null);
    this.snapshot = null;
    this.credentialsOpen.set(false);
  }

  private refreshState(): void {
    const value = this.form.getRawValue();
    this.values.set(value.acquirers);
    this.paymentsEnabled.set(value.paymentsEnabled);
  }
}
