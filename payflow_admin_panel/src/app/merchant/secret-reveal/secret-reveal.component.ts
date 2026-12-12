import { Component, input } from '@angular/core';

import { PfCopyButtonComponent, PfNotificationBannerComponent } from '../../shared/components';

/** The MID and the plain merchant secret, with the one-time warning. Holds no state. */
@Component({
  selector: 'app-secret-reveal',
  standalone: true,
  imports: [PfCopyButtonComponent, PfNotificationBannerComponent],
  templateUrl: './secret-reveal.component.html',
  styleUrls: ['./secret-reveal.component.scss'],
})
export class SecretRevealComponent {
  readonly mid = input.required<string>();
  readonly secret = input.required<string>();
}
