import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { finalize } from 'rxjs/operators';

import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfInputComponent,
  PfSpinnerComponent,
} from '../../shared/components';
import { ToasterService } from '../../shared/services';
import { apiErrorMessage, isApiPending, revealErrors } from '../../shared/utils';
import {
  AVATAR_MAX_BYTES,
  AVATAR_TYPES,
  CONTACT_PHONE_PATTERN,
  ProfileDetails,
} from '../profile.models';
import { ProfileService } from '../profile.service';

/**
 * "Customer Info" of the Personal Information tab: avatar (png / jpg / jpeg), Company Name,
 * Contact Phone and Company Site. Loads when `autoLoad` is set (the /profile page), otherwise on
 * request (the top bar modal).
 */
@Component({
  selector: 'app-customer-info',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfInputComponent,
    PfSpinnerComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './customer-info.component.html',
  styleUrls: ['./customer-info.component.scss'],
})
export class CustomerInfoComponent {
  /** Load the customer info as soon as the section is shown. */
  readonly autoLoad = input<boolean>(false);
  /** The avatar shown (data URL), for the summary card. */
  readonly avatarChange = output<string | null>();

  private readonly profile = inject(ProfileService);
  private readonly toaster = inject(ToasterService);
  private readonly fb = inject(FormBuilder);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly loaded = signal(false);
  protected readonly loading = signal(false);
  protected readonly saving = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly avatar = signal<string | null>(null);
  protected readonly avatarError = signal<string | null>(null);
  protected readonly acceptedTypes = AVATAR_TYPES.join(',');

  protected readonly form = this.fb.nonNullable.group({
    companyName: ['', [Validators.required, Validators.minLength(2), Validators.maxLength(120)]],
    contactPhone: ['', [Validators.required, Validators.pattern(CONTACT_PHONE_PATTERN)]],
    companySite: ['', [Validators.required, Validators.maxLength(200)]],
  });

  protected readonly companyNameMessages = {
    required: 'Company name is required.',
    minlength: 'Company name must be at least 2 characters long.',
  };
  protected readonly contactPhoneMessages = {
    required: 'Contact phone is required.',
    pattern: 'Contact phone must be a valid 10-digit number.',
  };
  protected readonly companySiteMessages = { required: 'Company site is required.' };

  constructor() {
    effect(() => {
      if (this.autoLoad()) {
        untracked(() => this.load());
      }
    });
  }

  protected load(): void {
    if (this.loading()) {
      return;
    }
    this.loading.set(true);
    this.apiPending.set(false);
    this.profile
      .getDetails()
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (details) => {
          this.apply(details);
          this.loaded.set(true);
        },
        error: (error: unknown) => {
          this.loaded.set(true);
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.toaster.error(apiErrorMessage(error, 'Failed to load customer info'));
        },
      });
  }

  /** Reads the picked image as a data URL (png / jpg / jpeg, at most 2 MB). */
  protected onAvatarPicked(event: Event): void {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) {
      return;
    }
    const file = target.files?.[0];
    target.value = '';
    if (!file) {
      return;
    }
    if (!AVATAR_TYPES.includes(file.type)) {
      this.avatarError.set('Allowed file types: png, jpg, jpeg.');
      return;
    }
    if (file.size > AVATAR_MAX_BYTES) {
      this.avatarError.set('The image must be at most 2 MB.');
      return;
    }
    this.avatarError.set(null);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        this.setAvatar(reader.result);
        this.form.markAsDirty();
      }
    };
    reader.readAsDataURL(file);
  }

  protected removeAvatar(): void {
    this.setAvatar(null);
    this.form.markAsDirty();
  }

  protected save(): void {
    if (this.saving()) {
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      this.toaster.warning('Please fill in all required fields correctly');
      return;
    }
    const details: ProfileDetails = { ...this.form.getRawValue(), avatar: this.avatar() };
    this.saving.set(true);
    this.profile
      .saveDetails(details)
      .pipe(
        finalize(() => this.saving.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.form.markAsPristine();
          this.toaster.success('Customer info updated successfully');
        },
        error: (error: unknown) => {
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.toaster.error(apiErrorMessage(error, 'Failed to update customer info'));
        },
      });
  }

  private apply(details: ProfileDetails): void {
    this.form.reset({
      companyName: details.companyName,
      contactPhone: details.contactPhone,
      companySite: details.companySite,
    });
    this.setAvatar(details.avatar);
  }

  private setAvatar(avatar: string | null): void {
    this.avatar.set(avatar);
    this.avatarChange.emit(avatar);
  }
}
