import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  model,
  output,
  signal,
  untracked,
} from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Observable, finalize } from 'rxjs';

import { environment } from '../../../../environments/environment';
import {
  PfButtonComponent,
  PfInputComponent,
  PfModalComponent,
  PfMultiSelectComponent,
  PfSelectComponent,
  PfSwitchComponent,
  PfTextAreaComponent,
} from '../../../shared/components';
import {
  ApiResponse,
  SelectOption,
  WebhookEndpoint,
  WebhookEndpointWithSecret,
} from '../../../shared/models';
import { ApiService, ToasterService } from '../../../shared/services';
import { applyServerIssues, revealErrors } from '../../../shared/utils';
import {
  WEBHOOK_MESSAGES,
  WEBHOOK_SINK_URLS,
  WEBHOOK_URL_PATTERN,
  WebhooksService,
} from '../../webhooks.service';

/** Result of the modal: the saved endpoint, with `secret` when it was just created. */
export type WebhookSaved = WebhookEndpoint | WebhookEndpointWithSecret;

const LIMIT_REACHED = 'WEBHOOK_ENDPOINT_LIMIT_REACHED';

/** 'Add webhook' / 'Edit webhook' / 'View webhook' modal. */
@Component({
  selector: 'app-webhook-form',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfInputComponent,
    PfModalComponent,
    PfMultiSelectComponent,
    PfSelectComponent,
    PfSwitchComponent,
    PfTextAreaComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './webhook-form.component.html',
  styleUrls: ['./webhook-form.component.scss'],
})
export class WebhookFormComponent {
  private readonly service = inject(WebhooksService);
  private readonly toaster = inject(ToasterService);
  private readonly fb = inject(FormBuilder);

  readonly open = model<boolean>(false);
  /** The endpoint to edit or view; `null` adds a new one. */
  readonly endpoint = input<WebhookEndpoint | null>(null);
  /** Without Edit access the modal is 'View webhook': inputs disabled, no Save. */
  readonly readOnly = input<boolean>(false);
  readonly eventTypeOptions = input<readonly SelectOption[]>([]);
  readonly saved = output<WebhookSaved>();

  protected readonly saving = signal(false);
  protected readonly isEdit = computed(() => this.endpoint() !== null);
  protected readonly title = computed(() => {
    if (!this.isEdit()) {
      return 'Add webhook';
    }
    return this.readOnly() ? 'View webhook' : 'Edit webhook';
  });
  protected readonly showSinks = computed(() => !environment.production && !this.readOnly());
  protected readonly sinkOptions = WEBHOOK_SINK_URLS;
  protected readonly urlMessages = {
    required: WEBHOOK_MESSAGES.urlRequired,
    pattern: WEBHOOK_MESSAGES.urlInvalid,
  };
  protected readonly eventsMessages = { required: WEBHOOK_MESSAGES.eventsRequired };

  protected readonly form = this.fb.nonNullable.group({
    url: [
      '',
      [Validators.required, Validators.maxLength(2048), Validators.pattern(WEBHOOK_URL_PATTERN)],
    ],
    events: this.fb.nonNullable.control<(string | number)[]>([], [Validators.required]),
    description: ['', [Validators.maxLength(300)]],
    enabled: [true],
  });

  constructor() {
    // Reset the form each time the modal opens.
    effect(() => {
      if (!this.open()) {
        return;
      }
      const endpoint = this.endpoint();
      const readOnly = this.readOnly();
      untracked(() => {
        this.form.reset({
          url: endpoint?.url ?? '',
          events: endpoint ? [...endpoint.events] : [],
          description: endpoint?.description ?? '',
          enabled: endpoint ? endpoint.status === 'ENABLED' : true,
        });
        if (readOnly) {
          this.form.disable();
        } else {
          this.form.enable();
        }
      });
    });
  }

  protected close(): void {
    if (!this.saving()) {
      this.open.set(false);
    }
  }

  protected useSink(url: string | number | boolean | null): void {
    if (typeof url === 'string' && url) {
      this.form.controls.url.setValue(url);
      this.form.controls.url.markAsTouched();
      this.form.controls.url.markAsDirty();
    }
  }

  protected submit(): void {
    if (this.readOnly()) {
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    const value = this.form.getRawValue();
    const url = value.url.trim();
    const events = this.service.normalizeEvents(value.events.map(String));
    const description = value.description.trim();
    const endpoint = this.endpoint();

    const request$: Observable<ApiResponse<WebhookSaved>> = endpoint
      ? this.service.updateEndpoint(
          endpoint.id,
          { url, events, description, status: value.enabled ? 'ENABLED' : 'DISABLED' },
          { skipErrorToast: true },
        )
      : this.service.createEndpoint(
          { url, events, ...(description ? { description } : {}) },
          { skipErrorToast: true },
        );

    this.saving.set(true);
    request$.pipe(finalize(() => this.saving.set(false))).subscribe({
      next: (response) => {
        this.toaster.success(WEBHOOK_MESSAGES.saved);
        this.open.set(false);
        this.saved.emit(response.data);
      },
      error: (error: unknown) => {
        const apiError = ApiService.toApiError(error);
        applyServerIssues(this.form, apiError.issues);
        if (apiError.code === LIMIT_REACHED) {
          this.toaster.error(apiError.message);
          return;
        }
        this.toaster.error(WEBHOOK_MESSAGES.saveFailed, {
          detail:
            apiError.requestId && apiError.status >= 500
              ? `${apiError.message} (request ${apiError.requestId})`
              : apiError.message,
        });
      },
    });
  }
}
