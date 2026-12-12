import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { PfIconComponent, IconName } from '../../ui-components/pf-icon/pf-icon.component';

export type PfBannerTone = 'info' | 'success' | 'warning' | 'navy';

const DEFAULT_ICONS: Record<PfBannerTone, IconName> = {
  info: 'info',
  success: 'check-circle',
  warning: 'alert-triangle',
  navy: 'alert-circle',
};

/**
 * Inline message across a page or card: an error that blocks the page, a merchant that must
 * be selected, a secret shown once, a gateway that is down.
 *
 *   <pf-notification-banner tone="warning" title="Select a merchant"
 *     message="Creating a payment needs a merchant. Pick one in the top bar."></pf-notification-banner>
 *
 * Project actions (pf-button) as content.
 */
@Component({
  selector: 'pf-notification-banner',
  standalone: true,
  imports: [PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-notification-banner.component.html',
  styleUrls: ['./pf-notification-banner.component.scss'],
})
export class PfNotificationBannerComponent {
  readonly tone = input<PfBannerTone>('info');
  readonly title = input<string>('');
  readonly message = input<string>('');
  readonly icon = input<IconName | null>(null);
  readonly dismissible = input<boolean>(false);

  readonly dismissed = output<void>();

  protected readonly resolvedIcon = computed(() => this.icon() ?? DEFAULT_ICONS[this.tone()]);
  protected readonly role = computed(() =>
    this.tone() === 'warning' || this.tone() === 'navy' ? 'alert' : 'status',
  );
}
