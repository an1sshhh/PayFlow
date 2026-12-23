import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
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
} from '../../../shared/components';
import { Merchant } from '../../../shared/models';
import { ApiService, ToasterService } from '../../../shared/services';
import { applyServerIssues, revealErrors } from '../../../shared/utils';
import { SETTINGS_MESSAGES, SettingsService } from '../../settings.service';

/** 'Merchant Profile' tab: card 'Business Details' (PATCH /merchants/:id) and 'Identifiers'. */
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
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './merchant-profile.component.html',
  styleUrls: ['./merchant-profile.component.scss'],
})
export class MerchantProfileComponent {
  private readonly service = inject(SettingsService);
  private readonly toaster = inject(ToasterService);

  readonly merchant = input<Merchant | null>(null);
  /** Edit access on Configurations / Merchant Configuration. */
  readonly canEdit = input<boolean>(false);
  readonly saved = output<Merchant>();

  protected readonly saving = signal(false);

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
    businessType: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(80)],
    }),
  });

  protected readonly identityItems = computed<PfListItem[]>(() => {
    const merchant = this.merchant();
    if (!merchant) {
      return [];
    }
    return [
      { label: 'MID', value: merchant.id, type: 'code', copyable: true },
      { label: 'Slug', value: merchant.slug, type: 'code' },
      { label: 'Created', value: merchant.createdAt, type: 'date' },
      { label: 'Last updated', value: merchant.updatedAt, type: 'date' },
    ];
  });

  constructor() {
    effect(() => {
      const merchant = this.merchant();
      const canEdit = this.canEdit();
      untracked(() => {
        if (merchant) {
          this.form.reset(this.service.toProfileForm(merchant));
        }
        if (canEdit) {
          this.form.enable();
        } else {
          this.form.disable();
        }
      });
    });
  }

  protected discard(): void {
    const merchant = this.merchant();
    if (merchant) {
      this.form.reset(this.service.toProfileForm(merchant));
    }
  }

  protected save(): void {
    const merchant = this.merchant();
    if (!merchant || !this.canEdit() || this.saving()) {
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    this.saving.set(true);
    this.service
      .updateProfile(merchant.id, this.service.buildProfileUpdate(this.form.getRawValue()))
      .pipe(finalize(() => this.saving.set(false)))
      .subscribe({
        next: (response) => {
          this.toaster.success(SETTINGS_MESSAGES.saved);
          this.saved.emit(response.data);
        },
        error: (error: unknown) => {
          const apiError = ApiService.toApiError(error);
          applyServerIssues(this.form, apiError.issues);
          this.toaster.error(this.service.saveErrorMessage(apiError));
        },
      });
  }
}
