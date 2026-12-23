import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { finalize } from 'rxjs/operators';

import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfInputComponent,
  PfSelectComponent,
  PfSpinnerComponent,
} from '../../shared/components';
import { ToasterService, UserService } from '../../shared/services';
import { apiErrorMessage, isApiPending, revealErrors } from '../../shared/utils';
import { CommunicationPreferences } from '../profile.models';
import {
  DEFAULT_LANGUAGE,
  DEFAULT_TIME_ZONE,
  LANGUAGE_OPTIONS,
  TIME_ZONE_OPTIONS,
} from '../profile.options';
import { ProfileService } from '../profile.service';

/** Account Information tab: Username, Email Address (read-only), Language and Time Zone. */
@Component({
  selector: 'app-account-information',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfInputComponent,
    PfSelectComponent,
    PfSpinnerComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './account-information.component.html',
  styleUrls: ['./account-information.component.scss'],
})
export class AccountInformationComponent implements OnInit {
  private readonly profile = inject(ProfileService);
  private readonly userService = inject(UserService);
  private readonly toaster = inject(ToasterService);
  private readonly fb = inject(FormBuilder);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly languageOptions = LANGUAGE_OPTIONS;
  protected readonly timeZoneOptions = TIME_ZONE_OPTIONS;
  protected readonly loading = signal(false);
  protected readonly saving = signal(false);
  protected readonly apiPending = signal(false);
  private communication: CommunicationPreferences = { email: false, sms: false, phone: false };

  protected readonly form = this.fb.nonNullable.group({
    username: ['', [Validators.required, Validators.maxLength(120)]],
    email: [{ value: '', disabled: true }],
    language: [DEFAULT_LANGUAGE, [Validators.required]],
    timeZone: [DEFAULT_TIME_ZONE, [Validators.required]],
  });

  protected readonly usernameMessages = { required: 'Username is required.' };

  ngOnInit(): void {
    const user = this.userService.user();
    this.form.patchValue({ username: user?.name ?? '', email: user?.email ?? '' });
    this.load();
  }

  protected load(): void {
    this.loading.set(true);
    this.apiPending.set(false);
    this.profile
      .getAccountInformation(this.userService.user()?.name ?? '')
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (info) => {
          this.communication = info.communication;
          this.form.patchValue({
            username: info.username,
            language: info.language,
            timeZone: info.timeZone,
          });
          this.form.markAsPristine();
        },
        error: (error: unknown) => {
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.toaster.error(apiErrorMessage(error, 'Failed to load account information'));
        },
      });
  }

  protected save(): void {
    if (this.saving()) {
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    const { username, language, timeZone } = this.form.getRawValue();
    this.saving.set(true);
    this.profile
      .saveAccountInformation({
        username: username.trim(),
        language,
        timeZone,
        communication: this.communication,
      })
      .pipe(
        finalize(() => this.saving.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.form.markAsPristine();
          this.toaster.success('Account information updated successfully');
        },
        error: (error: unknown) => {
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.toaster.error(apiErrorMessage(error, 'Failed to update account information'));
        },
      });
  }
}
