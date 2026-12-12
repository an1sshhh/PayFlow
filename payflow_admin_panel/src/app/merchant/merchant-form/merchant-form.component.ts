import { Component, effect, inject, model, output, signal, untracked } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { finalize } from 'rxjs/operators';

import {
  PfButtonComponent,
  PfDrawerComponent,
  PfFieldGroupComponent,
  PfInputComponent,
  PfNotificationBannerComponent,
  PfSwitchComponent,
} from '../../shared/components';
import { Merchant, PASSWORD_HINT, PASSWORD_PATTERN } from '../../shared/models';
import { ApiService, ToasterService } from '../../shared/services';
import { applyServerIssues, revealErrors } from '../../shared/utils';
import { MerchantService } from '../merchant.service';

/** "New merchant" drawer (admin): the merchant, its default settings and optionally an owner. */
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
    PfSwitchComponent,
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
  protected readonly withOwner = signal(true);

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
    createOwner: new FormControl(true, { nonNullable: true }),
    ownerName: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(120)],
    }),
    ownerEmail: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.email],
    }),
    ownerPassword: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(PASSWORD_PATTERN)],
    }),
  });

  constructor() {
    effect(() => {
      if (this.open()) {
        untracked(() => {
          this.form.reset();
          this.setOwner(true);
          this.formError.set(null);
        });
      }
    });
  }

  protected setOwner(withOwner: boolean): void {
    this.withOwner.set(withOwner);
    const owner = [this.form.controls.ownerName, this.form.controls.ownerEmail, this.form.controls.ownerPassword];
    for (const control of owner) {
      if (withOwner) {
        control.enable();
      } else {
        control.disable();
      }
    }
  }

  protected submit(): void {
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    this.saving.set(true);
    this.formError.set(null);
    this.service
      .create(this.service.buildCreateRequest(this.form.getRawValue()))
      .pipe(finalize(() => this.saving.set(false)))
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message || 'Merchant created');
          this.open.set(false);
          this.created.emit(response.data);
        },
        error: (error: unknown) => {
          const apiError = ApiService.toApiError(error);
          // Map the nested owner fields onto the flat form.
          const issues = apiError.issues.map((issue) => ({
            ...issue,
            path: issue.path.startsWith('owner.')
              ? `owner${issue.path.charAt(6).toUpperCase()}${issue.path.slice(7)}`
              : issue.path,
          }));
          const unmatched = applyServerIssues(this.form, issues);
          if (apiError.code === 'EMAIL_ALREADY_EXISTS') {
            this.form.controls.ownerEmail.setErrors({ server: apiError.message });
          } else if (!apiError.isValidation || unmatched.length) {
            this.formError.set(apiError.message);
          }
        },
      });
  }
}
