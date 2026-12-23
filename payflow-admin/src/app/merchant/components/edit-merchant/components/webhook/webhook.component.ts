import { Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Observable, Subscription } from 'rxjs';
import { finalize } from 'rxjs/operators';

import {
  PfButtonComponent,
  PfCardComponent,
  PfInputComponent,
  PfModalComponent,
  PfMultiSelectComponent,
  PfNotificationBannerComponent,
  PfSelectComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableColumn,
  PfTableComponent,
  PfTextAreaComponent,
} from '../../../../../shared/components';
import {
  Merchant,
  SUBSCRIBABLE_WEBHOOK_EVENT_TYPES,
  SelectOption,
  WEBHOOK_ALL_EVENTS,
  WebhookEndpoint,
  WebhookEndpointStatus,
} from '../../../../../shared/models';
import { ApiService, DialogService, ToasterService } from '../../../../../shared/services';
import { applyServerIssues, revealErrors } from '../../../../../shared/utils';
import { SecretRevealRow } from '../../../../merchant.models';
import { MerchantService, WEBSITE_PATTERN } from '../../../../merchant.service';
import { SecretRevealComponent } from '../../../secret-reveal/secret-reveal.component';

type WebhookDialogMode = 'create' | 'edit' | 'view';

/** WEBHOOKS tab: the merchant's webhook endpoints (scoped with X-Merchant-Id). */
@Component({
  selector: 'app-webhook',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfCardComponent,
    PfInputComponent,
    PfModalComponent,
    PfMultiSelectComponent,
    PfNotificationBannerComponent,
    PfSelectComponent,
    PfTableComponent,
    PfTextAreaComponent,
    SecretRevealComponent,
  ],
  templateUrl: './webhook.component.html',
  styleUrls: ['./webhook.component.scss'],
})
export class WebhookComponent implements OnInit {
  private readonly service = inject(MerchantService);
  private readonly dialog = inject(DialogService);
  private readonly toaster = inject(ToasterService);

  readonly merchant = input.required<Merchant>();
  readonly readOnly = input<boolean>(false);

  protected readonly loading = signal(false);
  protected readonly webhooks = signal<WebhookEndpoint[]>([]);
  protected readonly eventOptions = signal<SelectOption<string>[]>(
    this.optionsOf(SUBSCRIBABLE_WEBHOOK_EVENT_TYPES.map((type) => ({ type, description: '' }))),
  );
  protected readonly statusOptions: SelectOption<WebhookEndpointStatus>[] = [
    { value: 'ENABLED', label: 'Enabled' },
    { value: 'DISABLED', label: 'Disabled' },
  ];

  protected readonly columns: PfTableColumn<WebhookEndpoint>[] = [
    { key: 'url', label: 'URL', subKey: 'description', mono: true },
    {
      key: 'events',
      label: 'Events',
      format: (row) => this.service.eventsLabel(row.events),
      hideOn: 'tablet',
    },
    { key: 'status', label: 'Status', type: 'badge', badgeDomain: 'webhook-endpoint' },
    {
      key: 'lastDeliveryAt',
      label: 'Last delivery',
      type: 'date',
      dateFormat: 'relative',
      emptyText: 'Never',
      hideOn: 'mobile',
    },
    { key: 'actions', label: '', type: 'action', align: 'right' },
  ];
  protected readonly actions = computed<PfTableAction<WebhookEndpoint>[]>(() =>
    this.readOnly()
      ? [{ id: 'view', label: 'View', icon: 'eye' }]
      : [
          { id: 'edit', label: 'Edit', icon: 'edit' },
          {
            id: 'test',
            label: 'Send test',
            icon: 'send',
            disabled: (row) => row.status !== 'ENABLED',
          },
          { id: 'rotate', label: 'Rotate secret', icon: 'key' },
          { id: 'delete', label: 'Delete', icon: 'trash', tone: 'warning' },
        ],
  );

  // Add / Edit / View dialog
  protected readonly dialogOpen = signal(false);
  protected readonly mode = signal<WebhookDialogMode>('create');
  protected readonly editingId = signal<string | null>(null);
  protected readonly saving = signal(false);
  protected readonly formError = signal<string | null>(null);
  protected readonly formId = 'merchant-webhook-form';
  protected readonly dialogTitle = computed(() => {
    switch (this.mode()) {
      case 'create':
        return 'Add webhook';
      case 'edit':
        return 'Edit webhook';
      default:
        return 'View webhook';
    }
  });

  protected readonly form = new FormGroup({
    url: new FormControl('', {
      nonNullable: true,
      validators: [
        Validators.required,
        Validators.maxLength(2048),
        Validators.pattern(WEBSITE_PATTERN),
      ],
    }),
    events: new FormControl<string[]>([WEBHOOK_ALL_EVENTS], {
      nonNullable: true,
      validators: [Validators.required],
    }),
    description: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(300)],
    }),
    status: new FormControl<WebhookEndpointStatus>('ENABLED', { nonNullable: true }),
  });

  // One-time signing secret
  protected readonly secretOpen = signal(false);
  protected readonly secretRows = signal<SecretRevealRow[]>([]);

  private listRequest: Subscription | null = null;

  ngOnInit(): void {
    this.load();
    this.service.eventTypes().subscribe({
      next: (types) => {
        if (types.length) {
          this.eventOptions.set(
            this.optionsOf(types.filter((type) => type.type !== 'webhook.test')),
          );
        }
      },
      error: () => undefined,
    });
  }

  protected load(): void {
    // A reload after a save, rotate or delete replaces a list request still on its way.
    this.listRequest?.unsubscribe();
    this.loading.set(true);
    this.listRequest = this.service
      .listWebhooks(this.merchant().id)
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (webhooks) => this.webhooks.set(webhooks),
        error: () => this.webhooks.set([]),
      });
  }

  protected add(): void {
    this.openDialog('create', null);
  }

  protected onAction(event: PfTableActionEvent<WebhookEndpoint>): void {
    switch (event.action) {
      case 'edit':
        this.openDialog('edit', event.row);
        break;
      case 'view':
        this.openDialog('view', event.row);
        break;
      case 'test':
        this.sendTest(event.row);
        break;
      case 'rotate':
        void this.rotate(event.row);
        break;
      case 'delete':
        void this.remove(event.row);
        break;
    }
  }

  protected save(): void {
    const mode = this.mode();
    if (mode === 'view' || this.readOnly() || this.saving()) {
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    const value = this.form.getRawValue();
    const merchantId = this.merchant().id;
    const events = this.service.normalizeEvents(value.events);
    const id = this.editingId();
    this.saving.set(true);
    this.formError.set(null);
    const request$: Observable<WebhookEndpoint> =
      mode === 'edit' && id
        ? this.service.updateWebhook(merchantId, id, {
            url: value.url.trim(),
            events,
            description: value.description.trim(),
            status: value.status,
          })
        : this.service.createWebhook(merchantId, {
            url: value.url.trim(),
            events,
            ...(value.description.trim() ? { description: value.description.trim() } : {}),
          });
    request$.pipe(finalize(() => this.saving.set(false))).subscribe({
      next: (saved) => {
        this.toaster.success('Webhook saved.');
        this.dialogOpen.set(false);
        this.load();
        if ('secret' in saved && typeof saved.secret === 'string') {
          this.showSecret(saved.secret);
        }
      },
      error: (error: unknown) => {
        const apiError = ApiService.toApiError(error);
        const unmatched = applyServerIssues(this.form, apiError.issues);
        if (!apiError.isValidation || unmatched.length || !apiError.issues.length) {
          this.formError.set(unmatched[0]?.message ?? apiError.message);
        }
        this.toaster.error('Failed to save webhook.');
      },
    });
  }

  protected onSecretDone(): void {
    this.secretRows.set([]);
  }

  private openDialog(mode: WebhookDialogMode, endpoint: WebhookEndpoint | null): void {
    this.mode.set(mode);
    this.editingId.set(endpoint?.id ?? null);
    this.formError.set(null);
    this.form.reset({
      url: endpoint?.url ?? '',
      events: endpoint?.events.length ? [...endpoint.events] : [WEBHOOK_ALL_EVENTS],
      description: endpoint?.description ?? '',
      status: endpoint?.status ?? 'ENABLED',
    });
    if (mode === 'view') {
      this.form.disable();
    } else {
      this.form.enable();
    }
    this.dialogOpen.set(true);
  }

  private sendTest(endpoint: WebhookEndpoint): void {
    this.service.sendWebhookTest(this.merchant().id, endpoint.id).subscribe({
      next: (response) => this.toaster.success(response.message || 'Test event sent.'),
    });
  }

  private async rotate(endpoint: WebhookEndpoint): Promise<void> {
    const confirmed = await this.dialog.confirm({
      title: 'Rotate secret',
      message:
        'A new signing secret is issued. The current one keeps working for a short grace period, then stops.',
      confirmLabel: 'Rotate',
      cancelLabel: 'Cancel',
      tone: 'warning',
    });
    if (!confirmed) {
      return;
    }
    this.service.rotateWebhookSecret(this.merchant().id, endpoint.id).subscribe({
      next: (rotated) => {
        this.toaster.success('Webhook secret rotated.');
        this.load();
        this.showSecret(rotated.secret);
      },
    });
  }

  private async remove(endpoint: WebhookEndpoint): Promise<void> {
    const confirmed = await this.dialog.confirm({
      title: 'Delete webhook',
      message: 'Are you sure you want to delete this webhook? This action cannot be undone.',
      confirmLabel: 'Delete',
      cancelLabel: 'Cancel',
      tone: 'warning',
    });
    if (!confirmed) {
      return;
    }
    this.service.deleteWebhook(this.merchant().id, endpoint.id).subscribe({
      next: () => {
        this.toaster.success('Webhook deleted.');
        this.load();
      },
      error: () => this.toaster.error('Failed to delete webhook.'),
    });
  }

  private showSecret(secret: string): void {
    this.secretRows.set([{ label: 'Signing secret', value: secret, subject: 'signing secret' }]);
    this.secretOpen.set(true);
  }

  private optionsOf(types: { type: string; description: string }[]): SelectOption<string>[] {
    return [
      { value: WEBHOOK_ALL_EVENTS, label: 'All events (*)' },
      ...types.map((type) => ({
        value: type.type,
        label: type.type,
        description: type.description || undefined,
      })),
    ];
  }
}
