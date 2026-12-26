import { CommonModule } from '@angular/common';
import { Component, Input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { VmsCheckboxComponent } from '../../../shared/components/forms-components/vms-checkbox/vms-checkbox.component';

@Component({
  selector: 'app-services-mapping',
  imports: [CommonModule, FormsModule, VmsCheckboxComponent],
  templateUrl: './services-mapping.component.html', // NOSONAR
  styleUrl: './services-mapping.component.scss'
})
export class ServicesMappingComponent {
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() customer: any;

  getMethod(obj: any, key: any) {
    return obj[key as string];
  }
}
