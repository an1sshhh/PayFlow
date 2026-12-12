import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { finalize } from 'rxjs/operators';

import {
  PfBadgeComponent,
  PfButtonComponent,
  PfCardComponent,
  PfFieldGroupComponent,
  PfInputComponent,
  PfListItem,
  PfListViewComponent,
  PfNotificationBannerComponent,
} from '../../shared/components';
import { Merchant } from '../../shared/models';
import { ApiService, ToasterService } from '../../shared/services';
import { applyServerIssues, revealErrors } from '../../shared/utils';
import { SettingsService } from '../settings.service';

/** Merchant profile: name, contact and business details. */
@Component({
  selector: 'app-merchant-profile',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfBadgeComponent,
    PfButtonComponent,
    PfCardComponent,
    PfFieldGroupComponent,
    PfInputComponent,
    PfListViewComponent,
    PfNotificationBannerComponent,
  ],
  templateUrl: './merchant-profile.component.html',
  styleUrls: ['./merchant-profile.component.scss'],
})
export class MerchantProfileComponent {
  private readonly service = inject(SettingsService);
  private readonly toaster = inject(ToasterService);

  readonly merchant = input<Merchant | null>(null);
  readonly loading = input<boolean>(false);
  readonly canWrite = input<boolean>(false);
  readonly saved = output<Merchant>();

  protected readonly saving = signal(false);
  protected readonly formError = signal<string | null>(null);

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
  });

  protected readonly identityItems = computed<PfListItem[]>(() => {
    const merchant = this.merchant();
    if (!merchant) {
      return [];
    }
    return [
      { label: 'MID (merchant id)', value: merchant.id, type: 'code', copyable: true },
      { label: 'Slug', value: merchant.slug, type: 'code' },
      { label: 'Member since', value: merchant.createdAt, type: 'date' },
      { label: 'Last updated', value: merchant.updatedAt, type: 'date' },
    ];
  });

  constructor() {
    effect(() => {
      const merchant = this.merchant();
      const canWrite = this.canWrite();
      untracked(() => {
        if (merchant) {
          this.reset(merchant);
        }
        if (canWrite) {
          this.form.enable();
        } else {
          this.form.disable();
        }
      });
    });
  }

  protected reset(merchant: Merchant | null = this.merchant()): void {
    if (merchant) {
      this.form.reset(this.service.toProfileForm(merchant));
    }
    this.formError.set(null);
  }

  protected save(): void {
    const merchant = this.merchant();
    if (!merchant || !this.canWrite()) {
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    this.saving.set(true);
    this.formError.set(null);
    this.service
      .updateProfile(merchant.id, this.service.buildProfileUpdate(this.form.getRawValue()))
      .pipe(finalize(() => this.saving.set(false)))
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message || 'Profile saved');
          this.saved.emit(response.data);
        },
        error: (error: unknown) => {
          const apiError = ApiService.toApiError(error);
          const unmatched = applyServerIssues(this.form, apiError.issues);
          if (!apiError.isValidation || unmatched.length) {
            this.formError.set(apiError.message);
          }
        },
      });
  }
}
