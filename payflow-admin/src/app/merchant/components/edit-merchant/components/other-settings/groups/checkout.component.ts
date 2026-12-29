import { Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PfInputComponent, PfSectionComponent, PfSelectComponent, PfSwitchComponent, PfTextAreaComponent } from '../../../../../../ui';
import { SettingRowComponent } from '../../developers/setting-row.component';
import { OTHER_SETTINGS } from '../other-settings.places';

/** Payments, Checkout page. */
@Component({
  selector: 'app-checkout-settings',
  imports: [FormsModule, PfInputComponent, PfSectionComponent, PfSelectComponent, PfSwitchComponent, PfTextAreaComponent, SettingRowComponent],
  templateUrl: './checkout.component.html',
  styleUrl: './checkout.component.scss',
})
export class CheckoutSettingsComponent {
  protected readonly settings = inject(OTHER_SETTINGS);
}
