import {
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ReactiveFormsModule } from '@angular/forms';
import { Observable, of } from 'rxjs';
import { catchError, finalize, map, startWith, switchMap } from 'rxjs/operators';

import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfNotificationBannerComponent,
  PfTab,
  PfTabsComponent,
} from '../../../shared/components';
import {
  ApiResponse,
  Gateway,
  GatewayIntegration,
  GatewayServicesResponse,
  PAYMENT_METHODS,
  ReplaceGatewayStatusMappingRequest,
  SelectOption,
  StatusCodeOption,
  UpdateGatewayServicesRequest,
} from '../../../shared/models';
import { ApiService, ToasterService } from '../../../shared/services';
import {
  apiErrorMessage,
  applyServerIssues,
  isApiPending,
  revealErrors,
} from '../../../shared/utils';
import {
  AcquirerCurrency,
  AcquirerIntegrationOption,
  AcquirerModalMode,
  AcquirerProfileResponse,
  AcquirerStatusMapping,
} from '../../acquirer-config.models';
import { AcquirerConfigService } from '../../acquirer-config.service';
import { BasicInformationComponent } from '../basic-information/basic-information.component';
import { MopSettingsComponent } from '../mop-settings/mop-settings.component';
import { OtherComponent } from '../other/other.component';
import { PerformanceComponent } from '../performance/performance.component';
import { ServicesMappingComponent } from '../services-mapping/services-mapping.component';
import { StatusCodingMappingComponent } from '../status-coding-mapping/status-coding-mapping.component';
import { TdrComponent } from '../tdr/tdr.component';
import { FORM_ERROR_TABS, createAcquirerForm, syncFeeControls } from './acquirer-form';
import {
  PROFILE_ERROR_TABS,
  createAcquirerProfileForm,
  createStatusMappingGroup,
} from './acquirer-profile-form';

type AcquirerTab =
  'basic' | 'services' | 'mop' | 'tdr' | 'other' | 'status' | 'performance';

const STATUS_MAPPING_ERROR =
  'Status Code Mapping validation failed: Status Code and Acquirer Code are mandatory, and each Acquirer Code must be unique';

const PENDING_EDIT_MESSAGE =
  'Pay type, integration type, base currency and downtime count are ready, but the PayFlow API does not serve them yet. Basic information, services, services mapping, MOP settings, TDR fees, amount limits and the status code mapping still save.';

const SERVICES_LOAD_ERROR = 'Failed to load the services of this acquirer.';
const PENDING_CREATE_MESSAGE =
  'Creating an acquirer is ready, but the PayFlow API does not serve it yet. Until then acquirers are onboarded in code.';

/**
 * Body of the Create / Edit / View Acquirer modal: the tabs and the Save button. Created each
 * time the modal opens (the list renders it inside `@if`), so the forms always start from the
 * acquirer as loaded. Without write access every field is read-only and Save is not shown.
 *
 * Two forms: the PayFlow gateway form (`PATCH gateways/:code`, Basic Information, TDR and
 * amount limits) and the reference-panel profile form (planned endpoints, see
 * acquirer-config.models.ts). The profile only saves once its endpoints answer.
 *
 * The profile form's `statusMapping` rows are loaded and saved on their own
 * (`gateways/:code/status-mapping`), whatever the planned endpoints answer: an existing
 * acquirer's mapping is saved after the PATCH, and only when it changed.
 *
 * Likewise an existing acquirer's services (the Basic Information switches, the banks and
 * wallets of Services Mapping and their codes in MOP Settings) are loaded from and saved to
 * `gateways/:code/services`: after the PATCH, only the services that changed (partial body).
 * They are no longer part of the planned profile body, so no save can wipe another's data.
 */
@Component({
  selector: 'app-edit-acquirer',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    BasicInformationComponent,
    MopSettingsComponent,
    OtherComponent,
    PerformanceComponent,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfNotificationBannerComponent,
    PfTabsComponent,
    ServicesMappingComponent,
    StatusCodingMappingComponent,
    TdrComponent,
  ],
  templateUrl: './edit-acquirer.component.html',
  styleUrls: ['./edit-acquirer.component.scss'],
})
export class EditAcquirerComponent implements OnInit {
  private readonly service = inject(AcquirerConfigService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  readonly gateway = input.required<Gateway>();
  readonly canWrite = input<boolean>(false);
  /** Shows the Performance tab (API entry Gateways / Performance). */
  readonly canViewPerformance = input<boolean>(false);
  /** `create` starts from a blank acquirer (Create Acquirer button of the list). */
  readonly mode = input<AcquirerModalMode>('edit');

  /** The saved acquirer (the list refreshes and closes the modal). */
  readonly saved = output<Gateway>();
  /** A new acquirer was created (the list refreshes and closes the modal). */
  readonly created = output<void>();
  /** The acquirer after a health check or circuit reset (the form keeps its edits). */
  readonly changed = output<Gateway>();
  /** True while the PATCH runs, so the modal cannot be closed. */
  readonly busy = output<boolean>();

  protected readonly form = createAcquirerForm();
  protected readonly profile = createAcquirerProfileForm();
  protected readonly saving = signal(false);
  protected readonly formError = signal<string | null>(null);
  protected readonly activeTab = signal<AcquirerTab>('basic');

  // ── Reference-panel settings ────────────────────────────────────────────
  protected readonly profileLoading = signal(false);
  protected readonly profilePending = signal(false);
  /** True once every planned endpoint answered, so the profile may be saved. */
  private readonly profileReady = signal(false);
  private loadedProfile: AcquirerProfileResponse | null = null;
  private readonly payinTypes = signal<AcquirerIntegrationOption[]>([]);
  private readonly payoutTypes = signal<AcquirerIntegrationOption[]>([]);
  private readonly currencies = signal<AcquirerCurrency[]>([]);

  // ── Status Coding Mapping (served) ──────────────────────────────────────
  protected readonly mappingLoading = signal(false);
  protected readonly mappingError = signal<string | null>(null);
  /** True once an existing acquirer's saved mapping was read, so it may be replaced. */
  private readonly mappingReady = signal(false);
  /** The mapping as last read or saved, to save only when it changed. */
  private savedMapping: ReplaceGatewayStatusMappingRequest = { mappings: [] };
  private readonly statusCodes = signal<StatusCodeOption[]>([]);
  private readonly integrations = signal<GatewayIntegration[]>([]);

  // ── Services (served) ───────────────────────────────────────────────────
  protected readonly servicesLoading = signal(false);
  protected readonly servicesError = signal<string | null>(null);
  /** The services as last read or saved; null until read (nothing is saved before). */
  private readonly loadedServices = signal<GatewayServicesResponse | null>(null);
  /** True while the profile form is filled from the API (its change handlers stay quiet). */
  private filling = false;

  protected readonly isCreate = computed(() => this.mode() === 'create');
  protected readonly pendingMessage = computed(() =>
    this.isCreate() ? PENDING_CREATE_MESSAGE : PENDING_EDIT_MESSAGE,
  );

  protected readonly tabs = computed<PfTab[]>(() => [
    { id: 'basic', label: 'Basic information' },
    { id: 'services', label: 'Services mapping' },
    { id: 'mop', label: 'MOP settings' },
    { id: 'tdr', label: 'TDR settings' },
    { id: 'other', label: 'Other settings' },
    { id: 'status', label: 'Status code mapping' },
    ...(this.canViewPerformance() && !this.isCreate()
      ? [{ id: 'performance', label: 'Performance' }]
      : []),
  ]);

  private readonly value = toSignal(
    this.form.valueChanges.pipe(
      startWith(null),
      map(() => this.form.getRawValue()),
    ),
    { initialValue: this.form.getRawValue() },
  );
  private readonly profileValue = toSignal(
    this.profile.valueChanges.pipe(
      startWith(null),
      map(() => this.profile.getRawValue()),
    ),
    { initialValue: this.profile.getRawValue() },
  );

  protected readonly payType = computed(() => this.profileValue().payType);
  protected readonly selectedServices = computed(() =>
    this.service.selectedServices(this.value().services),
  );
  protected readonly serviceLabels = computed(() =>
    this.service.selectedServiceLabels(this.value().services, this.payType()),
  );
  protected readonly integrationOptions = computed<SelectOption<string>[]>(() =>
    this.service.integrationSelectOptions(
      this.payType() === 'pay_out' ? this.payoutTypes() : this.payinTypes(),
      this.payType(),
    ),
  );
  protected readonly statusCodeOptions = computed(() =>
    this.service.statusCodeSelectOptions(
      this.statusCodes(),
      this.profileValue().statusMapping.map((row) => row.code),
    ),
  );
  /** Base Currency options (`base/list`, model `currencies`), else the PayFlow currencies. */
  protected readonly baseCurrencyOptions = computed(() =>
    this.service.currencySelectOptions(this.currencies()),
  );

  /**
   * Reference panel rule: Save stays disabled until the acquirer has a code, a name and at
   * least one service of its pay type.
   */
  protected readonly canSave = computed(
    () =>
      this.value().name.trim().length > 0 &&
      this.serviceLabels().length > 0 &&
      (!this.isCreate() || this.profileValue().code.trim().length > 0) &&
      (!this.typeRequired() || !!this.profileValue().integrationType),
  );

  /** Reference rule: the integration type is required once the API lists integration types. */
  private readonly typeRequired = computed(
    () =>
      this.profileReady() &&
      (this.payType() === 'pay_out' ? this.payoutTypes() : this.payinTypes()).length > 0,
  );

  ngOnInit(): void {
    this.fill(this.gateway());
    this.form.controls.services.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((services) => {
        for (const method of PAYMENT_METHODS) {
          syncFeeControls(this.form, method, services[method] === true);
        }
      });
    this.profile.controls.payType.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((payType) => this.onPayTypeChange(payType));
    this.profile.controls.integrationType.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((type) => this.onIntegrationChange(type));
    // Only an Active acquirer routes payments: InActive and Suspended both disable it.
    this.profile.controls.status.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((status) => {
        const enabled = status === 'active';
        if (this.form.controls.enabled.value !== enabled) {
          this.form.controls.enabled.setValue(enabled);
          this.form.controls.enabled.markAsDirty();
        }
      });
    this.loadProfile();
    this.loadMapping();
    this.loadServices();
  }

  protected selectTab(tab: string): void {
    this.activeTab.set(tab as AcquirerTab);
  }

  protected onChanged(gateway: Gateway): void {
    this.changed.emit(gateway);
  }

  protected loadProfile(): void {
    const gateway = this.gateway();
    this.profileLoading.set(true);
    this.profilePending.set(false);
    this.profileReady.set(false);
    this.service
      .loadProfileBundle(this.isCreate() ? null : gateway.id)
      .pipe(
        finalize(() => this.profileLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((bundle) => {
        this.payinTypes.set(bundle.payin);
        this.payoutTypes.set(bundle.payout);
        this.currencies.set(bundle.currencies);
        this.profilePending.set(bundle.pending);
        this.profileReady.set(!bundle.pending && bundle.error === null);
        if (bundle.error) {
          this.toaster.error(bundle.error);
        }
        if (bundle.profile) {
          this.loadedProfile = bundle.profile;
          this.fillProfile(bundle.profile);
        }
      });
  }

  /** The Status Coding Mapping tab's data; independent of the planned profile endpoints. */
  protected loadMapping(): void {
    this.mappingLoading.set(true);
    this.mappingError.set(null);
    this.mappingReady.set(false);
    this.service
      .loadMappingBundle(this.isCreate() ? null : this.gateway().code)
      .pipe(
        finalize(() => this.mappingLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((bundle) => {
        this.statusCodes.set(bundle.statusCodes);
        this.integrations.set(bundle.integrations);
        this.mappingError.set(bundle.error);
        if (this.isCreate()) {
          return;
        }
        this.mappingReady.set(bundle.mappingLoaded);
        if (bundle.mappingLoaded) {
          this.fillMapping(this.service.mappingRows(bundle.mapping));
        } else {
          // Nothing to replace until the saved mapping could be read (Retry in the tab).
          this.profile.controls.statusMapping.disable({ emitEvent: false });
        }
      });
  }
  /** Switches, banks and wallets of an existing acquirer (`gateways/:code/services`). */
  protected loadServices(): void {
    if (this.isCreate()) {
      return;
    }
    this.servicesLoading.set(true);
    this.servicesError.set(null);
    this.service
      .loadServices(this.gateway().code)
      .pipe(
        finalize(() => this.servicesLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (response) => this.fillServices(response),
        error: (error: unknown) => {
          this.servicesError.set(apiErrorMessage(error, SERVICES_LOAD_ERROR));
          this.syncServiceRowState();
        },
      });
  }

  protected save(): void {
    if (!this.canWrite() || this.saving()) {
      return;
    }
    if (!this.payflowFormValid()) {
      revealErrors(this.form);
      this.showFirstError();
      this.toaster.warning('Please fill all required fields and select at least one service.');
      return;
    }
    const checkProfile = this.isCreate() || this.profileReady();
    const checkMapping = this.isCreate() || (this.mappingReady() && this.mappingChanged());
    const mappingInvalid = checkMapping && this.profile.controls.statusMapping.invalid;
    if (this.servicesRowsInvalid()) {
      for (const array of [this.profile.controls.banks, this.profile.controls.wallets]) {
        array.markAllAsTouched();
      }
      this.activeTab.set('mop');
      this.toaster.warning('Please correct the acquirer codes and descriptions in MOP Settings.');
      return;
    }
    if ((checkProfile && this.profileSectionsInvalid()) || mappingInvalid) {
      revealErrors(this.profile);
      this.showFirstProfileError(checkProfile);
      this.toaster.warning(
        mappingInvalid
          ? STATUS_MAPPING_ERROR
          : 'Please fill all required fields and select at least one service.',
      );
      return;
    }
    if (this.isCreate()) {
      this.create();
      return;
    }
    const gateway = this.gateway();
    const body = this.service.buildUpdate(this.form.getRawValue());
    this.setSaving(true);
    this.formError.set(null);
    this.service
      .update(gateway.code, body)
      .pipe(
        switchMap((response) => this.saveProfileAfter(response)),
        switchMap((response) => this.saveMappingAfter(response)),
        switchMap(({ response, mappingSaved }) =>
          this.saveServicesAfter(response).pipe(
            map((servicesSaved) => ({ response, complete: mappingSaved && servicesSaved })),
          ),
        ),
        finalize(() => this.setSaving(false)),
      )
      .subscribe({
        next: ({ response, complete }) => {
          this.form.markAsPristine();
          if (!complete) {
            // The acquirer is saved; the modal stays open on the rows the API refused.
            this.changed.emit(response.data);
            return;
          }
          this.toaster.success('Acquirer updated');
          this.profile.markAsPristine();
          this.saved.emit(response.data);
        },
        error: (error: unknown) => {
          const apiError = ApiService.toApiError(error);
          const unmatched = applyServerIssues(
            this.form,
            this.service.toFormIssues(apiError.issues),
          );
          if (apiError.issues.length) {
            this.showFirstError();
          }
          if (unmatched.length) {
            this.formError.set(
              unmatched.map((issue) => `${issue.path}: ${issue.message}`).join(' '),
            );
          }
          this.toaster.error(apiError.message || 'Failed to update acquirer');
        },
      });
  }

  /** After the PATCH: the profile, when its endpoints answer. Its failure never undoes the PATCH. */
  private saveProfileAfter(response: ApiResponse<Gateway>): Observable<ApiResponse<Gateway>> {
    if (!this.profileReady()) {
      return of(response);
    }
    const body = this.service.buildProfile(
      this.form.getRawValue(),
      this.profile.getRawValue(),
      response.data ?? this.gateway(),
      'edit',
      this.loadedProfile,
    );
    return this.service.saveProfile(body).pipe(
      map(() => response),
      catchError((error: unknown) => {
        if (isApiPending(error)) {
          this.profilePending.set(true);
          this.profileReady.set(false);
        } else {
          this.toaster.warning(apiErrorMessage(error), {
            title: 'Acquirer saved, extended settings not saved',
          });
        }
        return of(response);
      }),
    );
  }

  /**
   * After the PATCH (and the profile): the status mapping, when it was read and changed. Its
   * failure never undoes the PATCH; validation issues go onto the rows and the modal stays open.
   */
  private saveMappingAfter(
    response: ApiResponse<Gateway>,
  ): Observable<{ response: ApiResponse<Gateway>; mappingSaved: boolean }> {
    if (!this.mappingReady() || !this.mappingChanged()) {
      return of({ response, mappingSaved: true });
    }
    const code = response.data?.code ?? this.gateway().code;
    const body = this.service.toMappingRequest(this.profile.controls.statusMapping.getRawValue());
    return this.service.saveStatusMapping(code, body).pipe(
      map((mapping) => {
        this.savedMapping = this.service.toMappingRequest(this.service.mappingRows(mapping));
        return { response, mappingSaved: true };
      }),
      catchError((error: unknown) => {
        const apiError = ApiService.toApiError(error);
        const unmatched = applyServerIssues(
          this.profile,
          this.service.toMappingIssues(apiError.issues),
        );
        if (apiError.issues.length) {
          this.activeTab.set('status');
        }
        if (unmatched.length) {
          this.formError.set(unmatched.map((issue) => `${issue.path}: ${issue.message}`).join(' '));
        }
        this.toaster.warning(apiErrorMessage(error, 'Failed to save the status code mapping.'), {
          title: 'Acquirer saved, status code mapping not saved',
        });
        return of({ response, mappingSaved: false });
      }),
    );
  }

  /**
   * After the PATCH, the profile and the mapping: the services that changed since they were
   * read (`PUT gateways/:code/services`, partial). Nothing is sent before they were read. Its
   * failure never undoes the PATCH; row issues go onto MOP Settings and the modal stays open.
   */
  private saveServicesAfter(response: ApiResponse<Gateway>): Observable<boolean> {
    const loaded = this.loadedServices();
    const body = loaded ? this.servicesUpdate(loaded) : null;
    if (!loaded || !body) {
      return of(true);
    }
    const code = response.data?.code ?? this.gateway().code;
    return this.service.saveServices(code, body).pipe(
      map((saved) => {
        this.loadedServices.set(saved);
        return true;
      }),
      catchError((error: unknown) => {
        const apiError = ApiService.toApiError(error);
        const unmatched = applyServerIssues(
          this.profile,
          this.service.toServicesIssues(apiError.issues),
        );
        if (apiError.issues.length) {
          this.activeTab.set(unmatched.length === apiError.issues.length ? 'services' : 'mop');
        }
        if (unmatched.length) {
          this.formError.set(unmatched.map((issue) => `${issue.path}: ${issue.message}`).join(' '));
        }
        this.toaster.warning(apiErrorMessage(error, 'Failed to save the services.'), {
          title: 'Acquirer saved, services not saved',
        });
        return of(false);
      }),
    );
  }

  private servicesUpdate(loaded: GatewayServicesResponse): UpdateGatewayServicesRequest | null {
    return this.service.buildServicesUpdate(
      this.form.controls.services.getRawValue(),
      this.profile.controls.banks.getRawValue(),
      this.profile.controls.wallets.getRawValue(),
      loaded,
    );
  }

  /** Bank / wallet codes or descriptions that cannot be saved, when the lists would be sent. */
  private servicesRowsInvalid(): boolean {
    const loaded = this.loadedServices();
    if (this.isCreate() || !loaded || !this.servicesUpdate(loaded)) {
      return false;
    }
    return [...this.profile.controls.banks.controls, ...this.profile.controls.wallets.controls].some(
      (group) => group.controls.mopCode.invalid || group.controls.mopDesc.invalid,
    );
  }

  /** The services as read: switches (unless already changed), banks and wallets. */
  private fillServices(response: GatewayServicesResponse): void {
    this.loadedServices.set(response);
    this.service.fillServiceRows(this.profile, response);
    const switches = this.form.controls.services;
    if (switches.pristine) {
      switches.setValue(this.service.serviceSwitches(response), { emitEvent: false });
      for (const method of PAYMENT_METHODS) {
        syncFeeControls(this.form, method, switches.controls[method].value);
      }
      // Lets the signals (selected services, labels) see the switches.
      this.form.updateValueAndValidity();
      switches.markAsPristine();
    }
    this.syncServiceRowState();
    // Emits once, so the tabs see the new rows.
    this.profile.updateValueAndValidity();
  }

  /**
   * An existing acquirer's bank / wallet rows (selection, codes and their TDR fields) are
   * editable only with write access and once the services were read.
   */
  private syncServiceRowState(): void {
    if (this.isCreate()) {
      return;
    }
    const editable = this.canWrite() && this.loadedServices() !== null;
    for (const group of [...this.profile.controls.banks.controls, ...this.profile.controls.wallets.controls]) {
      if (editable) {
        group.enable({ emitEvent: false });
      } else {
        group.disable({ emitEvent: false });
      }
    }
  }

  private mappingChanged(): boolean {
    return this.service.mappingChanged(
      this.profile.controls.statusMapping.getRawValue(),
      this.savedMapping,
    );
  }

  /** The profile sections other than the status mapping (which has its own endpoint). */
  private profileSectionsInvalid(): boolean {
    return Object.entries(this.profile.controls).some(
      ([name, control]) => name !== 'statusMapping' && control.invalid,
    );
  }

  /** Rows of the Status Coding Mapping tab, as read or saved. */
  private fillMapping(rows: AcquirerStatusMapping[]): void {
    const array = this.profile.controls.statusMapping;
    array.clear({ emitEvent: false });
    for (const row of rows) {
      array.push(createStatusMappingGroup(row.code, row.aqcode, row.desc, row.trncode), {
        emitEvent: false,
      });
    }
    if (this.canWrite()) {
      array.enable({ emitEvent: false });
    } else {
      array.disable({ emitEvent: false });
    }
    // Emits once, so the tab and the option list see the new rows.
    array.updateValueAndValidity();
    array.markAsPristine();
    this.savedMapping = this.service.toMappingRequest(array.getRawValue());
  }

  private create(): void {
    const body = this.service.buildProfile(
      this.form.getRawValue(),
      this.profile.getRawValue(),
      this.gateway(),
      'create',
      this.loadedProfile,
    );
    this.setSaving(true);
    this.formError.set(null);
    this.service
      .saveProfile(body)
      .pipe(finalize(() => this.setSaving(false)))
      .subscribe({
        next: () => {
          this.toaster.success('Acquirer created');
          this.created.emit();
        },
        error: (error: unknown) => {
          if (isApiPending(error)) {
            this.profilePending.set(true);
            return;
          }
          const apiError = ApiService.toApiError(error);
          const unmatched = applyServerIssues(this.profile, apiError.issues);
          if (unmatched.length) {
            this.formError.set(
              unmatched.map((issue) => `${issue.path}: ${issue.message}`).join(' '),
            );
          }
          this.toaster.error(apiErrorMessage(error, 'An error occurred while creating acquirer'));
        },
      });
  }

  /** The PayFlow form; a Pay-Out acquirer may have payout services only. */
  private payflowFormValid(): boolean {
    if (this.payType() !== 'pay_out') {
      return this.form.valid || this.form.disabled;
    }
    const controlsValid = Object.values(this.form.controls).every(
      (control) => control.valid || control.disabled,
    );
    return controlsValid && !this.form.hasError('limits');
  }

  private fill(gateway: Gateway): void {
    const value = this.service.toForm(gateway);
    if (this.isCreate()) {
      value.services = { card: false, upi: false, netbanking: false, wallet: false };
      value.minAmount = '';
      value.maxAmount = '';
    }
    this.form.reset(value);
    for (const method of PAYMENT_METHODS) {
      syncFeeControls(this.form, method, value.services[method]);
    }
    this.fillProfile(null);
    if (!this.canWrite()) {
      this.form.disable({ emitEvent: false });
    }
    this.form.markAsPristine();
  }

  private fillProfile(response: AcquirerProfileResponse | null): void {
    this.filling = true;
    this.profile.enable({ emitEvent: false });
    this.service.fillProfile(this.profile, response, this.gateway(), this.mode());
    this.filling = false;
    if (!this.isCreate()) {
      // An existing acquirer keeps its code; PayFlow acquirers take payments in.
      this.profile.controls.code.disable({ emitEvent: false });
      this.profile.controls.payType.disable({ emitEvent: false });
    }
    if (!this.canWrite()) {
      this.profile.disable({ emitEvent: false });
    } else if (!this.isCreate() && !this.mappingReady()) {
      // The mapping is editable once its saved rows were read (loadMapping).
      this.profile.controls.statusMapping.disable({ emitEvent: false });
    }
    this.syncServiceRowState();
    this.profile.markAsPristine();
  }

  /** Reference rule: a new pay type resets the integration type, the status mapping and the services it cannot offer. */
  private onPayTypeChange(payType: string): void {
    if (this.filling) {
      return;
    }
    this.filling = true;
    this.profile.controls.integrationType.setValue(null);
    this.profile.controls.statusMapping.clear();
    if (payType === 'pay_out') {
      this.form.controls.services.patchValue({ card: false, wallet: false });
    }
    this.filling = false;
  }

  /**
   * Reference rule: picking an integration type pre-fills the status mapping with the
   * acquirer's status codes (`gateways/integrations`, by this acquirer's code). Rows already
   * typed for the same acquirer code keep their status code. When the API declares no status
   * codes for this acquirer (or the type is cleared), the rows are left as they are.
   */
  private onIntegrationChange(type: string | null): void {
    if (this.filling) {
      return;
    }
    const code = this.isCreate() ? this.profile.controls.code.value : this.gateway().code;
    const array = this.profile.controls.statusMapping;
    const integration = this.service.integrationFor(this.integrations(), code);
    if (!type || !integration?.statusCodes.length) {
      // Nothing to pre-fill (no type, no client for this code, or the integrations did not
      // load): keep the rows, so a saved mapping is never wiped by a type change.
      return;
    }
    const rows = this.service.statusMappingFor(integration, array.getRawValue());
    array.clear();
    for (const row of rows) {
      array.push(createStatusMappingGroup(row.code, row.aqcode, row.desc, row.trncode));
    }
    array.markAsDirty();
  }

  /** Opens the tab of the first invalid field so that its message is visible. */
  private showFirstError(): void {
    const controls = this.form.controls as Record<string, { invalid: boolean }>;
    const groupErrors = this.form.errors ?? {};
    let tab: string | undefined;
    if (groupErrors['noService']) {
      tab = 'basic';
    } else {
      const key = Object.keys(FORM_ERROR_TABS).find((name) => controls[name]?.invalid);
      tab = key ? FORM_ERROR_TABS[key] : groupErrors['limits'] ? 'other' : undefined;
    }
    if (tab) {
      this.activeTab.set(tab as AcquirerTab);
    }
  }

  private showFirstProfileError(includeProfile = true): void {
    const controls = this.profile.controls as Record<string, { invalid: boolean }>;
    const key = Object.keys(PROFILE_ERROR_TABS).find(
      (name) => (includeProfile || name === 'statusMapping') && controls[name]?.invalid,
    );
    if (key) {
      this.activeTab.set(PROFILE_ERROR_TABS[key] as AcquirerTab);
    }
  }

  private setSaving(saving: boolean): void {
    this.saving.set(saving);
    this.busy.emit(saving);
  }
}
