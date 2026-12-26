/* eslint-disable @typescript-eslint/no-explicit-any */
import { Component, Input, OnInit, inject, ChangeDetectorRef } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { VmsCardComponent } from '../../../../../shared/components/layout-components/vms-card/vms-card.component';
import { VmsFieldGroupComponent } from '../../../../../shared/components/forms-components/vms-field-group/vms-field-group.component';
import { VmsButtonComponent } from '../../../../../shared/components/forms-components/vms-button/vms-button.component';
import { ApiService } from '../../../../../shared/services/api.service';
import { VmsModalComponent } from '../../../../../shared/components/layout-components/vms-modal/vms-modal.component';
import { VmsInputComponent } from "../../../../../shared/components/forms-components/vms-input/vms-input.component";
import { VmsSelectComponent, VmsSelectOption } from "../../../../../shared/components/forms-components/vms-select/vms-select.component";
import { VmsCheckboxComponent } from "../../../../../shared/components/forms-components/vms-checkbox/vms-checkbox.component";
import { environment } from "../../../../../../environments/environment";
import { Subject, takeUntil } from 'rxjs';
import { SimpleAccessService } from '../../../../../shared/services/simpleaccess.service';
import { VmsSpinnerComponent } from '../../../../../shared/components/ui-components/vms-spinner/vms-spinner.component';
import { VmsToastComponent } from '../../../../../shared/components/notification-components/vms-toast/vms-toast.component';
import { VmsSwitchComponent } from '../../../../../shared/components/forms-components/vms-switch/vms-switch.component';
import { TestBookingModalComponent } from '../test-booking-modal/test-booking-modal.component';



interface Acquirer {
  _id: string;
  id: string;
  identifier: string;
  code: string;
  name: string;
  credential: any;
  type: string;
  pay_type: string;
}


interface TabData {
  id: string;
  label: string;
  active?: boolean;
}



@Component({
  selector: 'app-acquirer-merchant',
  standalone: true,
  imports: [
    FormsModule,
    VmsCardComponent,
    VmsFieldGroupComponent,
    VmsButtonComponent,
    VmsCheckboxComponent,
    VmsInputComponent,
    VmsSelectComponent,
    VmsModalComponent,
    VmsSpinnerComponent,
    VmsToastComponent,
    VmsSwitchComponent,
    TestBookingModalComponent
],
  templateUrl: './acquirer-merchant.component.html',
  styleUrl: './acquirer-merchant.component.scss'
})
export class AcquirerMerchantComponent implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly ApiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);

  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() merchantId = '';
  API_URL = environment.apiUrl;


  // Sample data - remove bindings for pure component structure
  acquirerTabs: TabData[] = [
    { id: 'payin', label: 'PAY-IN', active: true },
    { id: 'payout', label: 'PAY-OUT' },
    { id: 'qr', label: 'QR Code' },
    { id: 'bank', label: 'Bank Transfer' }
  ];

  acquirerOptions: VmsSelectOption[] = [];
  payinAcquirerOptions: VmsSelectOption[] = [];
  payoutAcquirerOptions: VmsSelectOption[] = [];
  acquirerList: Acquirer[] = [];
  isLoading$ = false;
  activeTab = 'payin';
  acquirerDowntimeStatus: Record<string, boolean> = {};
  pendingDowntimeChanges: Record<string, boolean> = {}; // Track changes to be saved
  pendingAction: string = 'Update'; // Track the intended action for activity logging

  customer: any = {
    acquirers: [],
    payout_acquirers: []
  };
  change_acquirer: { name: string; proprity: number }[] = [];

  acquirecredentials: { code: string; value: string }[] = [];
  payout_acquirecredentials: { code: string; value: string }[] = [];
  selectedacq = '';
  payout_selectedacq = '';
  selectedacq_type = ''; // Store selected acquirer type
  payout_selectedacq_type = ''; // Store selected payout acquirer type
  payin_allow_refund = true; // Track allow_refund for current payin popup
  payout_allow_refund = true; // Track allow_refund for current payout popup
  payin_session_timeout: number = 0; // Default session timeout for payin
  payout_session_timeout: number = 0; // Default session timeout for payout
  payin_dynamic_descriptor_support = false; // Track dynamic descriptor support for current payin popup
  payinCredTab: 'credentials' | 'permissions' = 'credentials';
  payoutCredTab: 'credentials' | 'permissions' = 'credentials';
  displayCredentials = 'none';
  displayPayoutCredentials = 'none';
  isCredentialsModalVisible = false;
  isPayoutCredentialsModalVisible = false;
  payin_acquirerList: any[] = [];
  payout_acquirerList: any[] = [];
  integrationinfo: any = { payin: {}, payout: {} };

  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;

  // Toast properties
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  // Test Booking Modal properties
  showTestBookingModal = false;


  openCredentialsPopup(cus_acq: any) { // NOSONAR - Complex credential mapping logic


    this.acquirecredentials = [];
    // Ensure selectedacq is the acquirer id (string)
    this.selectedacq = (typeof cus_acq.name === 'string' || typeof cus_acq.name === 'number') ? String(cus_acq.name) : (cus_acq.name?.id ?? cus_acq.name?._id ?? '');

    // Find and store the acquirer type
    const selected_acquirer = this.payin_acquirerList.find((d) => d._id == this.selectedacq);
    this.selectedacq_type = selected_acquirer?.type || '';

    // Load allow_refund for this acquirer (default true)
    this.payin_allow_refund = cus_acq.allow_refund !== undefined && cus_acq.allow_refund !== null
      ? (typeof cus_acq.allow_refund === 'boolean' ? cus_acq.allow_refund : String(cus_acq.allow_refund).toLowerCase() === 'true')
      : true;

    // Load session_timeout from credential object (default 0 minutes)
    this.payin_session_timeout = cus_acq.credential?.session_timeout || 0;

    // Load dynamic_descriptor_support_cred from credential object (default false)
    const ddSupport = cus_acq.credential?.dynamic_descriptor_support_cred;
    this.payin_dynamic_descriptor_support = ddSupport === true || String(ddSupport).toLowerCase() === 'true';

    if (cus_acq.credential && Object.keys(cus_acq.credential).length > 0) { // NOSONAR
      for (const i in cus_acq.credential) { // NOSONAR
        // Skip session_timeout and dynamic_descriptor_support_cred, we handle them separately
        if (i === 'session_timeout' || i === 'dynamic_descriptor_support_cred') continue;
        
        this.acquirecredentials.push({
          code: i,
          value: cus_acq.credential[i]
        });
      }
      this.acquirecredentials.push({
        code: 'redirection_url',
        value: cus_acq.credential['redirection_url']
      });

      const selected_acquirer = this.payin_acquirerList.filter((d) => { return d._id == ((typeof cus_acq.name === 'string' || typeof cus_acq.name === 'number') ? String(cus_acq.name) : (cus_acq.name?.id ?? cus_acq.name?._id ?? '')) }); // NOSONAR
      if (selected_acquirer.length > 0) { // NOSONAR
        if (this.integrationinfo.payin[selected_acquirer[0].type] && this.integrationinfo.payin[selected_acquirer[0].type].credentials) { // NOSONAR
          this.integrationinfo.payin[selected_acquirer[0].type].credentials.forEach((cred: string) => { // NOSONAR
            const check_is_exist = this.acquirecredentials.filter((d) => { return d.code == cred }); // NOSONAR
            if (check_is_exist.length == 0) { // NOSONAR
              this.acquirecredentials.push({ code: cred, value: "" });
            }
          });
        }
      }
    } else { // NOSONAR
      this.acquirecredentials = [];
      const selected_acquirer = this.payin_acquirerList.filter((d) => { return d._id == ((typeof cus_acq.name === 'string' || typeof cus_acq.name === 'number') ? String(cus_acq.name) : (cus_acq.name?.id ?? cus_acq.name?._id ?? '')) }); // NOSONAR
      if (selected_acquirer.length > 0) { // NOSONAR
        if (this.integrationinfo.payin[selected_acquirer[0].type] && this.integrationinfo.payin[selected_acquirer[0].type].credentials) { // NOSONAR
          this.integrationinfo.payin[selected_acquirer[0].type].credentials.forEach((cred: string) => { // NOSONAR
            this.acquirecredentials.push({ code: cred, value: "" });
          });
        }
        this.acquirecredentials.push({
          code: 'redirection_url',
          value: ''
        });
      } else { // NOSONAR
        // Fallback: add default credentials if no acquirer found
        this.acquirecredentials.push({ code: 'api_key', value: '' });
        this.acquirecredentials.push({ code: 'secret_key', value: '' });
        this.acquirecredentials.push({ code: 'redirection_url', value: '' });
      }
    }

    this.displayCredentials = "block";
    this.isCredentialsModalVisible = true;
    this.payinCredTab = 'credentials';
  }

  getDefaultCredentials(acquirerType: string): string[] {
    // Return default credential fields based on acquirer type
    const defaultCredentialMap: Record<string, string[]> = {
      'gateway': ['api_key', 'secret_key', 'merchant_id'],
      'bank': ['merchant_code', 'terminal_id', 'encryption_key'],
      'wallet': ['client_id', 'client_secret', 'api_endpoint'],
      'upi': ['vpa', 'merchant_id', 'api_key'],
      'default': ['username', 'password', 'api_key']
    };

    return defaultCredentialMap[acquirerType] || defaultCredentialMap['default'];
  }

  testModal(): void {
    this.acquirecredentials = [
      { code: 'test_field_1', value: 'test_value_1' },
      { code: 'test_field_2', value: 'test_value_2' }
    ];
    this.displayCredentials = 'block';
  }

  openPayoutCredentialsPopup(cus_acq1: any) { // NOSONAR - Complex credential mapping logic

    this.payout_acquirecredentials = [];
    this.payout_selectedacq = cus_acq1.name;

    // Find and store the acquirer type
    const selected_acquirer = this.payout_acquirerList.find((d) => d._id == cus_acq1.name);
    this.payout_selectedacq_type = selected_acquirer?.type || '';

    // Load allow_refund for this payout acquirer (default true)
    this.payout_allow_refund = cus_acq1.allow_refund !== undefined && cus_acq1.allow_refund !== null
      ? (typeof cus_acq1.allow_refund === 'boolean' ? cus_acq1.allow_refund : String(cus_acq1.allow_refund).toLowerCase() === 'true')
      : true;

    // Load session_timeout from credential object (default 0 minutes)
    this.payout_session_timeout = cus_acq1.credential?.session_timeout || 0;

    if (cus_acq1.credential && Object.keys(cus_acq1.credential).length > 0) { // NOSONAR
      for (const i in cus_acq1.credential) { // NOSONAR
        // Skip session_timeout, we handle it separately
        if (i === 'session_timeout') continue;
        
        this.payout_acquirecredentials.push({
          code: i,
          value: cus_acq1.credential[i]
        });
      }
      this.payout_acquirecredentials.push({
        code: 'redirection_url',
        value: cus_acq1.credential['redirection_url']
      });

      const selected_acquirer = this.payout_acquirerList.filter((d) => { return d._id == cus_acq1.name }); // NOSONAR
      if (selected_acquirer.length > 0) { // NOSONAR
        if (this.integrationinfo.payout[selected_acquirer[0].type] && this.integrationinfo.payout[selected_acquirer[0].type].credentials) { // NOSONAR
          this.integrationinfo.payout[selected_acquirer[0].type].credentials.forEach((cred: string) => { // NOSONAR
            const check_is_exist = this.payout_acquirecredentials.filter((d) => { return d.code == cred }); // NOSONAR
            if (check_is_exist.length == 0) { // NOSONAR
              this.payout_acquirecredentials.push({ code: cred, value: "" });
            }
          });
        }
      }
    } else { // NOSONAR
      this.payout_acquirecredentials = [];
      const selected_acquirer = this.payout_acquirerList.filter((d) => { return d._id == cus_acq1.name }); // NOSONAR
      if (selected_acquirer.length > 0) { // NOSONAR
        if (this.integrationinfo.payout[selected_acquirer[0].type] && this.integrationinfo.payout[selected_acquirer[0].type].credentials) { // NOSONAR
          this.integrationinfo.payout[selected_acquirer[0].type].credentials.forEach((cred: string) => { // NOSONAR
            this.payout_acquirecredentials.push({ code: cred, value: "" }); // NOSONAR
          });
        }
        this.payout_acquirecredentials.push({
          code: 'redirection_url',
          value: ''
        });
      } else { // NOSONAR
        // Fallback: add default credentials if no acquirer found
        this.payout_acquirecredentials.push({ code: 'api_key', value: '' });
        this.payout_acquirecredentials.push({ code: 'secret_key', value: '' });
        this.payout_acquirecredentials.push({ code: 'redirection_url', value: '' });
      }
    }

    this.displayPayoutCredentials = "block";
    this.isPayoutCredentialsModalVisible = true;
    this.payoutCredTab = 'credentials';
  }

  closeCredentialsPopup(type: string) {
    if (type !== '') {
      let cred: any = {};
      this.acquirecredentials.forEach(element => {
        cred = { ...cred, [element.code]: element.value };
      });
      // Add session_timeout to credential object
      cred['session_timeout'] = this.payin_session_timeout;
      // Add dynamic_descriptor_support_cred to credential object
      cred['dynamic_descriptor_support_cred'] = this.payin_dynamic_descriptor_support;
      
      this.customer.acquirers.forEach((acqq: any) => {
        if (acqq.name == this.selectedacq) {
          acqq.credential = cred;
          acqq.allow_refund = this.payin_allow_refund;
          // Save the acquirer type
          if (this.selectedacq_type) {
            acqq.type = this.selectedacq_type;
          }
        }
      });

      // Close modal first
      this.displayCredentials = 'none';
      this.isCredentialsModalVisible = false;

      // Then save to database
      this.save();
    } else {
      // User cancelled, just close
      this.displayCredentials = 'none';
      this.isCredentialsModalVisible = false;
    }
  }

  closePayoutCredentialsPopup(type: string) {
    if (type !== '') {
      let cred: any = {};
      this.payout_acquirecredentials.forEach(element => {
        cred = { ...cred, [element.code]: element.value };
      });
      // Add session_timeout to credential object
      cred['session_timeout'] = this.payout_session_timeout;
      
      this.customer.payout_acquirers.forEach((acq: any) => {
        if (acq.name == this.payout_selectedacq) {
          acq.credential = cred;
          acq.allow_refund = this.payout_allow_refund;
          // Save the acquirer type
          if (this.payout_selectedacq_type) {
            acq.type = this.payout_selectedacq_type;
          }
        }
      });

      // Close modal first
      this.displayPayoutCredentials = 'none';
      this.isPayoutCredentialsModalVisible = false;

      // Then save to database
      this.save();
    } else {
      // User cancelled, just close
      this.displayPayoutCredentials = 'none';
      this.isPayoutCredentialsModalVisible = false;
    }
  }

  ngOnInit(): void {
    this.merchantId = this.route.snapshot.paramMap.get('id') ?? '';
    this.loadMerchantAcquirerDetails();
    this.loadAcquirers();
    this.loadIntegrationInfo();
    this.loadAcquirerDowntimeStatus();

    // Set default active tab based on what's enabled
    this.setDefaultActiveTab();

    // Ensure cards are visible after a short delay
    setTimeout(() => {
      this.ensureCardsVisible();
    }, 100);
    this.simpleAccessService.getData("Merchant Management", "Merchant List").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
    });
  }

  loadIntegrationInfo(): void {
    this.ApiService.get(this.API_URL + "/base/acqinfo").subscribe(result => {
      this.integrationinfo = result;
    })
  }
  loadAcquirerDowntimeStatus(): void {
    this.ApiService.get(this.API_URL + "/base/acquirerDowntimeStatus").subscribe({
      next: (response: any) => {
        if (response?.data?.downtimeStatus) {
          this.acquirerDowntimeStatus = response.data.downtimeStatus;
          this.cdr.detectChanges();
        }
      },
      error: (error) => {
        console.error('Error loading acquirer downtime status:', error);
        this.showErrorToast('Failed to load acquirer downtime status. Please try again.');
      }
    });
  }


  loadMerchantAcquirerDetails() {
    this.isLoading$ = true;
    this.ApiService.get("/merchant/acquirer/byid/" + this.merchantId).subscribe({
      next: (response: any) => {
        if (response?.data) {
          // Example: populate customer object for binding
          const data = response.data;
          this.customer = {
            _id: data._id,
            is_qr_code: data.is_qr_code || false,
            allow_payin: data.allow_payin,
            allow_payout: data.allow_payout,
            acquirers: data.acquirers || [],
            payout_acquirers: data.payout_acquirers || [],
            qr_mapping: data.qr_mapping,
            bank_transfer_details: data.bank_transfer_details,
            allow_acq_mail: data.allow_acq_mail || false,
            acquirer_switch: data.acquirer_switch ? data.acquirer_switch : false
          };

          // Ensure arrays are always initialized
          if (!this.customer.acquirers) {
            this.customer.acquirers = [];
          }
          if (!this.customer.payout_acquirers) {
            this.customer.payout_acquirers = [];
          }

          // Normalize acquirer entry shape: ensure `name` holds the acquirer id string
          // Backend sometimes stores acq.name as an object ({id/_id, name}) or as a raw id string.
          this.customer.acquirers = this.customer.acquirers.map((acq: any) => {
            if (!acq) return acq;
            // If name is an object with id/_id, use that id string
            if (acq.name && typeof acq.name === 'object') {
              const idVal = acq.name.id ?? acq.name._id ?? acq.name?.value ?? '';
              return { ...acq, name: idVal ? String(idVal) : '' };
            }
            // If name is already a string or number, keep it as string
            if (typeof acq.name === 'string' || typeof acq.name === 'number') {
              return { ...acq, name: String(acq.name) };
            }
            return acq;
          });

          this.customer.payout_acquirers = this.customer.payout_acquirers.map((acq: any) => {
            if (!acq) return acq;
            if (acq.name && typeof acq.name === 'object') {
              const idVal = acq.name.id ?? acq.name._id ?? acq.name?.value ?? '';
              return { ...acq, name: idVal ? String(idVal) : '' };
            }
            if (typeof acq.name === 'string' || typeof acq.name === 'number') {
              return { ...acq, name: String(acq.name) };
            }
            return acq;
          });



          // Set default active tab after loading data
          this.setDefaultActiveTab();

          // Force cards to be expanded after data loads
          setTimeout(() => {
            this.forceCardExpansion();
          }, 200);

          // Step 1: Filter to get all acquirers with status === true
          const activeAcquirers = this.customer.acquirers.filter((acq: any) => acq.status === true);
          // Step 2: Find the lowest priority among the active acquirers
          // const minPriority = Math.min(...activeAcquirers.map((acq: any) => acq.priority));
          // Step 3: Filter to get only those with the lowest priority and map to name and priority
          this.change_acquirer = activeAcquirers
            .filter((acq: any) => acq.proprity)
            .map((acq: any) => ({ name: acq.name, proprity: acq.proprity }));
          // For debugging
        }
        this.isLoading$ = false;
      },
      error: (error) => {
        console.error('Error loading merchant acquirer data:', error);
        this.isLoading$ = false;
        this.showErrorToast('Failed to load merchant acquirer data. Please try again.');
      }
    });
  }

  loadAcquirers(): void {
    // Using the baseService pattern you provided with the specific URL
    this.isLoading$ = true;
    const filtermodel = {
      "model": "acquirer",
      "fields": ["code", "name", "credential", "type", "pay_type"]
    };

    this.ApiService.post(this.API_URL + "/base/list", filtermodel).subscribe({
      next: (response: any) => {
        if (response?.data?.items) {
          this.acquirerList = response.data.items;

          // Separate payin and payout acquirers
          this.payin_acquirerList = this.acquirerList.filter(acq => acq.pay_type === 'pay_in');
          this.payout_acquirerList = this.acquirerList.filter(acq => acq.pay_type === 'pay_out');

          this.updateAcquirerOptions();
        }
        this.isLoading$ = false;
      },
      error: (error) => {
        console.error('Error loading acquirers:', error);
        this.isLoading$ = false;
        this.showErrorToast('Failed to load acquirer list. Please try again.');
      }
    });
  }


  updateAcquirerOptions(): void {
    // PAY-IN acquirer options
    this.payinAcquirerOptions = this.payin_acquirerList.map(acquirer => ({
      id: acquirer._id,
      itemName: acquirer.name + (acquirer.type ? ' - ' + acquirer.type : ''),
      name: acquirer.name,
    }));

    // PAY-OUT acquirer options
    this.payoutAcquirerOptions = this.payout_acquirerList.map(acquirer => ({
      id: acquirer._id,
      itemName: acquirer.name + (acquirer.type ? ' - ' + acquirer.type : ''),
      name: acquirer.name,
    }));

    // Keep the original for backward compatibility
    this.acquirerOptions = this.acquirerList.map(acquirer => ({
      id: acquirer._id,
      itemName: acquirer.name + (acquirer.type ? ' - ' + acquirer.type : ''),
      name: acquirer.name,
    }));
    this.cdr.detectChanges();

  }



  addNewAcquirer(): void {

    // Ensure acquirers array exists
    if (!this.customer.acquirers) {
      this.customer.acquirers = [];
    }

    // Get the next priority number
    const maxPriority = this.customer.acquirers.length > 0
      ? Math.max(...this.customer.acquirers.map((acq: any) => acq.proprity || 0))
      : 0;

    // Create new empty acquirer entry
    const newAcquirerEntry = {
      name: '',
      identifier: `Acquirer ${this.customer.acquirers.length + 1}`,
      priority: maxPriority + 1,
      status: false,
      credential: {},
      proprity: maxPriority + 1, // Keep both for compatibility
      round: 0,
      value: "A",
      type: ""
    };

    // Add to acquirers list
    this.customer.acquirers.push(newAcquirerEntry);
  }

  removeAcquirer(acquirerToRemove: any): void {
    if (confirm('Are you sure you want to remove this acquirer?')) {
      const index = this.customer.acquirers.findIndex((acq: any) => acq === acquirerToRemove);
      if (index > -1) {
        this.customer.acquirers.splice(index, 1);
        this.pendingAction = 'Delete';
      }
    }
  }

  trackByAcquirer(index: number, item: any): any {
    return item.name || index;
  }

  trackByPayoutAcquirer(index: number, item: any): any {
    return item.name || index;
  }

  trackByQrMapping(index: number, item: any): any {
    return item.name || index;
  }


  removeQrMapping(qrToRemove: any): void {
    if (confirm('Are you sure you want to remove this QR mapping?')) {
      const index = this.customer.qr_mapping.findIndex((qr: any) => qr === qrToRemove);
      if (index > -1) {
        this.customer.qr_mapping.splice(index, 1);
        this.pendingAction = 'Delete';
      }
    }
  }

  setActiveTab(tab: string): void {
    this.activeTab = tab;
  }

  setDefaultActiveTab(): void {
    if (this.customer?.allow_payin) {
      this.activeTab = 'payin';
    } else if (this.customer?.allow_payout) {
      this.activeTab = 'payout';
    }
  }

  addNewPayoutAcquirer(): void {

    // Ensure payout_acquirers array exists
    if (!this.customer.payout_acquirers) {
      this.customer.payout_acquirers = [];
    }

    // Get the next priority number
    const maxPriority = this.customer.payout_acquirers.length > 0
      ? Math.max(...this.customer.payout_acquirers.map((acq: any) => acq.proprity || 0))
      : 0;

    // Create new empty payout acquirer entry
    const newPayoutAcquirerEntry = {
      name: '',
      identifier: `Payout Acquirer ${this.customer.payout_acquirers.length + 1}`,
      priority: maxPriority + 1,
      status: false,
      credential: {},
      proprity: maxPriority + 1, // Keep both for compatibility
      round: 0,
      value: "A"
    };

    // Add to payout_acquirers list
    this.customer.payout_acquirers.push(newPayoutAcquirerEntry);

  }

  remopayflowoutAcquirer(acquirerToRemove: any): void {
    if (confirm('Are you sure you want to remove this payout acquirer?')) {
      const index = this.customer.payout_acquirers.findIndex((acq: any) => acq === acquirerToRemove);
      if (index > -1) {
        this.customer.payout_acquirers.splice(index, 1);
        this.pendingAction = 'Delete';
      }
    }
  }

  // Handle acquirer selection change for PAY-IN
  onAcquirerChange(acq: any): void {
    // Extract just the id if an object is passed
    if (acq.name && typeof acq.name === 'object') {
      acq.name = acq.name.id || acq.name._id || '';
    }

    const selected_acquirer = this.payin_acquirerList.find((d) => d._id == acq.name);
    if (selected_acquirer) {
      acq.type = selected_acquirer.type;
    }
  }

  // Handle acquirer selection change for PAY-OUT
  onPayoutAcquirerChange(acq: any): void {
    // Extract just the id if an object is passed
    if (acq.name && typeof acq.name === 'object') {
      acq.name = acq.name.id || acq.name._id || '';
    }

    const selected_acquirer = this.payout_acquirerList.find((d) => d._id == acq.name);
    if (selected_acquirer) {
      acq.type = selected_acquirer.type;
    }
  }

  ensureCardsVisible(): void {
    // Force change detection to ensure cards are rendered
    this.cdr.detectChanges();

    // Log for debugging

    // Force DOM update
    setTimeout(() => {
      const cards = document.querySelectorAll('.acquirer-entry');
      cards.forEach((card: any) => {
        card.style.display = 'block';
        card.style.visibility = 'visible';
        card.style.opacity = '1';
      });
    }, 50);
  }

  forceCardExpansion(): void {

    // Force change detection
    this.cdr.detectChanges();

    // Wait for DOM to render then force expansion
    setTimeout(() => {
      const cards = document.querySelectorAll('.acquirer-entry');
      const cardBodies = document.querySelectorAll('.vms-card__body');
      const cardContents = document.querySelectorAll('.vms-card__content');
      const formGrids = document.querySelectorAll('.acquirer-form-grid');

      // Force all elements to be visible and expanded
      const allElements = [...cards, ...cardBodies, ...cardContents, ...formGrids];
      allElements.forEach((element: any) => {
        element.style.display = 'block';
        element.style.visibility = 'visible';
        element.style.opacity = '1';
        element.style.height = 'auto';
        element.style.maxHeight = 'none';
        element.style.overflow = 'visible';
        element.style.transform = 'none';
        element.style.transition = 'none';
      });

      // Also try to trigger any expansion events
      cards.forEach((card: any, index: number) => {
        // Try different methods to expand the card
        if (card.click) {
          try {
            card.click();
          } catch (e) {  //NOSONAR

          }
        }

        // Try to dispatch custom events
        try {
          const expandEvent = new Event('expand');
          card.dispatchEvent(expandEvent);
        } catch (e) { //NOSONAR
          // Ignore event errors
        }
      });

    }, 100);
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

  // Test Booking Modal methods
  openTestBookingModal(): void {
    this.showTestBookingModal = true;
    this.cdr.detectChanges();
      setTimeout(() => this.cdr.detectChanges(), 0);
  }

  closeTestBookingModal(): void {
    this.showTestBookingModal = false;
    this.cdr.detectChanges();
    setTimeout(() => this.cdr.detectChanges(), 0);
  }

  // Validation methods for credentials - enable button when at least one field is filled
  arePayinCredentialsValid(): boolean {
    if (!this.acquirecredentials || this.acquirecredentials.length === 0) {
      return false;
    }

    // Check if at least one credential field has a non-empty value
    const hasAtLeastOneValue = this.acquirecredentials.some(cred => {
      return cred.value !== undefined &&
        cred.value !== null &&
        cred.value.toString().trim() !== '';
    });

    return hasAtLeastOneValue;
  }

  arePayoutCredentialsValid(): boolean {
    if (!this.payout_acquirecredentials || this.payout_acquirecredentials.length === 0) {
      return false;
    }

    // Check if at least one credential field has a non-empty value
    const hasAtLeastOneValue = this.payout_acquirecredentials.some(cred => {
      return cred.value !== undefined &&
        cred.value !== null &&
        cred.value.toString().trim() !== '';
    });

    return hasAtLeastOneValue;
  }
  private async processDowntimeChanges(): Promise<void> {
    const downtimePromises: Promise<any>[] = [];

    for (const [acquirerId, isDown] of Object.entries(this.pendingDowntimeChanges)) {
      // Find the acquirer data
      const acquirerData = this.findAcquirerByName(acquirerId);

      const promise = this.ApiService.post(this.API_URL + '/base/toggleAcquirerDowntime', {
        acquirer_id: acquirerId,
        merchantId: this.merchantId,
        isDown: isDown,
        acquirerData: acquirerData
      }).toPromise();

      downtimePromises.push(promise);
    }

    if (downtimePromises.length > 0) {
      await Promise.all(downtimePromises);
    }
  }

  // Helper method to find acquirer by name/id
  private findAcquirerByName(acquirerId: string): any {
    // Look in payin acquirers
    const payinAcq = this.customer?.acquirers?.find((acq: any) =>
      acq.name === acquirerId || acq._id === acquirerId
    );
    if (payinAcq) return payinAcq;

    // Look in payout acquirers
    const payoutAcq = this.customer?.payout_acquirers?.find((acq: any) =>
      acq.name === acquirerId || acq._id === acquirerId
    );
    if (payoutAcq) return payoutAcq;

    // Look in acquirer list
    return this.acquirerList.find((acq: any) =>
      acq.name === acquirerId || acq._id === acquirerId
    );
  }

  save(): void {
    if (!this.customer) {
      this.showErrorToast('No acquirer data available to save.');
      return;
    }

    this.isLoading$ = true;

    // Safety timeout to prevent infinite loading
    const timeoutId = setTimeout(() => {
      if (this.isLoading$) {
        console.warn('Save operation timed out, resetting loading state');
        this.isLoading$ = false;
        this.showErrorToast('Save operation timed out. Please try again.');
      }
    }, 30000); // 30 second timeout

    this.processDowntimeChanges().then(() => {
      try {
        const payload = {
          _id: this.customer._id || this.merchantId,
          ...this.customer
        };

        this.ApiService.post(this.API_URL + "/base/create", {
          model: 'merchant',
          action: this.pendingAction,
          data: payload
        }).subscribe({
          next: (response: any) => {
            clearTimeout(timeoutId); // Clear the timeout since we got a response
            this.isLoading$ = false;

            if (response?.status !== false) {
              // Success case - reload the data to reflect changes
              this.loadMerchantAcquirerDetails();
              this.loadAcquirerDowntimeStatus(); // Reload downtime status
              this.pendingDowntimeChanges = {}; // Clear pending changes
              this.pendingAction = 'Update'; // Reset action after successful save
              this.showSuccessToast('Acquirer settings saved successfully!');
            } else {
              // Error in response
              const errorMessage = response?.message || 'Failed to save acquirer settings. Please try again.';
              console.error('Save failed:', errorMessage);
              this.showErrorToast(errorMessage);
            }
          },
          error: (error) => {
            clearTimeout(timeoutId); // Clear the timeout since we got a response
            this.isLoading$ = false;
            const errorMessage = error?.message || 'An error occurred while saving. Please try again.';
            console.error('Error saving acquirer settings:', error);
            this.showErrorToast(errorMessage);
          }
        });

      } catch (error) { //NOSONAR
        clearTimeout(timeoutId); // Clear the timeout since we caught an error
        console.error('Error in save method:', error);
        this.isLoading$ = false;
        this.showErrorToast('An unexpected error occurred. Please try again.');
      }
    }).catch((error: any) => {
      clearTimeout(timeoutId);
      this.isLoading$ = false;
      console.error('Error processing downtime changes:', error);
      this.showErrorToast('Failed to update downtime status. Please try again.');
    });
  }




  testBooking(): void {

    // Construct the URL for test booking
    const testBookingUrl = `${this.API_URL}/merchant/test/booking/${this.merchantId}`;
    window.open(testBookingUrl, '_blank');
  }


  addQrMapping() {

    if (this.customer.qr_mapping != undefined) {
      this.customer.qr_mapping.push({
        name: "NA",
        code: "NA",
        priority: this.customer.qr_mapping.length + 1,
        value: "A"
      });
    } else {
      this.customer.qr_mapping = [
        {
          name: "NA",
          code: "NA",
          priority: 1,
          value: "A"
        }
      ]
    }

  }
  isAcquirerDown(acquirerId: string): boolean {
    // Check for pending changes first
    if (acquirerId in this.pendingDowntimeChanges) {
      return this.pendingDowntimeChanges[acquirerId];
    }
    // Fall back to current status from DB
    return this.acquirerDowntimeStatus[acquirerId] === true;
  }

  // Method to get the switch status for an acquirer
  getAcquirerSwitchStatus(acquirerId: string): boolean {
    // If acquirer is down (present in downtime records), switch should be off (false)
    // If acquirer is not down (not present in downtime records), switch should be on (true)
    const isDown = this.isAcquirerDown(acquirerId);
    const switchStatus = !isDown;
    return switchStatus;
  }

  // Method to handle switch toggle
  onDowntimeSwitchToggle(acquirerId: string, isChecked: boolean): void {
    // Store the pending change
    // Switch checked = acquirer is UP (not down)
    // Switch unchecked = acquirer is DOWN
    this.pendingDowntimeChanges[acquirerId] = !isChecked;
    // Trigger change detection to update the UI immediately
    this.cdr.detectChanges();
  }

}
