import { Component, OnInit, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { PfButtonComponent } from '../../../shared/components/forms-components/pf-button/pf-button.component';
import { PfInputComponent } from '../../../shared/components/forms-components/pf-input/pf-input.component';
import {
  PfBannerTone,
  PfNotificationBannerComponent,
} from '../../../shared/components/notification-components/pf-notification-banner/pf-notification-banner.component';
import { ApiService } from '../../../shared/services/api.service';
import { AuthService } from '../../../shared/services/auth.service';
import { applyServerIssues, revealErrors } from '../../../shared/utils/form.util';
import { AuthLayoutComponent } from '../auth-layout/auth-layout.component';

interface Notice {
  tone: PfBannerTone;
  message: string;
}

const REASON_NOTICES: Record<string, Notice> = {
  expired: { tone: 'info', message: 'Your session has expired. Please sign in again.' },
  disabled: {
    tone: 'warning',
    message: 'Your access has been disabled. Contact your account owner or PayFlow support.',
  },
  unauthorized: { tone: 'info', message: 'Please sign in to continue.' },
};

@Component({
  selector: 'app-login',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    RouterLink,
    AuthLayoutComponent,
    PfButtonComponent,
    PfInputComponent,
    PfNotificationBannerComponent,
  ],
  templateUrl: './login.component.html',
  styleUrls: ['./login.component.scss'],
})
export class LoginComponent implements OnInit {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly fb = inject(FormBuilder);

  protected readonly submitting = signal(false);
  protected readonly notice = signal<Notice | null>(null);
  protected readonly form = this.fb.nonNullable.group({
    email: ['', [Validators.required, Validators.email]],
    password: ['', [Validators.required]],
  });

  ngOnInit(): void {
    const reason = this.route.snapshot.queryParamMap.get('reason');
    if (reason && REASON_NOTICES[reason]) {
      this.notice.set(REASON_NOTICES[reason]);
    }
  }

  protected submit(): void {
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    this.submitting.set(true);
    this.notice.set(null);
    const { email, password } = this.form.getRawValue();
    this.auth.login({ email: email.trim(), password }).subscribe({
      next: () => {
        this.submitting.set(false);
        void this.router.navigateByUrl(this.returnUrl());
      },
      error: (error: unknown) => {
        this.submitting.set(false);
        const apiError = ApiService.toApiError(error);
        const unmatched = applyServerIssues(this.form, apiError.issues);
        if (!apiError.isValidation || unmatched.length > 0) {
          this.notice.set({ tone: 'warning', message: apiError.message });
        }
      },
    });
  }

  private returnUrl(): string {
    const target = this.route.snapshot.queryParamMap.get('returnUrl');
    // Only same-app paths: never navigate to an absolute URL taken from the query string.
    return target &&
      target.startsWith('/') &&
      !target.startsWith('//') &&
      !target.startsWith('/auth')
      ? target
      : '/dashboard';
  }
}
