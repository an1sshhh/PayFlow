import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { environment } from '../../../environments/environment';
import { ThemeService } from '../../ui/theme/theme.service';

/**
 * The logo uploaded in the panel settings, or PayFlow's own when there is none (the API then answers with
 * nothing, which an image reports as an error). Give the host a height. An upload is made for a light page,
 * so the dark theme lays it on white.
 */
@Component({
  selector: 'app-brand-logo',
  standalone: true,
  template: `<img [src]="source()" [alt]="alt()" (load)="uploaded.set(!missing())" (error)="missing.set(true)" />`,
  styleUrl: './brand-logo.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.is-plated]': 'uploaded() && theme.dark()' },
})
export class BrandLogoComponent {
  readonly alt = input('PayFlow');

  protected readonly theme = inject(ThemeService);
  protected readonly missing = signal(false);
  protected readonly uploaded = signal(false);
  protected readonly source = computed(() => {
    if (!this.missing()) return `${environment.apiUrl}/base/site/image/logo`;
    return this.theme.dark() ? '/brand/logo-on-dark.svg' : '/brand/logo.svg';
  });
}
