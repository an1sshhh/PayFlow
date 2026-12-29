import { Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PfAlertComponent, PfSectionComponent, PfSwitchComponent } from '../../../../../../ui';
import { SettingRowComponent } from '../../developers/setting-row.component';
import { OTHER_SETTINGS } from '../other-settings.places';

/** Developers, Status checks. */
@Component({
  selector: 'app-status-checks-settings',
  imports: [FormsModule, PfAlertComponent, PfSectionComponent, PfSwitchComponent, SettingRowComponent],
  templateUrl: './status-checks.component.html',
  styleUrl: './status-checks.component.scss',
})
export class StatusChecksSettingsComponent {
  protected readonly settings = inject(OTHER_SETTINGS);
}
