import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { BrandLogoComponent } from '../../../layouts/brand-logo/brand-logo.component';
import { PfIconComponent } from '../../../ui/icon/icon.component';
import { PfThemePickerComponent } from '../../../ui/theme/theme-picker.component';
import * as data from '../../../../version.json';

/**
 * The page around every sign-in form: logo, form, version.
 *
 *   <app-auth-layout heading="Forgot password" intro="We'll email you a link."> <form>...</form> </app-auth-layout>
 */
@Component({
  selector: 'app-auth-layout',
  standalone: true,
  imports: [BrandLogoComponent, PfIconComponent, PfThemePickerComponent],
  templateUrl: './auth-layout.component.html',
  styleUrl: './auth-layout.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AuthLayoutComponent {
  readonly heading = input.required<string>();
  readonly intro = input('');
  readonly secureNote = input(true);

  protected readonly version = ((data as { default?: { version: string } }).default ?? data).version;
}
