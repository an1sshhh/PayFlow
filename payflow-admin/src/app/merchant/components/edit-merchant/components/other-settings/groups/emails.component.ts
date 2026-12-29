import { Component, inject } from '@angular/core';
import { PfSectionComponent, PfSelectComponent } from '../../../../../../ui';
import { SettingRowComponent } from '../../developers/setting-row.component';
import { OTHER_SETTINGS } from '../other-settings.places';

/** Business, Emails. */
@Component({
  selector: 'app-emails-settings',
  imports: [PfSectionComponent, PfSelectComponent, SettingRowComponent],
  templateUrl: './emails.component.html',
})
export class EmailsSettingsComponent {
  protected readonly settings = inject(OTHER_SETTINGS);
}
