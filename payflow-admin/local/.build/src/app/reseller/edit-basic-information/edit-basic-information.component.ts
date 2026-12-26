import { Component, Input, ChangeDetectorRef, inject, OnInit, input, output } from '@angular/core';
import { VmsInputComponent } from '../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent } from '../../shared/components/forms-components/vms-select/vms-select.component';
import { FormsModule } from '@angular/forms';
import { VmsButtonComponent } from '../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsToastComponent } from '../../shared/components/notification-components/vms-toast/vms-toast.component';

import { Subject, takeUntil } from 'rxjs';
import { SimpleAccessService } from '../../shared/services/simpleaccess.service';

@Component({
  selector: 'app-edit-basic-information',
  imports: [FormsModule, VmsInputComponent, VmsSelectComponent, VmsButtonComponent, VmsToastComponent],
  templateUrl: './edit-basic-information.component.html',
  styleUrl: './edit-basic-information.component.scss'
})
export class EditBasicInformationComponent implements OnInit {
  // TODO: Skipped for migration because:
  //  Accessor inputs cannot be migrated as they are too complex.
  @Input() set reseller(value: any) {
    this._reseller = value;
    this.cdr.detectChanges();
  }
  get reseller(): any {
    return this._reseller;
  }
  private _reseller: any;

  readonly ruleId = input<string>('');
  readonly statusOptions = input<any[]>([]);
  readonly statusChange = output<any>();
  readonly save = output<void>();
  readonly cancelEvent = output<void>();

  private readonly cdr = inject(ChangeDetectorRef);

  // Toast properties
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;

  ngOnInit() {
    this.simpleAccessService.getData("Reseller Management", "Reseller List").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
      this.cdr.detectChanges();
    });
  }

  // Toast helper methods consolidated to reduce duplication
  private displayToast(message: string, type: 'success' | 'error' | 'warning' | 'info'): void {
    this.toastMessage = message;
    this.toastType = type;
    this.showToast = true;
    this.cdr.detectChanges();
  }

  private showSuccessToast(message: string): void {
    this.displayToast(message, 'success');
  }

  private showErrorToast(message: string): void {
    this.displayToast(message, 'error');
  }

  private showInfoToast(message: string): void {
    this.displayToast(message, 'info');
  }

  onToastClosed(): void {
    this.showToast = false;
  }

  onPhoneChange(value: any) {
    // Ensure phone number updates are detected
    if (this.reseller) {
      this.reseller.phone = value;
      this.cdr.detectChanges();
    }
  }

  onStatusChange(event: any) {
    // Update the reseller status with the selected id
    if (this.reseller && event) {
      this.reseller.status = event.itemName;
    }
    this.showInfoToast(`Status changed to ${event.itemName}`);
    this.statusChange.emit(event);
    this.cdr.detectChanges();
  }

  onSave() {
    // Validate required fields
    if (!this.reseller.name || !this.reseller.contact) {
      this.showErrorToast('Please fill in all required fields (Name and Contact)');
      return;
    }

    this.showInfoToast('Saving reseller information...');
    // TODO: The 'emit' function requires a mandatory void argument
    this.save.emit();
  }

  onCancel() {
    this.showInfoToast('Changes cancelled');
    // TODO: The 'emit' function requires a mandatory void argument
    this.cancelEvent.emit();
  }
}

