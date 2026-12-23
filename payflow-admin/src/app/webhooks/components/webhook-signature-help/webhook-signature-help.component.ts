import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';

import {
  PfCardComponent,
  PfIconComponent,
  PfJsonViewerComponent,
} from '../../../shared/components';
import {
  SIGNATURE_TOLERANCE_SECONDS,
  WEBHOOK_HEADERS,
  WebhooksService,
} from '../../webhooks.service';

/** Short guide: how a receiver verifies `X-PayFlow-Signature`, with a code sample. */
@Component({
  selector: 'app-webhook-signature-help',
  standalone: true,
  imports: [PfCardComponent, PfIconComponent, PfJsonViewerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './webhook-signature-help.component.html',
  styleUrls: ['./webhook-signature-help.component.scss'],
})
export class WebhookSignatureHelpComponent {
  private readonly service = inject(WebhooksService);

  /** Compact = steps only (used beside a delivery). */
  readonly compact = input<boolean>(false);

  protected readonly headers = WEBHOOK_HEADERS;
  protected readonly tolerance = SIGNATURE_TOLERANCE_SECONDS;
  protected readonly sample = this.service.verificationSample();
}
