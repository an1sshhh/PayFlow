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
} from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Observable, finalize } from 'rxjs';

import {
  PfButtonComponent,
  PfDrawerComponent,
  PfInputComponent,
  PfMultiSelectComponent,
  PfNotificationBannerComponent,
  PfSelectComponent,
  PfSwitchComponent,
  PfTextAreaComponent,
} from '../../shared/components';
import { environment } from '../../../environments/environment';
import { ApiResponse, SelectOption } from '../../shared/models/common.model';
import { WebhookEndpoint, WebhookEndpointWithSecret } from '../../shared/models/webhook.model';
import { ApiService } from '../../shared/services/api.service';
import { ToasterService } from '../../shared/services/toaster.service';
import { applyServerIssues, revealErrors } from '../../shared/utils';
import { WEBHOOK_SINK_URLS, WebhooksService } from '../webhooks.service';

const URL_PATTERN = /^https?:\/\/[^\s]+$/i;

/** Result of the drawer: the saved endpoint, with `secret` when it was just created. */
export type WebhookEndpointSaved = WebhookEndpoint | WebhookEndpointWithSecret;

/** Create / edit drawer of a webhook endpoint. */
@Component({
  selector: 'app-webhook-endpoint-form',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfDrawerComponent,
    PfInputComponent,
    PfMultiSelectComponent,
    PfNotificationBannerComponent,
    PfSelectComponent,
    PfSwitchComponent,
    PfTextAreaComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './webhook-endpoint-form.component.html',
  styleUrls: ['./webhook-endpoint-form.component.scss'],
})
export class WebhookEndpointFormComponent {
  private readonly service = inject(WebhooksService);
  private readonly toaster = inject(ToasterService);
  private readonly fb = inject(FormBuilder);

  readonly open = model<boolean>(false);
  /** The endpoint to edit; `null` creates a new one. */
  readonly endpoint = input<WebhookEndpoint | null>(null);
  readonly eventTypeOptions = input<readonly SelectOption[]>([]);
  readonly saved = output<WebhookEndpointSaved>();

  protected readonly saving = signal(false);
  protected readonly formError = signal<string | null>(null);
  protected readonly isEdit = computed(() => this.endpoint() !== null);
  protected readonly showSinks = !environment.production;
  protected readonly sinkOptions = WEBHOOK_SINK_URLS;

  protected readonly form = this.fb.nonNullable.group({
    url: ['', [Validators.required, Validators.maxLength(2048), Validators.pattern(URL_PATTERN)]],
    events: this.fb.nonNullable.control<(string | number)[]>([], [Validators.required]),
    description: ['', [Validators.maxLength(300)]],
    enabled: [true],
  });

  constructor() {
    // Reset the form each time the drawer opens.
    effect(() => {
      if (this.open()) {
        const endpoint = this.endpoint();
        this.formError.set(null);
        this.form.reset({
          url: endpoint?.url ?? '',
          events: endpoint ? [...endpoint.events] : [],
          description: endpoint?.description ?? '',
          enabled: endpoint ? endpoint.status === 'ENABLED' : true,
        });
      }
    });
  }

  protected useSink(url: string | number | boolean | null): void {
    if (typeof url === 'string' && url) {
      this.form.controls.url.setValue(url);
      this.form.controls.url.markAsTouched();
    }
  }

  protected submit(): void {
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    const value = this.form.getRawValue();
    const events = this.service.normalizeEvents(value.events.map(String));
    const description = value.description.trim();
    const endpoint = this.endpoint();

    const request$: Observable<ApiResponse<WebhookEndpointSaved>> = endpoint
      ? this.service.updateEndpoint(
          endpoint.id,
          {
            url: value.url.trim(),
            events,
            description,
            status: value.enabled ? 'ENABLED' : 'DISABLED',
          },
          { skipErrorToast: true },
        )
      : this.service.createEndpoint(
          { url: value.url.trim(), events, ...(description ? { description } : {}) },
          { skipErrorToast: true },
        );

    this.saving.set(true);
    this.formError.set(null);
    request$.pipe(finalize(() => this.saving.set(false))).subscribe({
      next: (response) => {
        this.toaster.success(response.message);
        this.open.set(false);
        this.saved.emit(response.data);
      },
      error: (error: unknown) => {
        const apiError = ApiService.toApiError(error);
        const unmatched = applyServerIssues(this.form, apiError.issues);
        if (!apiError.isValidation || unmatched.length) {
          this.formError.set(
            apiError.requestId && apiError.status >= 500
              ? `${apiError.message} (request ${apiError.requestId})`
              : apiError.message,
          );
        }
      },
    });
  }
}
