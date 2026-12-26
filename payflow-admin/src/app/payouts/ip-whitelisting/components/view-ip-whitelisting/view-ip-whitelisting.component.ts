import { Component, Input} from '@angular/core';

import { VmsCardComponent } from '../../../../shared/components/layout-components/vms-card/vms-card.component';

@Component({
  selector: 'app-view-ip-whitelisting',
  imports: [VmsCardComponent],
  templateUrl: './view-ip-whitelisting.component.html',
  styleUrl: './view-ip-whitelisting.component.scss'
})
export class ViewIpWhitelistingComponent {
  // TODO: Skipped for migration because:
  //  This input is used in a control flow expression (e.g. `@if` or `*ngIf`)
  //  and migrating would break narrowing currently.
  @Input() entryData: any;


  getTypeDisplay(type: string): string {
    switch (type) {
      case 'single':
        return 'Single IP';
      case 'range':
        return 'IP Range';
      default:
        return type || 'N/A';
    }
  }
}