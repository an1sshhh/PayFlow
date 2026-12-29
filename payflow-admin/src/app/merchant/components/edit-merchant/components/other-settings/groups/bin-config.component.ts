import { Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PfSectionComponent, PfSwitchComponent } from '../../../../../../ui';
import { SettingRowComponent } from '../../developers/setting-row.component';
import { OTHER_SETTINGS } from '../other-settings.places';

/** Safety, Block and allow lists. */
@Component({
  selector: 'app-bin-config-settings',
  imports: [FormsModule, PfSectionComponent, PfSwitchComponent, SettingRowComponent],
  templateUrl: './bin-config.component.html',
  styleUrl: './fees.scss',
})
export class BinConfigSettingsComponent {
  protected readonly settings = inject(OTHER_SETTINGS);
}
