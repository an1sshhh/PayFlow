import { Component, ChangeDetectorRef, OnChanges, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { VmsSelectComponent } from '../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsButtonComponent } from '../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsTextAreaComponent } from '../../shared/components/forms-components/vms-text-area/vms-text-area.component';
import { ApiService } from '../../shared/services/api.service';
import { environment } from '../../../environments/environment';
import { VmsCheckboxComponent } from '../../shared/components/forms-components/vms-checkbox/vms-checkbox.component';
@Component({
  selector: 'app-status-change',
  standalone: true,
  imports: [FormsModule,
    VmsSelectComponent,
    VmsButtonComponent,
    VmsTextAreaComponent,
    VmsCheckboxComponent
  ],
  templateUrl: './status-change.component.html',
  styleUrl: './status-change.component.scss'
})
export class StatusChangeComponent implements OnChanges {
  constructor(private readonly apiService: ApiService, private readonly cdr: ChangeDetectorRef) { }
  readonly id = input<number | null>(null);
  readonly webhook = input<any>();
  readonly selectedData = input<any>();
  readonly close = output<void>(); //NOSONAR
  readonly onSave = output<any>(); //NOSONAR

  ngOnChanges() {
    const selectedData = this.selectedData();
    if (selectedData && selectedData.row && selectedData.row.status) { // NOSONAR
      const currentStatus = selectedData.row.status;


      // Find the matching status option based on the status string (case-insensitive)
      const matchedStatus = this.statusOptions.find(
        option => option.status.toLowerCase() === currentStatus.toLowerCase()
      );

      if (matchedStatus) {
        // Set selected to the full option object (id and itemName)
        this.selected = { id: matchedStatus.id, itemName: matchedStatus.itemName };
        this.status = matchedStatus.status;

      } else {
        // If status not found in options, try to add it dynamically or set default
        console.warn('Status not found in dropdown options:', currentStatus);

        // Try to create a friendly name from the status code
        const friendlyName = currentStatus
          .split('_')
          .map((word: string) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
          .join(' ');

        // Add the status to options dynamically
        const newOption = {
          id: this.statusOptions.length + 1,
          itemName: friendlyName,
          status: currentStatus
        };
        this.statusOptions.push(newOption);

        // Set it as selected
        this.selected = { id: newOption.id, itemName: newOption.itemName };
        this.status = newOption.status;

      }
    }
  }

  selected: any;

  callpudateStatus = false;
  statusOptions = [
    { id: 1, itemName: 'Captured', status: 'CAPTURED' },
    { id: 2, itemName: 'Failed', status: 'FAIL' },
    { id: 3, itemName: 'Pending', status: 'PENDING' },
    { id: 4, itemName: 'Refunded', status: 'REFUNDED' },
    { id: 5, itemName: 'Partially Refunded', status: 'PARTIAL_REFUNDED' },
    { id: 6, itemName: 'Refund Pending', status: 'REFUND_PENDING' },
    { id: 7, itemName: 'In Progress', status: 'INPROGRESS' },
    { id: 8, itemName: 'Initiated', status: 'INITIATED' },
    { id: 9, itemName: 'Processing', status: 'PROCESSING' },
    { id: 10, itemName: 'Authorized', status: 'AUTHORIZED' },
    { id: 11, itemName: 'Cancelled', status: 'CANCELLED' },
    { id: 12, itemName: 'Expired', status: 'EXPIRED' },
    { id: 13, itemName: 'Declined', status: 'DECLINED' },
    { id: 14, itemName: 'Refund Failed', status: 'REFUND_FAILED' },
    { id: 15, itemName: 'Chargeback', status: 'CHARGEBACK' },
    { id: 16, itemName: 'Success', status: 'SUCCESS' },
    { id: 17, itemName: 'Successful', status: 'SUCCESSFUL' }
  ];
  status: string = '';
  note: string = '';
  callwebhook: boolean = false;
  url = environment.apiUrl;


  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  changeStatus() {
    this.callpudateStatus = true;
  }

  onStatusChange(event: any) {
    // Find the status code from the selected option
    const selectedOption = this.statusOptions.find(
      option => option.id === event.id || option.itemName === event.itemName
    );

    if (selectedOption) {
      this.status = selectedOption.status; // Use the status code (e.g., 'CAPTURED')
      this.selected = event; // Keep the full selected object
    }
  }
  saveStatus() {

    const payload = {
      id: this.selectedData().row.id,
      status: this.status,
      message: this.note,
      webhook: this.callwebhook
    };
    this.apiService.post(this.url + '/base/transaction/status/update', payload).subscribe(
      (response) => {
        this.onSave.emit({ status: true, message: 'Status updated successfully' });
        this.resetForm();
        // TODO: The 'emit' function requires a mandatory void argument
        this.close.emit();
        this.cdr.detectChanges();

      }
    );
  }
  callUpdateStatus() {
    // TODO: The 'emit' function requires a mandatory void argument
    this.close.emit();
    this.resetForm();
    this.cdr.detectChanges();
  }
  resetForm() {
    this.callpudateStatus = false;
    this.status = '';
    this.note = '';
    this.callwebhook = false;
  }

  private showSuccessToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'success';
    this.showToast = true;
    this.cdr.detectChanges();
  }
  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }

  private showErrorToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'error';
    this.showToast = true;
    this.cdr.detectChanges();
  }
}