import { Component, Input, input, output } from '@angular/core';
import { VmsInputComponent } from '../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent } from '../../shared/components/forms-components/vms-select/vms-select.component';
import { FormsModule } from '@angular/forms';

@Component({
  selector: 'app-basic-information',
  imports: [FormsModule, VmsInputComponent, VmsSelectComponent],
  templateUrl: './basic-information.component.html',
  styleUrl: './basic-information.component.scss'
})
export class BasicInformationComponent {
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() reseller: any;
  readonly statusOptions = input<any[]>([]);
  readonly statusChange = output<any>();

  onFieldChange() {
   
  }
}
