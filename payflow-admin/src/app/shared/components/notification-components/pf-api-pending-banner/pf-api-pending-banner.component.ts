import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import { API_PENDING_MESSAGE, API_PENDING_TITLE } from '../../../utils/api-pending.util';
import { PfNotificationBannerComponent } from '../pf-notification-banner/pf-notification-banner.component';

/**
 * Shown by a page whose API is not built yet (see shared/utils/api-pending.util.ts):
 *
 *   @if (apiPending()) { <pf-api-pending-banner /> }
 */
@Component({
  selector: 'pf-api-pending-banner',
  standalone: true,
  imports: [PfNotificationBannerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-api-pending-banner.component.html',
  styleUrls: ['./pf-api-pending-banner.component.scss'],
})
export class PfApiPendingBannerComponent {
  readonly title = input<string>(API_PENDING_TITLE);
  readonly message = input<string>(API_PENDING_MESSAGE);
}
