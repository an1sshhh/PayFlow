import { Component, effect, inject, model, output, signal, untracked } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { finalize } from 'rxjs/operators';

import {
  PfButtonComponent,
  PfDrawerComponent,
  PfFieldGroupComponent,
  PfInputComponent,
  PfNotificationBannerComponent,
} from '../../shared/components';
import { CreateMerchantResult, Merchant, PASSWORD_HINT, PASSWORD_PATTERN } from '../../shared/models';
import { ApiService, ToasterService } from '../../shared/services';
import { applyServerIssues, revealErrors } from '../../shared/utils';
import { MerchantService } from '../merchant.service';
import { SecretRevealComponent } from '../secret-reveal/secret-reveal.component';

/** "New merchant" drawer (admin): the merchant, its default settings and its first user; then the one-time secret. */
@Component({
  selector: 'app-merchant-form',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfDrawerComponent,
    PfFieldGroupComponent,
    PfInputComponent,
    PfNotificationBannerComponent,
    SecretRevealComponent,
  ],
  templateUrl: './merchant-form.component.html',
  styleUrls: ['./merchant-form.component.scss'],
})
export class MerchantFormComponent {
  private readonly service = inject(MerchantService);
  private readonly toaster = inject(ToasterService);

  readonly open = model<boolean>(false);
  readonly created = output<Merchant>();

  protected readonly formId = 'merchant-create-form';
  protected readonly passwordHint = PASSWORD_HINT;
  protected readonly saving = signal(false);
  protected readonly formError = signal<string | null>(null);
  /** The create response, kept only while the secret is on screen; cleared when the drawer closes. */
  protected readonly result = signal<CreateMerchantResult | null>(null);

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
    website: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(300)] }),
    businessType: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(80)] }),
    firstUserName: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(120)],
    }),
    firstUserEmail: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.email],
    }),
    firstUserPassword: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(PASSWORD_PATTERN)],
    }),
  });

  constructor() {
    effect(() => {
      const open = this.open();
      untracked(() => {
        if (open) {
          this.form.reset();
          this.result.set(null);
          this.formError.set(null);
          return;
        }
        // Closing (button, backdrop, Escape) drops the secret and hands the merchant over.
        const created = this.result();
        if (created) {
          this.result.set(null);
          this.created.emit(created.merchant);
        }
      });
    });
  }

  protected submit(): void {
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    this.saving.set(true);
    this.formError.set(null);
    this.service
      .createMerchant(this.form.getRawValue())
      .pipe(finalize(() => this.saving.set(false)))
      .subscribe({
        next: (created) => {
          this.toaster.success('Merchant created');
          this.result.set(created);
        },
        error: (error: unknown) => {
          const apiError = ApiService.toApiError(error);
          // Map the nested firstUser fields onto the flat form.
          const issues = apiError.issues.map((issue) => ({
            ...issue,
            path: issue.path.startsWith('firstUser.')
              ? `firstUser${issue.path.charAt(10).toUpperCase()}${issue.path.slice(11)}`
              : issue.path,
          }));
          const unmatched = applyServerIssues(this.form, issues);
          if (apiError.code === 'EMAIL_ALREADY_EXISTS') {
            this.form.controls.firstUserEmail.setErrors({ server: apiError.message });
          } else if (!apiError.isValidation || unmatched.length) {
            this.formError.set(apiError.message);
          }
        },
      });
  }
}
