import { Component, OnInit, OnChanges, SimpleChanges, inject, ChangeDetectorRef, input, output } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { VmsButtonComponent } from '../../shared/components/forms-components/vms-button/vms-button.component';
import { ApiService } from '../../shared/services/api.service';
import { environment } from '../../../environments/environment';
import { VmsTabsComponent } from '../../shared/components/layout-components/vms-tabs/vms-tabs.component';
import { MerchantMappingComponent } from '../merchant-mapping/merchant-mapping.component';
import { BasicInformationComponent } from '../basic-information/basic-information.component';
import { TdrSettingComponent } from '../tdr-setting/tdr-setting.component';
import { VmsToastComponent } from '../../shared/components/notification-components/vms-toast/vms-toast.component';
import { SimpleAccessService } from '../../shared/services/simpleaccess.service';
import { Subject, takeUntil } from 'rxjs';
@Component({
  selector: 'app-add-reseller',
  imports: [FormsModule, VmsButtonComponent, VmsTabsComponent, MerchantMappingComponent, BasicInformationComponent, TdrSettingComponent, VmsToastComponent],
  templateUrl: './add-reseller.component.html',
  styleUrls: ['./add-reseller.component.scss']
})
export class AddResellerComponent implements OnInit, OnChanges {
  addedMerchants: any[] = [];
  selectedMerchantIds: any[] = [];
  editAccess: boolean = false;
  constructor(private readonly apiService: ApiService, private readonly cdr: ChangeDetectorRef) { }
  readonly ruleId = input<any>();
  readonly selectedRuleData = input<any>();
  readonly modalKey = input<number>(0);
  readonly save = output<void>();
  readonly cancelEvent = output<void>();
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);

  tabsList = [
    { label: 'Basic Information' },
    { label: 'Merchant Mapping' },
    { label: 'TDR Setting' }
  ];
  activeTabIndex = 0;
  showTabs = true; // Control tabs visibility for forced re-rendering
  statusOptions = [
    { id: 'A', itemName: 'Approved' },
    { id: 'S', itemName: 'Suspended' },
    { id: 'N', itemName: 'Registered' },
    { id: 'R', itemName: 'Rejected' },
  ];
  merchantOptions: any[] = [];
  reseller = {
    rid: '',
    name: '',
    email: '',
    contact: '',
    website: '',
    address: '',
    password: '',
    status: '',
    merchants: [] as any[],
    services: {} as any,
    payout_services: {} as any
  };
  selectedTdrType: string | null = null;
  tdrSettings: { [key: string]: any } = {
    upi: {
      above: 0,
      aboveCharge: 0,
      abovePercent: '%',
      below: 0,
      belowCharge: 0,
      belowPercent: '%',
      fixedFee: 0,
      gst: 0
    },
    wallet: { percentage: 0, fixedFee: 0, taxPercentage: 0 },
    netbanking: { percentage: 0, fixedFee: 0, taxPercentage: 0 },
    creditcard: { percentage: 0, fixedFee: 0, taxPercentage: 0 },
    debitcard: { percentage: 0, fixedFee: 0, taxPercentage: 0 },
    imps: { percentage: 0, fixedFee: 0, taxPercentage: 0 },
    neft: { percentage: 0, fixedFee: 0, taxPercentage: 0 },
    rtgs: { percentage: 0, fixedFee: 0, taxPercentage: 0 }
  };

  // Toast properties
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  ngOnInit() {
    // Reset component state completely
    this.resetComponentState();

    this.loadMerchantList();
    const selectedRuleData = this.selectedRuleData();
    if (selectedRuleData) {
      this.reseller = { ...selectedRuleData };
      // Initialization of addedMerchants and selectedMerchantIds moved to loadMerchantList
    }
    this.simpleAccessService.getData("Reseller Management", "Reseller List").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
    });
  }

  private resetComponentState(): void {
    // Hide tabs momentarily to force component recreation
    this.showTabs = false;
    let randomstring = "";

    // Reset tab to first tab
    this.activeTabIndex = 0;

    // Reset form data
    this.reseller = {
      rid: "",
      name: "",
      email: "",
      website: "",
      address: "",
      contact: "",
      password: randomstring,
      status: "",
      merchants: [],
      services: {},
      payout_services: {}
    };

    // Reset merchant data
    this.addedMerchants = [];
    this.selectedMerchantIds = [];

    // Reset TDR data
    this.selectedTdrType = null;

    // Reset toast
    this.showToast = false;

    // Force change detection and then show tabs again
    this.cdr.detectChanges();

    // Show tabs again after brief delay to ensure component is recreated
    setTimeout(() => {
      this.showTabs = true;
      this.cdr.detectChanges();
    }, 0);
  }

  ngOnChanges(changes: SimpleChanges): void {
    // Reset component state whenever the modal input data changes or modal is reopened
    if (changes['selectedRuleData'] || changes['ruleId'] || changes['modalKey']) {
      this.resetComponentState();
    }
  }
  loadMerchantList() {
    this.apiService.get(environment.apiUrl + '/merchant/merchant/getMerchantList').subscribe({
      next: (res: any) => {
        this.merchantOptions = (res.data || []).map((merchant: any) => ({
          id: merchant._id,
          itemName: merchant.name
        }));

        // If editing, initialize addedMerchants from reseller.merchants
        if (this.reseller.merchants && this.reseller.merchants.length > 0) {
          // Handle both array of IDs and array of objects
          const merchantIds = this.reseller.merchants.map((m: any) =>
            typeof m === 'object' ? (m._id || m.id) : m
          );

          this.addedMerchants = this.merchantOptions.filter(opt =>
            merchantIds.includes(opt.id)
          );

          // Ensure reseller.merchants contains only IDs
          this.reseller.merchants = merchantIds;
          this.selectedMerchantIds = [];
        } else {
          this.addedMerchants = [];
          this.selectedMerchantIds = [];
        }

        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error('Error loading merchant list:', err);
      }
    });
  }

  onStatusChange(event: any) {
    this.reseller.status = event.id;
  }

  onMerchantSelect(event: any) {
    // Ensure we store only IDs, not objects
    this.selectedMerchantIds = Array.isArray(event)
      ? event.map(item => typeof item === 'object' ? item.id : item)
      : [typeof event === 'object' ? event.id : event];

  }

  addMerchant() {
    // Ensure selectedMerchantIds contains only IDs, not objects
    const merchantIds = this.selectedMerchantIds.map(id =>
      typeof id === 'object' ? id.id : id
    );

    merchantIds.forEach(id => {
      const merchantObj = this.merchantOptions.find(m => m.id === id);
      if (merchantObj && !this.addedMerchants.some(m => m.id === merchantObj.id)) {
        this.addedMerchants.push(merchantObj);
      }
    });

    // Always store only IDs in reseller.merchants
    this.reseller.merchants = this.addedMerchants.map(m => m.id);
    this.selectedMerchantIds = [];
    this.cdr.detectChanges();
  }

  removeMerchant(index: number) {
    this.addedMerchants.splice(index, 1);
    // Always store only IDs in reseller.merchants
    this.reseller.merchants = this.addedMerchants.map(m => m.id);
    // Clear selected merchant IDs after removal
    this.selectedMerchantIds = [];

    this.cdr.detectChanges();
  }

  selectTdrType = (type: string) => {
    this.selectedTdrType = type;
  };

  onTdrSettingsChange(tdrData: any) {
    this.tdrSettings = tdrData.tdrSettings || this.tdrSettings;
    if (tdrData.services) {
      this.reseller.services = tdrData.services;
    }
    if (tdrData.payout_services) {
      this.reseller.payout_services = tdrData.payout_services;
    }
  }

  get tdrPercentage() {
    return this.selectedTdrType && this.tdrSettings[this.selectedTdrType] ? this.tdrSettings[this.selectedTdrType].percentage : 0;
  }
  set tdrPercentage(value: number) {
    if (this.selectedTdrType && this.tdrSettings[this.selectedTdrType]) {
      this.tdrSettings[this.selectedTdrType].percentage = value;
    }
  }

  get tdrFixedFee() {
    return this.selectedTdrType && this.tdrSettings[this.selectedTdrType] ? this.tdrSettings[this.selectedTdrType].fixedFee : 0;
  }
  set tdrFixedFee(value: number) {
    if (this.selectedTdrType && this.tdrSettings[this.selectedTdrType]) {
      this.tdrSettings[this.selectedTdrType].fixedFee = value;
    }
  }

  get tdrTaxPercentage() {
    return this.selectedTdrType && this.tdrSettings[this.selectedTdrType] ? this.tdrSettings[this.selectedTdrType].taxPercentage : 0;
  }
  set tdrTaxPercentage(value: number) {
    if (this.selectedTdrType && this.tdrSettings[this.selectedTdrType]) {
      this.tdrSettings[this.selectedTdrType].taxPercentage = value;
    }
  }

  create() {
    // Validate required fields
    if (!this.reseller.name || !this.reseller.email) {
      this.showErrorToast('Please fill in all required fields (Name and Email)');
      return;
    }

    // Ensure merchants contains only IDs, not objects
    const merchantIds = this.addedMerchants.map(m =>
      typeof m === 'object' ? m.id : m
    );

    // Create a clean copy of reseller data and ensure status is a string
    const resellerData = {
      ...this.reseller,
      status: typeof this.reseller.status === 'object' ? (this.reseller.status as any).id : this.reseller.status,
      merchants: merchantIds // Send only IDs
    };

    // Send reseller object to backend using /base/create
    const payload = {
      model: 'reseller',
      data: resellerData
    };
    this.apiService.post('/base/create', payload).subscribe({
      next: (res) => {
        this.showSuccessToast('Reseller created successfully!');

        // Small delay to show toast before closing modal
        setTimeout(() => {
          // TODO: The 'emit' function requires a mandatory void argument
          this.save.emit();
          this.cdr.detectChanges();
        }, 1000);
      },
      error: (err) => {
        console.error('Error creating reseller:', err);
        const errorMessage = err?.error?.message || 'Failed to create reseller. Please try again.';
        this.showErrorToast(errorMessage);
      }
    });
  }

  onCancel() {
    this.showInfoToast('Create cancelled');
    // TODO: The 'emit' function requires a mandatory void argument
    this.cancelEvent.emit();
  }

  // Toast methods
  private showSuccessToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'success';
    this.showToast = true;
    this.cdr.detectChanges();
  }

  private showErrorToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'error';
    this.showToast = true;
    this.cdr.detectChanges();
  }

  private showInfoToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'info';
    this.showToast = true;
    this.cdr.detectChanges();
  }

  onToastClosed(): void {
    this.showToast = false;
  }
}


