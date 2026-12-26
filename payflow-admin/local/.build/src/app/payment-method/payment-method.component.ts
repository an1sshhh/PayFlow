import { ChangeDetectorRef, Component, inject, OnInit } from '@angular/core';

import { FormBuilder, FormGroup, Validators, ReactiveFormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';
// Layout Components
import { VmsCardComponent } from '../shared/components/layout-components/vms-card/vms-card.component';
import { VmsTabsComponent } from '../shared/components/layout-components/vms-tabs/vms-tabs.component';
import { CreditCardComponent } from './components/credit-card/credit-card.component';
import { UpiComponent } from './components/upi/upi.component'
import { WalletsComponent } from './components/wallets/wallets.component';
import { BanksComponent } from './components/banks/banks.component';
import { BinNumbersComponent } from './components/bin-numbers/bin-numbers.component';
import { VmsToastComponent } from '../shared/components/notification-components/vms-toast/vms-toast.component';
import { SimpleAccessService } from '../shared/services/simpleaccess.service';
import { Subject, takeUntil } from 'rxjs';


@Component({
  selector: 'app-payment-method',
  imports: [
    ReactiveFormsModule,
    RouterModule,
    VmsCardComponent,
    VmsTabsComponent,
    CreditCardComponent,
    UpiComponent,
    WalletsComponent,
    BanksComponent,
    BinNumbersComponent,
    VmsToastComponent
],
  templateUrl: './payment-method.component.html',
  styleUrls: ['./payment-method.component.scss']
})

export class PaymentMethodComponent implements OnInit {
  partnerForm: FormGroup;
  activeTabIndex = 0;

  //toaster
  showToast = false;
  toastMessage = "";
  toastType: "success" | "error" | "warning" | "info" = "success";

  // Tab configuration
  tabsConfig = [
    { label: 'Debit Card', id: 'debitcard' },
    { label: 'Credit Card', id: 'creditcard' },
    { label: 'UPI', id: 'upi' },
    { label: 'Wallets', id: 'wallets' },
    { label: 'Banks', id: 'banks' },
    { label: 'Bin Numbers Mapping', id: 'bin-map' }
  ];

  // Form options

  partnerTypeOptions = [
    { id: 'individual', itemName: 'Individual' },
    { id: 'corporate', itemName: 'Corporate' },
    { id: 'partnership', itemName: 'Partnership' }
  ];

  partnerCategoryOptions = [
    { id: 'premium', itemName: 'Premium' },
    { id: 'standard', itemName: 'Standard' },
    { id: 'basic', itemName: 'Basic' }
  ];

  aggregatorOptions = [
    { id: 'na', itemName: 'NA' },
    { id: 'aggregator1', itemName: 'Aggregator 1' },
    { id: 'aggregator2', itemName: 'Aggregator 2' }
  ];

  statusOptions = [
    { id: 'active', itemName: 'Active' },
    { id: 'inactive', itemName: 'Inactive' },
    { id: 'pending', itemName: 'Pending' }
  ];
  private readonly cdr = inject(ChangeDetectorRef);
  access = [];

  // eslint-disable-next-line @angular-eslint/prefer-inject
  constructor(private readonly fb: FormBuilder) {
    this.partnerForm = this.fb.group({
      // Details tab
      partnerName: ['', Validators.required],
      partnerAggregator: ['na', Validators.required],
      status: ['active', Validators.required],
      tierAvailable: [false],
      partnerType: ['', Validators.required],
      partnerCategory: ['', Validators.required],
      registrationNumber: ['', Validators.required],
      legalEntityName: ['', Validators.required],
      sector: ['', Validators.required],
      registrationCountry: ['', Validators.required],
      yearlyGrossRevenue: ['', Validators.required],
      loyaltyProgramMembers: ['', Validators.required],
      websiteUrl: ['', [Validators.required, Validators.pattern(/^https?:\/\/.+/)]],
      businessDescription: [''],

      // Contact Info tab
      contactPersonName: ['', Validators.required],
      contactEmail: ['', [Validators.required, Validators.email]],
      contactPhone: ['', Validators.required],
      address: ['', Validators.required],
      city: ['', Validators.required],
      state: ['', Validators.required],
      zipCode: ['', Validators.required],
      country: ['', Validators.required]
    });
  }
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);


  ngOnInit(): void {
    this.simpleAccessService.getData("Masters", "Payment Methods").pipe(takeUntil(this.destroy$)).subscribe(data => {

      this.access = data.access;

    });
  }

  onSubmit(): void {
    if (this.partnerForm.valid) {

      this.showSuccessToast("Payment method settings saved successfully");
    } else {

      this.markFormGroupTouched(this.partnerForm);
    }
  }

  onCancel(): void {
    this.partnerForm.reset();
    this.activeTabIndex = 0;
    this.showSuccessToast("Form cancelled and reset");
  }

  private markFormGroupTouched(formGroup: FormGroup): void {
    Object.keys(formGroup.controls).forEach(key => {
      const control = formGroup.get(key);
      control?.markAsTouched();
    });
  }

  private showSuccessToast(message: string): void {
    this.showToast = false; // Reset first

    // Use setTimeout to ensure proper rendering
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = "success";
      this.showToast = true;
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 10);
  }

  private showErrorToast(message: string): void {
    this.showToast = false; // Reset first

    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = "error";
      this.showToast = true;
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 10);
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }

  onSaveResult(event: { status: boolean; message: string }) {
    if (event.status) {
      this.showSuccessToast(event.message);
    } else {
      this.showErrorToast(event.message);
    }
  }
}



