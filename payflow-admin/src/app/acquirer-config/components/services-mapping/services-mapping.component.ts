import { CommonModule } from '@angular/common';
import { Component, Input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PfCheckboxComponent, PfEmptyStateComponent } from '../../../ui';

@Component({
  selector: 'app-services-mapping',
  imports: [CommonModule, FormsModule, PfCheckboxComponent, PfEmptyStateComponent],
  templateUrl: './services-mapping.component.html', // NOSONAR
  styleUrl: './services-mapping.component.scss'
})
export class ServicesMappingComponent {
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() customer: any;

  readonly groups = [
    { key: 'wallets', title: 'Wallets', hint: 'Wallets this acquirer can process.' },
    { key: 'banks', title: 'Banks', hint: 'Banks this acquirer can process by net banking.' },
  ];

  getMethod(obj: any, key: any) {
    return obj[key as string];
  }
}
