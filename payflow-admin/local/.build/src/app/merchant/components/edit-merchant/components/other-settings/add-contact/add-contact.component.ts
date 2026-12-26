import { Component, inject, OnInit, input, output } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { VmsButtonComponent } from '../../../../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsInputComponent } from '../../../../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsTextAreaComponent } from '../../../../../../shared/components/forms-components/vms-text-area/vms-text-area.component';
import { ApiService } from '../../../../../../shared/services/api.service';
import { environment } from '../../../../../../../environments/environment';
import { Subject, takeUntil } from 'rxjs';
import { SimpleAccessService } from '../../../../../../shared/services/simpleaccess.service';

interface Contact {
  name: string;
  contact: string;
  emailId: string;
}

interface Customer {
  _id: string;
  more_contact?: Contact[];
}

@Component({
  selector: 'app-add-contact',
  imports: [
    FormsModule,
    VmsButtonComponent,
    VmsInputComponent,
    VmsTextAreaComponent
],
  templateUrl: './add-contact.component.html',
  styleUrl: './add-contact.component.scss'
})
export class AddContactComponent implements OnInit {
  readonly merchantId = input('');
  readonly closeModal = output<void>();

  private readonly apiService = inject(ApiService);

  // Component state
  isLoading = false;
  customer: Customer = { _id: '', more_contact: [] };
  contacts: Contact[] = [];
  count = 0;
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;

  ngOnInit(): void {
    this.loadCustomer();
    this.simpleAccessService.getData("Merchant Management", "Merchant List").pipe(takeUntil(this.destroy$)).subscribe(data => {
    
      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
    });
  }

  // Add new contact method matching old code
  addNewContact(): void {
    this.contacts.unshift({
      name: '',
      contact: '',
      emailId: ''
    });
    this.count = this.contacts.length;
  }

  // Remove contact method
  removeContact(index: number): void {
    this.contacts.splice(index, 1);
    this.count = this.contacts.length;
  }

  // Save method matching old code structure
  save(): void {
    this.isLoading = true;

    const data = {
      _id: this.customer._id,
      more_contact: this.contacts
    };

    this.apiService.post(`${environment.apiUrl}/base/create`, {
      data: data,
      model: 'merchant'
    }).subscribe({
      next: (response: any) => {
     
        this.isLoading = false;
        if (response.status !== false) {
          // TODO: The 'emit' function requires a mandatory void argument
          this.closeModal.emit();
        }
      },
      error: (error: Error) => {
        console.error('Error saving contacts:', error);
        this.isLoading = false;
      }
    });
  }

  // Load customer method matching old code
  loadCustomer(): void {
    const merchantId = this.merchantId();
    if (!merchantId) {
      return;
    }

    this.isLoading = true;

    this.apiService.get(`${environment.apiUrl}/merchant/others/byid/${merchantId}`).subscribe({
      next: (response: any) => {
        this.isLoading = false;
        this.customer = response.data;

        if (this.customer.more_contact) {
          this.contacts = [...this.customer.more_contact];
          this.count = this.contacts.length;
        } else {
          this.contacts = [];
          this.count = 0;
        }
      },
      error: (error: Error) => {
        console.error('Error loading customer:', error);
        this.isLoading = false;
      }
    });
  }

  // Cancel method
  cancel(): void {
    // TODO: The 'emit' function requires a mandatory void argument
    this.closeModal.emit();
  }
}
