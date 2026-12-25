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

/** Two-column frame of the sign-in page (brand panel + form card). */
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
      text: 'Route payments by success rate and cost.',
    },
    {
      icon: 'refresh',
      title: 'Automatic fallback',
      text: 'Retry with another acquirer if the first times out.',
    },
    {
      icon: 'settlement',
      title: 'Settlements report',
      text: 'See what each acquirer has settled and still holds.',
    },
  ];
}
