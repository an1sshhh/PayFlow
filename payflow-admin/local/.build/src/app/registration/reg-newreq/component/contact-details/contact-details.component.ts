import { Component, OnInit, OnChanges, SimpleChanges, input } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { VmsInputComponent } from '../../../../shared/components/forms-components/vms-input/vms-input.component';

@Component({
  selector: 'app-contact-details',
  standalone: true,
  imports: [
    FormsModule,
    VmsInputComponent
],
  templateUrl: './contact-details.component.html',
  styleUrl: './contact-details.component.scss'
})
export class ContactDetailsComponent implements OnInit, OnChanges {
  readonly registrationData = input<any>(null);

  contactsData: any[] = [];

  tableColumns = [
    { key: 'name', label: 'Name' },
    { key: 'designation', label: 'Designation' },
    { key: 'phone_number', label: 'Phone Number' },
    { key: 'email_id', label: 'Email ID' }
  ];

  ngOnInit(): void {
    this.loadContactData();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['registrationData']?.currentValue) {
      this.loadContactData();
    }
  }

  private loadContactData(): void {
    const registrationData = this.registrationData();
    if (registrationData?.contacts) {
      // If contacts is a string, parse it as JSON
      if (typeof registrationData.contacts === 'string') {
        try {
          this.contactsData = JSON.parse(registrationData.contacts);
        } catch (error) {
          console.error('Error parsing contacts data:', error);
          this.contactsData = [];
        }
      } else if (Array.isArray(registrationData.contacts)) {
        this.contactsData = [...registrationData.contacts];
      } else {
        this.contactsData = [];
      }
    } else {
      // Default empty contact if no data
      this.contactsData = [{
        name: '',
        designation: '',
        phone_number: '',
        email_id: ''
      }];
    }
  }
}