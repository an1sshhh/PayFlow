import { Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { finalize } from 'rxjs/operators';

import {
  PfButtonComponent,
  PfCheckboxComponent,
  PfCopyButtonComponent,
  PfDatePickerComponent,
  PfDrawerComponent,
  PfFieldGroupComponent,
  PfInputComponent,
  PfNotificationBannerComponent,
  PfSelectComponent,
} from '../../shared/components';
import { ApiKey, ApiKeyWithSecret } from '../../shared/models';
import { ApiService, ToasterService } from '../../shared/services';
import { applyServerIssues, revealErrors, toDateInputValue } from '../../shared/utils';
import { ApiKeysService, ROTATION_GRACE_OPTIONS } from '../api-keys.service';

export type ApiKeyFormMode = 'create' | 'rotate';

/**
 * Create or rotate an API key. After a successful call the drawer shows the full secret once,
 * with a copy button; it cannot be retrieved again.
 */
@Component({
  selector: 'app-api-key-form',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfCheckboxComponent,
    PfCopyButtonComponent,
    PfDatePickerComponent,
    PfDrawerComponent,
    PfFieldGroupComponent,
    PfInputComponent,
    PfNotificationBannerComponent,
    PfSelectComponent,
  ],
  templateUrl: './api-key-form.component.html',
  styleUrls: ['./api-key-form.component.scss'],
})
export class ApiKeyFormComponent {
  private readonly service = inject(ApiKeysService);
  private readonly toaster = inject(ToasterService);

  readonly open = model<boolean>(false);
  readonly mode = input<ApiKeyFormMode>('create');
  /** The key to rotate. */
  readonly apiKey = input<ApiKey | null>(null);
  readonly saved = output<ApiKeyWithSecret>();

  protected readonly formId = 'api-key-form';
  protected readonly graceOptions = ROTATION_GRACE_OPTIONS;
  protected readonly saving = signal(false);
  protected readonly formError = signal<string | null>(null);
  /** Set after create / rotate: the only moment the secret is available. */
  protected readonly created = signal<ApiKeyWithSecret | null>(null);
  protected readonly copiedConfirmed = signal(false);
  protected readonly minDate = toDateInputValue(new Date(Date.now() + 24 * 60 * 60 * 1000));

  protected readonly title = computed(() => {
    if (this.created()) {
      return 'Copy your new API key';
    }
    return this.mode() === 'rotate' ? `Rotate "${this.apiKey()?.name ?? ''}"` : 'Create API key';
  });

  protected readonly form = new FormGroup({
    name: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(80)],
    }),
    expiresOn: new FormControl<string>('', { nonNullable: true }),
    expireOldInHours: new FormControl<number>(24, { nonNullable: true }),
  });

  constructor() {
    effect(() => {
      if (this.open()) {
        untracked(() => this.prepare());
      }
    });
  }

  protected submit(): void {
    if (this.mode() === 'create' && this.form.controls.name.invalid) {
      revealErrors(this.form);
      return;
    }
    const { name, expiresOn, expireOldInHours } = this.form.getRawValue();
    const key = this.apiKey();
    const request =
      this.mode() === 'rotate' && key
        ? this.service.rotate(key.id, { expireOldInHours: Number(expireOldInHours) })
        : this.service.create(this.service.buildCreateRequest(name, expiresOn || null));
    this.saving.set(true);
    this.formError.set(null);
    request.pipe(finalize(() => this.saving.set(false))).subscribe({
      next: (response) => {
        this.created.set(response.data);
        this.toaster.success(response.message || 'API key ready');
        this.saved.emit(response.data);
      },
      error: (error: unknown) => {
        const apiError = ApiService.toApiError(error);
        const issues = apiError.issues.map((issue) => ({
          ...issue,
          path: issue.path === 'expiresAt' ? 'expiresOn' : issue.path,
        }));
        const unmatched = applyServerIssues(this.form, issues);
        if (!apiError.isValidation || unmatched.length) {
          this.formError.set(apiError.message);
        }
      },
    });
  }

  protected close(): void {
    this.open.set(false);
  }

  private prepare(): void {
    this.created.set(null);
    this.copiedConfirmed.set(false);
    this.formError.set(null);
    this.form.reset({ name: '', expiresOn: '', expireOldInHours: 24 });
  }
}
