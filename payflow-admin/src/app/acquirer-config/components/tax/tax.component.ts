
import { Component, Input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { VmsInputComponent } from '../../../shared/components/forms-components/vms-input/vms-input.component';

@Component({
  selector: 'app-tax',
  imports: [FormsModule, VmsInputComponent],
  templateUrl: './tax.component.html',
  styleUrl: './tax.component.scss'
})
export class TaxComponent {
// TODO: Skipped for migration because:
//  Your application code writes to the input. This prevents migration.
@Input() customer: any;
}
