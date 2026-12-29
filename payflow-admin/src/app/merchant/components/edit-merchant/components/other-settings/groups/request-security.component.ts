import { Component, DoCheck, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PfBadgeComponent, PfInputComponent, PfSectionComponent, PfSwitchComponent } from '../../../../../../ui';
import { SettingRowComponent } from '../../developers/setting-row.component';
import { OTHER_SETTINGS } from '../other-settings.places';

/** Developers, Keys and security. */
@Component({
  selector: 'app-request-security-settings',
  imports: [FormsModule, PfBadgeComponent, PfInputComponent, PfSectionComponent, PfSwitchComponent, SettingRowComponent],
  templateUrl: './request-security.component.html',
  styleUrl: '../../developers/developers.scss',
})
export class RequestSecuritySettingsComponent implements DoCheck {
  protected readonly settings = inject(OTHER_SETTINGS);

  protected otherChecksOpen = false;
  protected keysOpen = false;
  protected filesOpen = false;

  ngDoCheck(): void {
    if (this.settings.hashFieldErrors.custom_report_payload) this.otherChecksOpen = true;
  }

  protected get otherChecksOn(): number {
    const c = this.settings.customer;
    return [c.hash_direct, c.hash_tokenization, c.hash_card_tokenization_direct, c.hash_passkey, c.enable_custom_report_hash].filter(Boolean).length;
  }

  protected get keysFilled(): number {
    const c = this.settings.customer;
    return [c.payflow_public_rsa, c.payflow_private_rsa, c.client_public_rsa, c.client_private_rsa, c.aes_salt].filter(Boolean).length;
  }
}
