import { Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PfInputComponent, PfSectionComponent, PfSelectComponent } from '../../../../../../ui';
import { SettingRowComponent } from '../../developers/setting-row.component';
import { InlineFieldComponent } from '../../fees-safety/inline-field.component';
import { OTHER_SETTINGS } from '../other-settings.places';

/** Fees, Settlement and costs. */
@Component({
  selector: 'app-settlement-settings',
  imports: [FormsModule, InlineFieldComponent, PfInputComponent, PfSectionComponent, PfSelectComponent, SettingRowComponent],
  templateUrl: './settlement.component.html',
  styleUrl: './fees.scss',
})
export class SettlementSettingsComponent {
  protected readonly settings = inject(OTHER_SETTINGS);
}
