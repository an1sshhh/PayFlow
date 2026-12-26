import { Component, OnInit, OnChanges, SimpleChanges, inject, ChangeDetectorRef, input, output } from '@angular/core';
import { EditMerchentMappingComponent } from '../edit-merchent-mapping/edit-merchent-mapping.component';
import { EditBasicInformationComponent } from '../edit-basic-information/edit-basic-information.component';
import { TdrSettingComponent } from '../tdr-setting/tdr-setting.component';

import { FormsModule } from '@angular/forms';
import { VmsTabsComponent } from '../../shared/components/layout-components/vms-tabs/vms-tabs.component';
import { VmsButtonComponent } from '../../shared/components/forms-components/vms-button/vms-button.component';
import { ApiService } from '../../shared/services/api.service';
import { environment } from '../../../environments/environment';
import { VmsToastComponent } from '../../shared/components/notification-components/vms-toast/vms-toast.component';
import { Subject, takeUntil } from 'rxjs';
import { SimpleAccessService } from '../../shared/services/simpleaccess.service';
import { VmsSpinnerComponent } from '../../shared/components/ui-components/vms-spinner/vms-spinner.component';
@Component({
  selector: 'app-edit-reseller',
  imports: [
    FormsModule,
    VmsTabsComponent,
    VmsButtonComponent,
    EditBasicInformationComponent,
    EditMerchentMappingComponent,
    TdrSettingComponent,
    VmsSpinnerComponent,
    VmsToastComponent
],
  templateUrl: './edit-reseller.component.html',
  styleUrl: './edit-reseller.component.scss'
})

export class EditResellerComponent implements OnInit, OnChanges {
  constructor(private readonly apiService: ApiService, private readonly cd: ChangeDetectorRef) { }
  readonly ruleId = input<string>('');
  readonly selectedRuleData = input<any>();
  readonly save = output<void>();
  readonly cancelEvent = output<void>();

  isLoading: boolean = true;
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
  addedMerchants: any[] = [];
  selectedMerchantIds: any[] = [];
  reseller: any = {
    rid: '',
    name: '',
    email: '',
    contact: '',
    website: '',
    address: '',
    status: 'Approved',
    merchants: [] as string[]
  };
  tdrSettings: any = {};

  // Toast properties
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;

  // Track data readiness
  private merchantOptionsLoaded = false;
  private resellerDataLoaded = false;

  private updateLoadingState(): void {
    this.isLoading = !(this.merchantOptionsLoaded && this.resellerDataLoaded);
  }

  private resetTabsState(): void {
    // Hide tabs momentarily to force component recreation
    this.showTabs = false;

    // Reset tab indices
    this.activeTabIndex = 0;

    // Force change detection and then show tabs again
    this.cd.detectChanges();

    // Show tabs again after brief delay to ensure component is recreated
    setTimeout(() => {
      this.showTabs = true;
      this.cd.detectChanges();
    }, 0);
  }

  ngOnInit() {
    // Reset tab to first tab every time component initializes
    this.activeTabIndex = 0;

    // Start in loading until both API and input data arrive
    this.isLoading = true;
    this.merchantOptionsLoaded = false;

    this.apiService.get(environment.apiUrl + '/merchant/merchant/getMerchantList').subscribe({
      next: (res: unknown) => {
        const data = (res as { data?: { _id: string; name: string }[] }).data ?? [];
        this.merchantOptions = data.map((merchant) => ({ id: merchant._id, itemName: merchant.name }));
        this.merchantOptionsLoaded = true;
        // Ensure table is populated after options arrive
        this.syncMerchantsWithOptions();
        this.updateLoadingState();
        this.cd.detectChanges();
      },
      error: (err: unknown) => {
        console.error('Error loading merchant list:', err);
        // Consider API responded (error), allow UI to proceed
        this.merchantOptionsLoaded = true;
        this.updateLoadingState();
        this.cd.detectChanges();
      }
    });

    this.simpleAccessService.getData("Reseller Management", "Reseller List").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
      this.cd.detectChanges();
    });
  }

  // Show spinner briefly on tab change
  onTabChange(index: number) {
    this.isLoading = true;
    this.activeTabIndex = index;
    setTimeout(() => {
      this.isLoading = false;
      this.cd.detectChanges();
    }, 400);
  }

  ngOnChanges(changes: SimpleChanges): void {
    // Reset tab to first tab whenever the modal input data changes
    if (changes['selectedRuleData'] || changes['ruleId']) {
      this.resetTabsState();
    }

    // If reseller data not yet available, keep loading and exit early
    const selectedRuleData = this.selectedRuleData();
    if (!selectedRuleData) {
      this.resellerDataLoaded = false;
      this.updateLoadingState();
      return;
    }

    this.reseller = {
      rid: selectedRuleData.rid || '',
      name: selectedRuleData.name || '',
      email: selectedRuleData.email || '',
      contact: selectedRuleData.contact || '',
      website: selectedRuleData.website || '',
      address: selectedRuleData.address || '',
      status: selectedRuleData.status || 'Approved',
      merchants: (selectedRuleData.merchants || []).map((id: string) => String(id))
    };

    // Initialize TDR settings from selected rule data
    this.tdrSettings = {
      services: selectedRuleData.services || {},
      payout_services: selectedRuleData.payout_services || {}
    };

    // Mark reseller data as loaded, then sync merchants
    this.resellerDataLoaded = true;
    this.syncMerchantsWithOptions();
    this.updateLoadingState();
  }

  onStatusChange(event: any) {
    this.reseller.status = event.id;
  }

  onMerchantSelect(selectedIds: string[]) {
    // Only update selectedMerchantIds, do not add to table yet
    this.selectedMerchantIds = selectedIds;
  }

  addMerchant(selectedIds: string[]) {
    // Add selected merchants to the table when Add button is clicked
    const newMerchants = selectedIds.filter(id => !this.addedMerchants.some(m => m.id === id));
    newMerchants.forEach(id => {
      const merchantObj = this.merchantOptions.find(m => m.id === id);
      if (merchantObj) {
        this.addedMerchants.push(merchantObj);
      }
    });
    this.reseller.merchants = this.addedMerchants.map(m => m.id);
    // Optionally clear selectedMerchantIds after adding
    this.selectedMerchantIds = [];
    this.cd.detectChanges();
  }

  removeMerchant(index: number) {
    this.addedMerchants.splice(index, 1);
    this.reseller.merchants = this.addedMerchants.map(m => m.id);
    this.selectedMerchantIds = [...this.addedMerchants];
  }

  onTdrSettingsChange(tdrData: any) {
    this.tdrSettings = tdrData.tdrSettings || this.tdrSettings;
    if (tdrData.services) {
      this.tdrSettings.services = tdrData.services;
    }
    if (tdrData.payout_services) {
      this.tdrSettings.payout_services = tdrData.payout_services;
    }
  }

  // Toast helper methods following status-codes pattern
  private showSuccessToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'success';
    this.showToast = true;
    this.cd.detectChanges();
  }

  private showErrorToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'error';
    this.showToast = true;
    this.cd.detectChanges();
  }

  private showInfoToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'info';
    this.showToast = true;
    this.cd.detectChanges();
  }

  onToastClosed(): void {
    this.showToast = false;
  }

  create() {
    // Map status back to letter code before saving
    const statusReverseMapping: { [key: string]: string } = {
      'Approved': 'A',
      'Suspended': 'S',
      'Registered': 'N',
      'Rejected': 'R',
      'A': 'A',
      'S': 'S',
      'N': 'N',
      'R': 'R'
    };

    // Extract status value - handle both object and string formats
    let statusValue = this.reseller.status;
    if (typeof statusValue === 'object' && statusValue !== null) {
      statusValue = statusValue.id || statusValue.itemName;
    }

    const payload: any = {
      rid: this.reseller.rid,
      name: this.reseller.name,
      email: this.reseller.email,
      contact: this.reseller.contact, // Map phone back to contact for API
      website: this.reseller.website,
      address: this.reseller.address,
      status: statusReverseMapping[statusValue] || statusValue,
      merchants: this.reseller.merchants
    };

    // Include TDR settings (services/payout_services) if available
    if (this.tdrSettings?.services) {
      payload.services = this.tdrSettings.services;
    }
    if (this.tdrSettings?.payout_services) {
      payload.payout_services = this.tdrSettings.payout_services;
    }

    this.apiService.put(
      environment.apiUrl + '/base/update/reseller/' + this.ruleId(),
      payload
    ).subscribe({
      next: (response) => {

        this.showSuccessToast('Reseller updated successfully');
        // TODO: The 'emit' function requires a mandatory void argument
        this.save.emit();
        this.cd.detectChanges();
      },
      error: (err) => {
        console.error('Error updating reseller:', err);
        console.error('Error status:', err.status);
        console.error('Error message:', err.error?.message || err.message);

        // Show more specific error message
        const errorMessage = err.error?.message || err.message || 'Failed to update reseller. Please try again.';
        this.showErrorToast(errorMessage);
      }
    });
  }

  onCancel() {
    this.showInfoToast('Edit cancelled');
    // TODO: The 'emit' function requires a mandatory void argument
    this.cancelEvent.emit();
  }

  private syncMerchantsWithOptions(): void {
    // If editing, initialize addedMerchants from reseller.merchants
    if (this.reseller.merchants && this.reseller.merchants.length > 0) {
      this.addedMerchants = this.merchantOptions.filter(opt => this.reseller.merchants.includes(opt.id));
      this.selectedMerchantIds = [...this.reseller.merchants];
    } else {
      this.addedMerchants = [];
      this.selectedMerchantIds = [];
    }
  }
}


