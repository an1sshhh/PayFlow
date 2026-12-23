import { Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { Observable, forkJoin, of } from 'rxjs';
import { catchError, finalize, map } from 'rxjs/operators';

import {
  BreadcrumbItem,
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfCardComponent,
  PfCopyButtonComponent,
  PfInputComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfTab,
  PfTabsComponent,
} from '../../../shared/components';
import { CreateMerchantResult, PASSWORD_HINT, PASSWORD_PATTERN } from '../../../shared/models';
import { ApiService, DialogService, ToasterService, UserService } from '../../../shared/services';
import { CreateMerchantFormValue, SecretRevealRow } from '../../merchant.models';
import { CreateMerchantTab, MerchantService, WEBSITE_PATTERN } from '../../merchant.service';
import { SecretRevealComponent } from '../secret-reveal/secret-reveal.component';
import { ShowValidationSmsComponent } from '../show-validation-sms/show-validation-sms.component';
import { MerchantConfigService } from '../../merchant-config.service';
import { plannedError } from '../../merchant.utils';
import { buildOnboardingForm, firstOnboardingFailure, onboardingPayload } from './create-merchant.models';
import { MerchantDocumentsComponent } from './merchant-documents/merchant-documents.component';
import { OnboardingDetailsComponent } from './onboarding-details/onboarding-details.component';

/**
 * Merchant Management > Create Merchant: PROFILE and CONTACT PERSON DETAILS (the first user),
 * checked tab by tab on Complete, then the one-time merchant secret.
 */
@Component({
  selector: 'app-create-merchant',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    MerchantDocumentsComponent,
    OnboardingDetailsComponent,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfCardComponent,
    PfCopyButtonComponent,
    PfInputComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfTabsComponent,
    SecretRevealComponent,
    ShowValidationSmsComponent,
  ],
  templateUrl: './create-merchant.component.html',
  styleUrls: ['./create-merchant.component.scss'],
})
export class CreateMerchantComponent {
  private readonly service = inject(MerchantService);
  private readonly dialog = inject(DialogService);
  private readonly toaster = inject(ToasterService);
  private readonly userService = inject(UserService);
  private readonly router = inject(Router);
  private readonly config = inject(MerchantConfigService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly passwordHint = PASSWORD_HINT;
  protected readonly breadcrumbs: BreadcrumbItem[] = [
    { label: 'Merchant list', link: '/merchant-route' },
    { label: 'Create merchant' },
  ];
  protected readonly tabs: PfTab[] = [
    { id: 'profile', label: 'Profile' },
    { id: 'documents', label: 'Document verification' },
    { id: 'bank', label: 'Bank account' },
    { id: 'gst', label: 'GST details' },
    { id: 'contact', label: 'Contact person' },
  ];
  protected readonly activeTab = signal<string>('profile');

  protected readonly saving = signal(false);
  protected readonly formError = signal<string | null>(null);
  protected readonly generated = signal<string | null>(null);

  protected readonly validationOpen = signal(false);
  protected readonly validationMessage = signal('');

  /** The create response, kept only while the secret dialog is open. */
  protected readonly created = signal<CreateMerchantResult | null>(null);
  protected readonly secretOpen = signal(false);
  protected readonly secretRows = signal<SecretRevealRow[]>([]);

  protected readonly form = new FormGroup({
    name: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.minLength(2), Validators.maxLength(120)],
    }),
    contactEmail: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.email],
    }),
    legalName: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(200)] }),
    website: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(300), Validators.pattern(WEBSITE_PATTERN)],
    }),
    businessType: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(80)],
    }),
    contactName: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(120)],
    }),
    contactEmailId: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.email],
    }),
    contactPassword: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(PASSWORD_PATTERN)],
    }),
  });

  /** Optional details (profile extras, bank, GST, contacts), saved after the merchant exists. */
  protected readonly onboarding = buildOnboardingForm();
  protected readonly category = signal('');
  protected readonly documentFiles = signal<Partial<Record<string, File>>>({});
  protected readonly onboardingPending = signal(false);

  constructor() {
    this.onboarding.controls.profile.controls.business_category.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((category) => this.category.set(category));
  }

  protected generatePassword(): void {
    const password = this.service.generatePassword();
    this.form.controls.contactPassword.setValue(password);
    this.form.controls.contactPassword.markAsTouched();
    this.generated.set(password);
  }

  /** Complete: validate tab by tab, confirm, then create. */
  protected async complete(): Promise<void> {
    if (this.saving()) {
      return;
    }
    const failure = this.service.firstCreateFailure(this.form);
    if (failure) {
      this.form.controls[failure.control].markAsTouched();
      this.showValidation(failure.message, failure.tab);
      return;
    }
    const extra = firstOnboardingFailure(this.onboarding);
    if (extra) {
      this.activeTab.set(extra.tab);
      this.validationMessage.set(extra.message);
      this.validationOpen.set(true);
      return;
    }
    const confirmed = await this.dialog.confirm({
      title: 'Create merchant',
      message: 'Are you sure you want to create this merchant?',
      confirmLabel: 'Create merchant',
      cancelLabel: 'Cancel',
    });
    if (!confirmed) {
      return;
    }
    this.submit();
  }

  /** Secret dialog closed: continue on the new merchant's edit page. */
  protected onSecretDone(): void {
    const result = this.created();
    this.created.set(null);
    this.secretRows.set([]);
    if (result) {
      void this.router.navigate(['/merchant-route', 'edit', result.merchant.id]);
    }
  }

  private submit(): void {
    this.saving.set(true);
    this.formError.set(null);
    this.service
      .create(this.form.getRawValue())
      .pipe(finalize(() => this.saving.set(false)))
      .subscribe({
        next: (result) => {
          this.toaster.success('Merchant created successfully.');
          this.userService.loadMerchants().subscribe();
          this.created.set(result);
          this.secretRows.set([
            { label: 'MID (X-Merchant-Id)', value: result.credentials.mid, subject: 'MID' },
            {
              label: 'Secret (X-Merchant-Secret)',
              value: result.credentials.secret,
              subject: 'secret',
            },
          ]);
          this.secretOpen.set(true);
          this.saveOnboarding(result.merchant.id);
        },
        error: (error: unknown) => this.onCreateError(error),
      });
  }

  private onCreateError(error: unknown): void {
    const apiError = ApiService.toApiError(error);
    if (apiError.code === 'EMAIL_ALREADY_EXISTS') {
      this.markServerError('contactEmailId', apiError.message);
      return;
    }
    if (apiError.status === 409) {
      this.markServerError('name', apiError.message);
      return;
    }
    let firstControl: keyof CreateMerchantFormValue | null = null;
    const unmatched: string[] = [];
    for (const issue of apiError.issues) {
      const control = this.service.createControlOf(issue.path);
      if (control) {
        this.form.controls[control].setErrors({ server: issue.message });
        this.form.controls[control].markAsTouched();
        firstControl ??= control;
      } else {
        unmatched.push(issue.message);
      }
    }
    if (firstControl) {
      this.activeTab.set(this.service.tabOfControl(firstControl));
    }
    if (!firstControl || unmatched.length) {
      this.formError.set(unmatched[0] ?? apiError.message);
    }
  }

  private markServerError(control: keyof CreateMerchantFormValue, message: string): void {
    this.form.controls[control].setErrors({ server: message });
    this.form.controls[control].markAsTouched();
    this.showValidation(message, this.service.tabOfControl(control));
  }

  private showValidation(message: string, tab: CreateMerchantTab): void {
    this.activeTab.set(tab);
    this.validationMessage.set(message);
    this.validationOpen.set(true);
  }

  /** Sends the optional details and documents; a missing endpoint shows the pending banner. */
  private saveOnboarding(merchantId: string): void {
    const payload = onboardingPayload(this.onboarding);
    const files = Object.entries(this.documentFiles()).filter(
      (entry): entry is [string, File] => entry[1] instanceof File,
    );
    if (!payload && !files.length) {
      return;
    }
    const attempt = (request: Observable<unknown>): Observable<unknown> =>
      request.pipe(
        map(() => null),
        catchError((error: unknown) => of(error)),
      );
    const requests: Observable<unknown>[] = [];
    if (payload) {
      requests.push(attempt(this.config.saveMerchant(merchantId, payload)));
    }
    for (const [documentId, file] of files) {
      const body = new FormData();
      body.append('img', file, file.name);
      requests.push(
        attempt(
          this.config.post<unknown>(
            `merchant/upload/document/${encodeURIComponent(merchantId)}/${encodeURIComponent(documentId)}`,
            body,
          ),
        ),
      );
    }
    forkJoin(requests).subscribe((errors) => {
      const failure = errors.find((error) => error !== null);
      if (failure === undefined) {
        this.toaster.success('Merchant details and documents saved.');
        return;
      }
      plannedError(failure, this.onboardingPending, this.toaster);
    });
  }
}
