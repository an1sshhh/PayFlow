import { Component, input } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';

import { PfFieldGroupComponent, PfInputComponent } from '../../../shared/components';
import { AcquirerForm } from '../edit-acquirer/acquirer-form';

/** "Other Settings" tab: the amount limits of one payment routed to this acquirer. */
@Component({
  selector: 'app-other',
  standalone: true,
  imports: [ReactiveFormsModule, PfFieldGroupComponent, PfInputComponent],
  templateUrl: './other.component.html',
  styleUrls: ['./other.component.scss'],
})
export class OtherComponent {
  readonly form = input.required<AcquirerForm>();
}
