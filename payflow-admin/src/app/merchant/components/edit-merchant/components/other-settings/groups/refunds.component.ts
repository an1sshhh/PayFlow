import { Component, computed, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PfInputComponent, PfSectionComponent, PfSwitchComponent } from '../../../../../../ui';
import { SettingRowComponent } from '../../developers/setting-row.component';
import { InlineFieldComponent, SIGN_ROOM } from '../../fees-safety/inline-field.component';
import { currencySign, merchantCurrency } from '../../fees-safety/merchant-currency';
import { OTHER_SETTINGS } from '../other-settings.places';

/** Fees, Refunds and surcharges. */
@Component({
  selector: 'app-refunds-settings',
  imports: [FormsModule, InlineFieldComponent, PfInputComponent, PfSectionComponent, PfSwitchComponent, SettingRowComponent],
  templateUrl: './refunds.component.html',
  styleUrl: './fees.scss',
})
export class RefundsSettingsComponent {
  protected readonly settings = inject(OTHER_SETTINGS);

  private readonly currency = merchantCurrency(() => this.settings.merchantId);
  protected readonly sign = computed(() => currencySign(this.currency()));
  protected readonly signRoom = SIGN_ROOM;
}
