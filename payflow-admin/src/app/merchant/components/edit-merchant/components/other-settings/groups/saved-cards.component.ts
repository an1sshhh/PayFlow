import { Component, DoCheck, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PfBadgeComponent, PfInputComponent, PfSectionComponent } from '../../../../../../ui';
import { SettingRowComponent } from '../../developers/setting-row.component';
import { OTHER_SETTINGS } from '../other-settings.places';

/** Developers, Saved cards. */
@Component({
  selector: 'app-saved-cards-settings',
  imports: [FormsModule, PfBadgeComponent, PfInputComponent, PfSectionComponent, SettingRowComponent],
  templateUrl: './saved-cards.component.html',
  styleUrl: '../../developers/developers.scss',
})
export class SavedCardsSettingsComponent implements DoCheck {
  protected readonly settings = inject(OTHER_SETTINGS);

  protected vacOpen = false;

  ngDoCheck(): void {
    if (this.settings.saveCardDetailsValidationError) this.vacOpen = true;
  }

  protected get vacFilled(): number {
    const c = this.settings.customer;
    return [c.VacUrl, c.VacMerchId, c.VacKeyId, c.VacPrivateKey, c.VacPublicKey].filter(Boolean).length;
  }
}
