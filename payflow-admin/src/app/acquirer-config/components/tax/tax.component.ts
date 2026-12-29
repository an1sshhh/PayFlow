
import { Component, Input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PfInputComponent } from '../../../ui';

@Component({
  selector: 'app-tax',
  imports: [FormsModule, PfInputComponent],
  templateUrl: './tax.component.html',
  styleUrl: './tax.component.scss'
})
export class TaxComponent {
// TODO: Skipped for migration because:
//  Your application code writes to the input. This prevents migration.
@Input() customer: any;
}
