import { Component, DestroyRef, OnInit, computed, effect, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { finalize } from 'rxjs';

import { MENU_PERMISSIONS } from '../app.permissions';
import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfCardComponent,
  PfInputComponent,
  PfPageHeaderComponent,
} from '../shared/components';
import { SimpleAccessService } from '../shared/services/simple-access.service';
import { ToasterService } from '../shared/services/toaster.service';
import { apiErrorMessage, isApiPending, revealErrors } from '../shared/utils';
import { SmtpConfig } from './smtp-configuration.models';
import {
  NO_BRACES_MESSAGE,
  NO_BRACES_PATTERN,
  SMTP_MESSAGES,
  SmtpConfigurationService,
  emptySmtpConfig,
} from './smtp-configuration.service';

/**
 * Configurations > SMTP Configuration: server, port, credentials, sender and BCC of the mail
 * server the platform sends email through. Read-only without the Edit access.
 */
@Component({
  selector: 'app-smtp-configuration',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfCardComponent,
    PfInputComponent,
    PfPageHeaderComponent,
  ],
  templateUrl: './smtp-configuration.component.html',
  styleUrls: ['./smtp-configuration.component.scss'],
})
export class SmtpConfigurationComponent implements OnInit {
  private readonly service = inject(SmtpConfigurationService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly canEdit = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.smtpConfig, 'Edit'),
  );

  protected readonly braceErrors = { pattern: NO_BRACES_MESSAGE };
  protected readonly portErrors = {
    min: 'Port must be 1 or more',
    max: 'Port must be 65535 or less',
    pattern: 'Port must be a whole number',
  };

  protected readonly loading = signal(false);
  protected readonly saving = signal(false);
  protected readonly apiPending = signal(false);

  private readonly text = () =>
    new FormControl('', { nonNullable: true, validators: [Validators.pattern(NO_BRACES_PATTERN)] });

  protected readonly form = new FormGroup({
    Server: this.text(),
    PORT: new FormControl<number | null>(null, [
      Validators.min(1),
      Validators.max(65535),
      Validators.pattern(/^\d+$/),
    ]),
    User: this.text(),
    Password: this.text(),
    from_email: new FormControl('', {
      nonNullable: true,
      validators: [Validators.pattern(NO_BRACES_PATTERN), Validators.email],
    }),
    Bcc: this.text(),
  });

  constructor() {
    effect(() => {
      const locked = !this.canEdit() || this.loading() || this.saving();
      if (locked) {
        this.form.disable({ emitEvent: false });
      } else {
        this.form.enable({ emitEvent: false });
      }
    });
  }

  ngOnInit(): void {
    this.load();
  }

  protected load(): void {
    this.loading.set(true);
    this.service
      .load()
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (config) => {
          this.apiPending.set(false);
          this.form.reset(config);
        },
        error: (error: unknown) => {
          this.form.reset(emptySmtpConfig());
          this.handleError(error);
        },
      });
  }

  protected save(): void {
    if (!this.canEdit() || this.saving()) {
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      this.toaster.error(SMTP_MESSAGES.invalid);
      return;
    }
    const value: SmtpConfig = this.form.getRawValue();
    this.saving.set(true);
    this.service
      .save(value)
      .pipe(
        finalize(() => this.saving.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.apiPending.set(false);
          this.toaster.success(SMTP_MESSAGES.saved);
          this.form.markAsPristine();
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
