import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import {
  PfIconComponent,
  IconName,
} from '../../../shared/components/ui-components/pf-icon/pf-icon.component';

interface Highlight {
  icon: IconName;
  title: string;
  text: string;
}

/** Two-column frame of the sign-in and registration pages (brand panel + form card). */
@Component({
  selector: 'app-auth-layout',
  standalone: true,
  imports: [PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './auth-layout.component.html',
  styleUrls: ['./auth-layout.component.scss'],
})
export class AuthLayoutComponent {
  readonly heading = input.required<string>();
  readonly subheading = input<string>('');

  protected readonly highlights: readonly Highlight[] = [
    {
      icon: 'routing',
      title: 'Smart routing',
      text: 'Every payment goes to the acquirer most likely to succeed at the lowest cost.',
    },
    {
      icon: 'refresh',
      title: 'Automatic fallback',
      text: 'When an acquirer fails or times out, the next one takes over within the same request.',
    },
    {
      icon: 'ledger',
      title: 'Books that balance',
      text: 'Double-entry ledger, signed webhooks and reconciliation against acquirer settlements.',
    },
  ];
}
