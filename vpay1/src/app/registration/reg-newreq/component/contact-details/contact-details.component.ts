import { Component, computed, inject, input } from '@angular/core';

import { PfTableColumn, PfTableComponent } from '../../../../shared/components';
import { RegistrationContact, RegistrationDetail } from '../../reg-newreq.models';
import { RegNewreqService } from '../../reg-newreq.service';

/** Contact Person Details tab: the registration's contact people (read-only). */
@Component({
  selector: 'app-contact-details',
  standalone: true,
  imports: [PfTableComponent],
  templateUrl: './contact-details.component.html',
  styleUrls: ['./contact-details.component.scss'],
})
export class ContactDetailsComponent {
  readonly registrationData = input<RegistrationDetail | null>(null);

  private readonly service = inject(RegNewreqService);

  protected readonly contacts = computed(() => this.service.contacts(this.registrationData()));

  protected readonly columns: PfTableColumn<RegistrationContact>[] = [
    { key: 'name', label: 'Name' },
    { key: 'designation', label: 'Designation' },
    { key: 'phone_number', label: 'Phone number' },
    { key: 'email_id', label: 'Email ID' },
  ];
}
