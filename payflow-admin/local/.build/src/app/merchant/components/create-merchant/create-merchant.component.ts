/* eslint-disable @angular-eslint/no-empty-lifecycle-method */
// Tab configuration for merchant creation



import { CUSTOM_ELEMENTS_SCHEMA, ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';

import { RouterModule, ActivatedRoute, Router } from "@angular/router";
import { FormsModule } from '@angular/forms';

// Import VMS components as needed
import { VmsInputComponent } from '../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsButtonComponent } from '../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsSelectComponent } from '../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsTabsComponent } from '../../../shared/components/layout-components/vms-tabs/vms-tabs.component';
import { VmsTextAreaComponent } from "../../../shared/components/forms-components/vms-text-area/vms-text-area.component";
import { ActionOption, TableColumn } from '../../../shared/components/data-components/vms-table/vms-table.component';
import { VmsToastComponent } from '../../../shared/components/notification-components/vms-toast/vms-toast.component';
import { BackendService } from '../../../shared/services/backend.service';
import { ApiService } from '../../../shared/services/api.service';
import { ShowValidationSmsComponent } from '../show-validation-sms/show-validation-sms.component';
import { environment } from '../../../../environments/environment';

@Component({
  selector: 'app-create-merchant',
  standalone: true,
  imports: [
    RouterModule,
    FormsModule,
    VmsInputComponent,
    VmsButtonComponent,
    VmsSelectComponent,
    VmsToastComponent,
    ShowValidationSmsComponent,
    VmsTabsComponent,
    VmsTextAreaComponent
],
  templateUrl: './create-merchant.component.html',
  styleUrl: './create-merchant.component.scss',
  schemas: [CUSTOM_ELEMENTS_SCHEMA]
})
export class CreateMerchantComponent implements OnInit {
  contactErrors: { [key: string]: { [field: string]: string } } = {};
  // Tracks which contact fields have been interacted with (blurred), so
  // required-field errors only appear after the user has had a chance to
  // fill them in — matching the touched-flag pattern used elsewhere in this
  // form (nameTouched, emailTouched, etc.).
  contactsTouched: { [index: number]: { [field: string]: boolean } } = {};
  contacts = [
    { id: 1, name: '', designation: '', phone_number: '', email_id: '' },
  ];

  // Validation modal properties
  showValidationModal = false;
  validationMessage = '';
  validationTabId = 1;
  autocomplete = 'off';
  // Contact person details for tab 4
  columns: TableColumn[] = [
    { key: "name", label: "Name" },
    { key: "designation", label: "Designation" },
    { key: "phone_number", label: "Phone Number" },
    { key: "email_id", label: "Email ID" },
  ];

  businessTypes = [
    { id: 'registered', itemName: 'Registered' },
    { id: 'individual', itemName: 'Individual' }
  ];

  // Add these new option arrays
  monthlyTransactionVolumes = [
    { id: '', itemName: 'Select Volume' },
    { id: '0-1', itemName: '0 - 1 Lakh' },
    { id: '1-5', itemName: '1 - 5 Lakh' },
    { id: '5-25', itemName: '5 - 25 Lakh' },
    { id: '25-1', itemName: '25 - 1 Crore' },
    { id: '1above', itemName: '1 Crore Above' }
  ];

  numberOfEmployees = [
    { id: '', itemName: 'Select Range' },
    { id: '1-19', itemName: '1 - 19' },
    { id: '20-99', itemName: '20 - 99' },
    { id: '100-499', itemName: '100 - 499' },
    { id: '500-1999', itemName: '500 - 1999' },
    { id: '2000-4999', itemName: '2000 - 4999' },
    { id: '5000+', itemName: '5000+' }
  ];

  currentPaymentGateways = [
    { id: '', itemName: 'Select Gateway' },
    { id: 'cashfree', itemName: 'CashFree' },
    { id: 'razorpay', itemName: 'Razor pay' },
    { id: 'paytm', itemName: 'Paytm' },
    { id: 'paypal', itemName: 'PayPal' },
    { id: 'payu', itemName: 'PayU' },
    { id: 'billdesk', itemName: 'Bill desk' },
    { id: 'ccavenue', itemName: 'CCAvenue' },
    { id: 'other', itemName: 'Other' }
  ];

  fundedStartupOptions = [
    { id: '', itemName: 'Please Select' },
    { id: 'Y', itemName: 'Yes' },
    { id: 'N', itemName: 'No' }
  ];

  businessCategories: any[] = [];
  countries: any[] = [];
  states: any[] = [];
  cities: any[] = [];

  selectedBusinessType = '';
  selectedBusinessCategory = '';
  selectedCountry = '';
  selectedState = '';
  selectedCity = '';
  selectedMonthlyVolume = '';
  selectedEmployeeCount = '';
  selectedPaymentGateway = '';
  selectedFundedStartup = '';
  // Touched flags for validation
  businessTypeTouched = false;
  businessCategoryTouched = false;
  websiteTouched = false;
  addressTouched = false;
  companyNameTouched = false;
  countryTouched = false;
  stateTouched = false;
  cityTouched = false;
  areaCodeTouched = false;
  noOfEmployeesTouched = false;
  currentGatewayTouched = false;
  isStartupTouched = false;
  nameTouched = false;
  emailTouched = false;
  phoneTouched = false;
  ifscTouched = false;
  accountHolderNameTouched = false;
  gstTouched = false;
  panHolderNameTouched = false;
  panCardTouched = false;

  // Validation flags
  invalidName = false;
  invalidEmail = false;
  invalidPhone = false;
  invalidWebsite = false;
  invalidAddress = false;
  invalidAreaCode = false;
  invalidIfsc = false;
  invalidGst = false;
  invalidPanHolderName = false;
  invalidPanCard = false;
  
  // Address validation constants
  minAddressLength = 10;
  maxAddressLength = 200;

  approver_status = '';

  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';


  formData: any = {
    // Profile tab data
    name: '',
    isd_code: '91',
    email_id: '',
    phone_number: '',
    business_type: '',
    business_category: '',
    website: '',
    address: '',
    company_name: '',
    country: '',
    state: '',
    city: '',
    area_code: '',
    monthly_transactions: '',
    employees: '',
    current_gatewaye: '',
    isstartup: '',

    // Bank account tab data
    bank_acc_holder_name: '',
    bank_ifsc: '',
    bank_acc_number: '',

    // GST details tab data
    gst_number: '',
    pan_card_holder: '',
    pan_card: '',

    // Contact person details tab data
    contacts: this.contacts,

    // Status fields
    status: '',
    approver_status: ''
  };

  secondAcc_number = '';
  ID: any;
  platform = 'INDIA';

  add_new() {
    if (this.approver_status === 'UNDER APPROVED') {
      return;
    }

    this.contacts.push({
      id: Date.now(),
      name: '',
      designation: '',
      phone_number: '',
      email_id: ''
    });
  }

  tableOptions: ActionOption[] = [

    {
      label: "Delete",
      route: "/acquirers/delete/:_id",
      binding: ["_id"],
      icon: "trash",
    },
  ];

  removeRow(index: number) {
    if (this.approver_status !== 'UNDER APPROVED') {
      this.contacts.splice(index, 1);
      // Clean up validation errors for removed contact
      delete this.contactErrors[index];
      // Reindex remaining contact errors
      this.reindexContactErrors(index);
    }
  }

  private reindexContactErrors(removedIndex: number) {
    const newErrors: { [key: string]: { [field: string]: string } } = {};
    Object.keys(this.contactErrors).forEach(key => {
      const idx = parseInt(key);
      if (idx < removedIndex) {
        newErrors[key] = this.contactErrors[key];
      } else if (idx > removedIndex) {
        newErrors[idx - 1] = this.contactErrors[key];
      }
    });
    this.contactErrors = newErrors;

    const newTouched: { [index: number]: { [field: string]: boolean } } = {};
    Object.keys(this.contactsTouched).forEach(key => {
      const idx = parseInt(key);
      if (idx < removedIndex) {
        newTouched[idx] = this.contactsTouched[idx];
      } else if (idx > removedIndex) {
        newTouched[idx - 1] = this.contactsTouched[idx];
      }
    });
    this.contactsTouched = newTouched;
  }

  // Mark a contact field as touched (on blur) so its "required" error can be
  // shown, mirroring the touched-flag pattern used for the other tabs.
  markContactTouched(index: number, field: string): void {
    if (!this.contactsTouched[index]) {
      this.contactsTouched[index] = {};
    }
    this.contactsTouched[index][field] = true;
  }

  validateContactPhone(index: number, phone: any) {
    const phonePattern = /^[6-9]\d{9}$/; // NOSONAR - Indian phone number validation

    if (!this.contactErrors[index]) {
      this.contactErrors[index] = {};
    }

    // Only validate format if phone number is provided
    if (phone && phone.trim() !== '' && !phonePattern.test(phone)) {
      this.contactErrors[index]['phone_number'] = 'Please enter a valid mobile number (10 digits starting with 6-9)';
    } else {
      delete this.contactErrors[index]['phone_number'];
    }
  }

  validateContactEmail(index: number, email: any) {
    const emailPattern = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/; // NOSONAR - Standard email validation pattern

    if (!this.contactErrors[index]) {
      this.contactErrors[index] = {};
    }

    // Only validate format if email is provided
    if (email && email.trim() !== '' && !emailPattern.test(email)) {
      this.contactErrors[index]['email_id'] = 'Please enter a valid email address';
    } else {
      delete this.contactErrors[index]['email_id'];
    }
  }

  getContactErrorMessage(index: number, field: string): string {
    // Format errors (invalid phone/email) take priority.
    if (this.contactErrors?.[index]?.[field]) {
      return this.contactErrors[index][field];
    }

    // Contact Person Details fields are mandatory (see validateContacts()),
    // but previously showed no required-field indicator, so users had no
    // way to tell they were blocking submission. Surface the same
    // "required" messaging as every other tab, once the field is touched.
    const touched = this.contactsTouched?.[index]?.[field];
    if (touched) {
      const contact = this.contacts[index] as any;
      const value = contact ? contact[field] : '';
      if (!value || value.toString().trim() === '') {
        const labels: Record<string, string> = {
          name: 'Name is required.',
          designation: 'Designation is required.',
          phone_number: 'Phone number is required.',
          email_id: 'Email is required.'
        };
        return labels[field] || 'This field is required.';
      }
    }

    return '';
  }

  //  @Input() id: number;
  activeTabId = 1;
  activeTabIndex = 0;

  srcImg = null;

  // Tab configuration for merchant creation
  merchantTabs = [
    { label: 'PROFILE', id: 1 },
    { label: 'DOCUMENTS VERIFICATION', id: 2 },
    { label: 'BANK ACCOUNT', id: 3 },
    { label: 'GST DETAILS', id: 4 },
    { label: 'CONTACT PERSON DETAILS', id: 5 }
  ];

  // Document upload properties
  documents: any = null;
  documentPreviews: { [key: string]: string } = {}; // Store preview URLs for each document

  route = inject(ActivatedRoute);
  cd = inject(ChangeDetectorRef);
  private readonly backendService = inject(BackendService);
  private readonly apiService = inject(ApiService);
  router = inject(Router);

  API_URL = environment.apiUrl;


  ngOnInit(): void {
    this.loadBusinessCategories();
    this.loadCountries();
    // Load documents only if business category is already set (for edit mode)
    if (this.formData.business_category) {
      this.loadDocuments();
    }
  }

  loadDocuments() {
    // Only load documents if business category is selected
    if (!this.formData.business_category) {
      console.warn('Business category not selected. Cannot load documents.');
      return;
    }

    this.backendService.getDocumentDataByType(this.formData.business_category).subscribe((data: any) => {
    
      if (data && Array.isArray(data) && data.length > 0) {
        // Take the first document that matches the business category
        this.documents = {
          document_data: data[0].document_data || []
        };
      } else {
        // No documents found for this business category
        this.documents = {
          document_data: []
        };
      }
      this.cd.detectChanges();
    });
  }

  setpreview(event: any, docid: string) {
    const img = <File>event.target.files[0];
    if (!img) {
      return;
    }

    // Show local preview immediately and store it
    const reader = new FileReader();
    reader.onload = (e: any) => {
      // Store the preview URL in our data structure
      this.documentPreviews[docid] = e.target.result;
      this.cd.detectChanges();
    };
    reader.readAsDataURL(img);

    // If ID exists, upload to server
    if (this.ID) {
      let formData = new FormData();
      formData.append('img', img);

      this.apiService.post(`${this.API_URL}/merchant/upload/document/${this.ID}/${docid}`, formData).subscribe({
        next: (data: any) => {
          // Update with server URL after successful upload
          this.documentPreviews[docid] = `${this.API_URL}/merchant/assets/image/merchant/document/${this.ID}/${docid}?t=${Date.now()}`;
          this.showSuccessToast('Document uploaded successfully');
          this.cd.detectChanges();
        },
        error: (error: any) => {
          console.error('Document upload error:', error);
          this.showErrorToast('Failed to upload document. Please try again.');
          this.cd.detectChanges();
        }
      });
    }
  }

  getDocumentPreviewUrl(docid: string): string {
    // Return stored preview if exists, otherwise return server URL
    if (this.documentPreviews[docid]) {
      return this.documentPreviews[docid];
    }

    // Return server URL if ID exists
    if (this.ID) {
      return `${this.API_URL}/merchant/assets/image/merchant/document/${this.ID}/${docid}`;
    }

    // Return placeholder if no preview exists
    return '';
  }

  uploadClick(id: string) {
    const comp = document.getElementById(id);
    if (comp) {
      comp.click();
    }
  }

  onImageError(event: any) {
    // Set a placeholder image when the actual image fails to load
    event.target.src = 'data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMjAwIiBoZWlnaHQ9IjIwMCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48cmVjdCB3aWR0aD0iMjAwIiBoZWlnaHQ9IjIwMCIgZmlsbD0iI2YwZjBmMCIvPjx0ZXh0IHg9IjUwJSIgeT0iNTAlIiBmb250LWZhbWlseT0iQXJpYWwiIGZvbnQtc2l6ZT0iMTQiIGZpbGw9IiM5OTkiIHRleHQtYW5jaG9yPSJtaWRkbGUiIGR5PSIuM2VtIj5ObyBJbWFnZTwvdGV4dD48L3N2Zz4=';
    event.target.style.border = '2px dashed #ddd';
  }

  loadBusinessCategories() {
    this.backendService
      .listData({
        model: "businesstypes",
        fields: ["code", "name"],
      }).subscribe((res: any) => {
        if (res.status && res.data?.items) {
          this.businessCategories = res.data.items.map((item: any) => ({
            id: item.code,
            itemName: item.name
          }));
        }
        this.cd.detectChanges();
      });
  }

  loadCountries() {
    this.backendService.getCountries().subscribe((data: any) => {
      this.countries = data.map((country: any) => ({
        id: country.id,
        itemName: country.name,
        iso2: country.iso2
      }));
      this.cd.detectChanges();
    });
  }


  onCountryChange(selectedValue: any) {

    // Extract the id from the selected object
    const selectedCountryId = typeof selectedValue === 'object' ? selectedValue.id : selectedValue;
    const selectedCountryName = typeof selectedValue === 'object' ? selectedValue.itemName : selectedValue;

    this.selectedCountry = selectedCountryId;
    this.formData.country = selectedCountryName;
    this.countryTouched = true;
    this.selectedState = '';
    this.selectedCity = '';
    this.states = [];
    this.cities = [];
    const iso = this.countries.find(c => c.id === selectedCountryId)?.iso2;


    if (selectedCountryId) {
      // Make API call to get states
      this.backendService.getStates(iso).subscribe((data: any) => {
        this.states = data.map((state: any) => ({
          id: state.id,
          itemName: state.name,
          state_code: state.state_code,
          country_code: state.country_code
        }));
        this.cd.detectChanges();
      });
    }
  }

  onStateChange(selectedValue: any) {
    const selectedStateName = typeof selectedValue === 'object' ? selectedValue.itemName : selectedValue;

    // Extract the id from the selected object
    const selectedStateId = typeof selectedValue === 'object' ? selectedValue.id : selectedValue;
    this.selectedState = selectedStateId;
    this.formData.state = selectedStateName;
    this.stateTouched = true;
    this.selectedCity = '';
    this.cities = [];

    const state = {
      state_code: this.states.find(s => s.id === selectedStateId)?.state_code,
      country_code: this.states.find(c => c.id === selectedStateId)?.country_code
    }
    if (state) {
      // Make API call to get cities
      this.backendService.getCities(state).subscribe((data: any) => {
        this.cities = data.map((city: any) => ({
          id: city.id,
          itemName: city.name
        }));
        this.cd.detectChanges();
      });
    }
  }

  onBusinessTypeChange(selectedValue: any) {
    const selectedType = typeof selectedValue === 'object' ? selectedValue.id : selectedValue;

    this.selectedBusinessType = selectedType;
    this.formData.business_type = selectedType;
    this.businessTypeTouched = true;
  }

  onBusinessCategoryChange(selectedValue: any) {
    const selectedCategory = typeof selectedValue === 'object' ? selectedValue.id : selectedValue;

    this.selectedBusinessCategory = selectedCategory;
    this.formData.business_category = selectedCategory;
    this.businessCategoryTouched = true;

    // Load documents based on selected business category
    this.loadDocuments();
  }

  onCityChange(selectedValue: any) {
    const selectedCityId = typeof selectedValue === 'object' ? selectedValue.id : selectedValue;
    const selectedCityName = typeof selectedValue === 'object' ? selectedValue.itemName : selectedValue;

    this.selectedCity = selectedCityId;
    this.formData.city = selectedCityName;
    this.cityTouched = true;
  }

  onMonthlyVolumeChange(selectedValue: any) {
    const selectedVolume = typeof selectedValue === 'object' ? selectedValue.id : selectedValue;

    this.selectedMonthlyVolume = selectedVolume;
    this.formData.monthly_transactions = selectedVolume; // Update formData
  }

  onEmployeeCountChange(selectedValue: any) {
    const selectedCount = typeof selectedValue === 'object' ? selectedValue.id : selectedValue;

    this.selectedEmployeeCount = selectedCount;
    this.formData.employees = selectedCount; // Update formData
  }

  onPaymentGatewayChange(selectedValue: any) {
    const selectedGateway = typeof selectedValue === 'object' ? selectedValue.id : selectedValue;

    this.selectedPaymentGateway = selectedGateway;
    this.formData.current_gatewaye = selectedGateway; // Update formData
  }

  onFundedStartupChange(selectedValue: any) {
    const selectedOption = typeof selectedValue === 'object' ? selectedValue.id : selectedValue;

    this.selectedFundedStartup = selectedOption;
    this.formData.isstartup = selectedOption; // Update formData
  }
  create(type: string) {


    // Validate form
    const validReq = this.validateRequest(type === 'draft' ? 'draft' : 'submit');
    if (!validReq.status) {
      this.validationMessage = validReq.message;
      this.validationTabId = validReq.tabId;
      this.showValidationModal = true;
      return;
    }

    if (type == 'submit') {
      const confirmSubmit = confirm(
        "Are you sure you want to submit your profile form?\n\nChanges will be restricted once you submit this form. Use 'Save as Draft' if you want to make further changes. Either OK or Cancel."
      );
      if (!confirmSubmit) {
        return;
      }
      this.formData.status = 'submit';
      this.formData.approver_status = 'UNDER APPROVED';
    } else if (type === 'draft') {
      this.formData.status = 'draft';
      this.formData.approver_status = 'UNAPPROVED';

      // Move to the next tab if not already on the last tab
      if (this.activeTabId < 5) {
        this.activeTabId += 1;
        this.activeTabIndex = this.activeTabId - 1;
      }
    }

    // Update contacts in formData
    this.formData.contacts = this.contacts;

    // Call API to save/update
    if (this.ID) {
      this.updateMerchant(this.formData);
    } else {
      this.createMerchant(this.formData);
    }
  }

  createMerchant(data: any) {
    // Replace with your actual create API call
    this.backendService.MerchantRegistration(data).subscribe((res: any) => {
      if (!res.status) {
        this.showErrorToast(res.message || 'Failed to create merchant');
      } else {
        this.ID = res.id;
        this.showSuccessToast('Merchant created successfully!');
        setTimeout(() => {
          this.router.navigate(['/merchant-route']);
        }, 1000);
      }
    });
  }

  updateMerchant(data: any) {
    // Replace with your actual update API call
  }

  // Refactored validation with reduced cognitive complexity
  validateRequest(mode: 'draft' | 'submit' = 'submit') {
    // Always validate Profile tab first
    const profileFields = [
      { key: 'name', label: 'Name' },
      { key: 'email_id', label: 'Email' },
      { key: 'phone_number', label: 'Phone Number' },
      { key: 'business_type', label: 'Business Type' },
      { key: 'business_category', label: 'Business Category' },
      { key: 'website', label: 'Website' },
      { key: 'address', label: 'Address' },
      { key: 'company_name', label: 'Company Name' },
      { key: 'country', label: 'Country' },
      { key: 'state', label: 'State' },
      { key: 'city', label: 'City' },
      { key: 'area_code', label: 'Area Code' }
    ];

    const profileReq = this.validateRequiredFields(profileFields, 1);
    if (profileReq) return profileReq;

    const profileFmt = this.validateProfileFormats();
    if (profileFmt) return profileFmt;

    if (mode === 'draft') {
      return { status: true, message: '', tabId: 1 };
    }

    // Bank Tab
    const bankFields = [
      { key: 'bank_acc_holder_name', label: 'Account Holder Name' },
      { key: 'bank_ifsc', label: 'IFSC Code' },
      { key: 'bank_acc_number', label: 'Account Number' }
    ];
    const bankReq = this.validateRequiredFields(bankFields, 3);
    if (bankReq) return bankReq;

    const bankMatch = this.validateBankAccountConsistency();
    if (bankMatch) return bankMatch;

    // GST Tab
    const gstFields = [
      { key: 'gst_number', label: 'GST Number' },
      { key: 'pan_card_holder', label: 'PAN Card Holder Name' },
      { key: 'pan_card', label: 'PAN Card' }
    ];
    const gstReq = this.validateRequiredFields(gstFields, 4);
    if (gstReq) return gstReq;

    // Contacts Tab
    const contactReq = this.validateContacts();
    if (contactReq) return contactReq;

    return { status: true, message: '', tabId: 1 };
  }

  private validateRequiredFields(fields: { key: string; label: string }[], tabId: number) {
    for (const f of fields) {
      const v = this.formData[f.key];
      if (!v || v.toString().trim() === '') {
        return { status: false, message: `Validation failed for field: ${f.label}`, tabId };
      }
    }
    return null;
  }

  private validateProfileFormats() {
    if (!this.validateField('email_id')) {
      return { status: false, message: 'Validation failed for field: Email (Invalid format)', tabId: 1 };
    }
    if (!this.validateField('phone_number')) {
      return { status: false, message: 'Validation failed for field: Phone Number (Invalid format)', tabId: 1 };
    }
    if (!this.validateField('website')) {
      return { status: false, message: 'Validation failed for field: Website (Invalid URL format)', tabId: 1 };
    }
    if (!this.validateField('address')) {
      return { status: false, message: 'Please enter a valid address.', tabId: 1 };
    }
    return null;
  }

  private validateBankAccountConsistency() {
    if (!this.checkValues()) {
      return { status: false, message: 'Validation failed for field: Account Number (Numbers do not match)', tabId: 3 };
    }
    if (!this.isAccountNumberValid()) {
      return { status: false, message: 'Validation failed for field: Account Number (Must be 10-14 digits)', tabId: 3 };
    }
    return null;
  }

  private validateContacts() {
    if (this.contacts.length < 1) {
      return {
        status: false,
        message: 'Validation failed for field: Contact Persons (At least 1 contact persons are required)',
        tabId: 5
      };
    }

    const phonePattern = /^[6-9]\d{9}$/; // NOSONAR - Indian phone number validation
    const emailPattern = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/; // NOSONAR - Standard email validation pattern

    for (let i = 0; i < this.contacts.length; i++) {
      const c = this.contacts[i];
      const baseMsg = (suffix: string) => `Validation failed for field: Contact ${i + 1} ${suffix}`;

      if (!c.name || c.name.trim() === '') {
        return { status: false, message: baseMsg('Name'), tabId: 5 };
      }
      if (!c.designation || c.designation.trim() === '') {
        return { status: false, message: baseMsg('Designation'), tabId: 5 };
      }
      if (!c.phone_number || c.phone_number.trim() === '') {
        return { status: false, message: baseMsg('Phone Number'), tabId: 5 };
      }
      if (!c.email_id || c.email_id.trim() === '') {
        return { status: false, message: baseMsg('Email'), tabId: 5 };
      }
      if (!phonePattern.test(c.phone_number)) {
        return { status: false, message: baseMsg('Phone Number (Invalid format)'), tabId: 5 };
      }
      if (!emailPattern.test(c.email_id)) {
        return { status: false, message: baseMsg('Email (Invalid format)'), tabId: 5 };
      }
    }
    return null;
  }

  validateName(name: string) {
    const namePattern = /^[a-zA-Z\s'-]{2,50}$/;

    if (!name || name.trim().length === 0) {
      this.invalidName = false;
      return;
    }

    this.invalidName = !namePattern.test(name.trim());
  }

  validateField(key: string): boolean {
    const emailPattern = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/; // NOSONAR - Standard email validation pattern
    const phonePattern = /^[6-9]\d{9}$/; // NOSONAR - Indian phone number validation
    const urlPattern = /^(https?):\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(\/.*)?$/; // NOSONAR - URL validation pattern
    const ifscPattern = /^[A-Z]{4}[0][A-Z0-9]{6}$/; // NOSONAR - Indian IFSC code format
    const gstPattern = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/; // NOSONAR - Indian GST number format
    const panPattern = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/; // NOSONAR - Indian PAN card format
    const holderPattern = /^[a-zA-Z\s\-']+$/; // NOSONAR - Account holder name validation
    const panHolderPattern = /^[a-zA-Z\s]+$/; // NOSONAR - PAN holder name validation

    const optionalUppercase = (
      raw: string,
      pattern: RegExp,
      setInvalid: (v: boolean) => void,
      update: (v: string) => void
    ): boolean => {
      if (!raw || raw.trim() === '') {
        setInvalid(false);
        return true;
      }
      const upper = raw.trim().toUpperCase();
      const ok = pattern.test(upper);
      setInvalid(!ok);
      if (ok) update(upper);
      return ok;
    };

    const validators: Record<string, () => boolean> = {
      email_id: () => {
        const ok = emailPattern.test(this.formData.email_id);
        this.invalidEmail = !ok && this.formData.email_id.length > 0;
        return ok;
      },
      phone_number: () => {
        const v = this.formData.phone_number;
        if (!v || v.trim() === '') {
          this.invalidPhone = false;
          return true;
        }
        const ok = phonePattern.test(v);
        this.invalidPhone = !ok;
        return ok;
      },
      website: () => urlPattern.test(this.formData.website),
      address: () => {
        if (!this.formData.address || this.formData.address.trim() === '') {
          return true; // Empty is handled by required validation
        }
        const trimmed = this.formData.address.trim();
        const addressPattern = /^[a-zA-Z0-9\s.,\/#-]+$/;
        return (
          trimmed.length >= this.minAddressLength &&
          trimmed.length <= this.maxAddressLength &&
          addressPattern.test(trimmed)
        );
      },
      bank_ifsc: () =>
        optionalUppercase(
          this.formData.bank_ifsc,
          ifscPattern,
          (x) => (this.invalidIfsc = x),
          (val) => (this.formData.bank_ifsc = val)
        ),
      bank_acc_holder_name: () => holderPattern.test(this.formData.bank_acc_holder_name),
      gst_number: () =>
        optionalUppercase(
          this.formData.gst_number,
          gstPattern,
          (x) => (this.invalidGst = x),
          (val) => (this.formData.gst_number = val)
        ),
      pan_card_holder: () => {
        const raw = this.formData.pan_card_holder;
        if (!raw || raw.trim() === '') {
          this.invalidPanHolderName = false;
          return true;
        }
        const ok = panHolderPattern.test(raw.trim());
        this.invalidPanHolderName = !ok;
        return ok;
      },
      pan_card: () =>
        optionalUppercase(
          this.formData.pan_card,
          panPattern,
          (x) => (this.invalidPanCard = x),
          (val) => (this.formData.pan_card = val)
        ),
    };

    return validators[key]?.() ?? true;
  }

  validateMobileNumber(phone: string) {
    // Only validate if phone has content
    if (!phone || phone.trim() === '') {
      this.invalidPhone = false;
      return;
    }

    const phonePattern = /^[6-9]\d{9}$/; // NOSONAR - Indian phone number validation
    this.invalidPhone = !phonePattern.test(phone);
  }

  validateEmail(email: string) {
    const emailPattern = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/; // NOSONAR - Standard email validation pattern
    this.invalidEmail = !emailPattern.test(email) && email.length > 0;
  }

  validateAreaCode(areaCode: string) {
    const areaCodePattern = /^\d{6}$/; // NOSONAR - Indian area code validation
    this.invalidAreaCode = !areaCodePattern.test(areaCode) && areaCode.length > 0;
  }

  validateIfsc(ifsc: string) {
    const ifscPattern = /^[A-Z]{4}[0][A-Z0-9]{6}$/; // NOSONAR - Indian IFSC code format

    // Only validate if there's actual content
    if (!ifsc || ifsc.trim().length === 0) {
      this.invalidIfsc = false;
    } else {
      // Convert to uppercase and validate
      const upperIfsc = ifsc.trim().toUpperCase();
      this.invalidIfsc = !ifscPattern.test(upperIfsc);

      // Update the form data with uppercase version
      if (!this.invalidIfsc) {
        this.formData.bank_ifsc = upperIfsc;
      }
    }
  }

  validateIfscInput(event: KeyboardEvent) {
    const charCode = event.which ? event.which : event.keyCode; // NOSONAR - Using deprecated properties for cross-browser compatibility
    const currentValue = (event.target as HTMLInputElement).value;

    // Allow control keys (backspace, delete, tab, etc.)
    if (charCode <= 32 || charCode === 8 || charCode === 9 || charCode === 46) {
      return true;
    }

    // Block if already at max length (11 characters)
    if (currentValue && currentValue.length >= 11) { // NOSONAR
      event.preventDefault();
      return false;
    }

    // Allow only letters and digits (both uppercase and lowercase will be converted)
    const char = String.fromCharCode(charCode);
    if (!/^[A-Za-z0-9]$/.test(char)) {
      event.preventDefault();
      return false;
    }

    return true;
  }

  validateAreaCodeInput(event: KeyboardEvent) {
    const charCode = event.which ? event.which : event.keyCode; // NOSONAR - Using deprecated properties for cross-browser compatibility
    const currentValue = (event.target as HTMLInputElement).value;

    // Allow control keys (backspace, delete, tab, etc.)
    if (charCode <= 32 || charCode === 8 || charCode === 9 || charCode === 46) {
      return true;
    }

    // Block if not a number (0-9)
    if (charCode < 48 || charCode > 57) {
      event.preventDefault();
      return false;
    }

    // Block if already at max length (6 digits)
    if (currentValue && currentValue.length >= 6) { // NOSONAR
      event.preventDefault();
      return false;
    }

    return true;
  }

  validateMobileNumberInput(event: KeyboardEvent) {
    const charCode = event.which ? event.which : event.keyCode; // NOSONAR - Using deprecated properties for cross-browser compatibility
    const currentValue = (event.target as HTMLInputElement).value;
    const char = String.fromCharCode(charCode); // NOSONAR - Character from charCode

    // Allow control keys (backspace, delete, tab, etc.)
    if (charCode <= 32 || charCode === 8 || charCode === 9 || charCode === 46) {
      return true;
    }

    // Block if not a number (0-9)
    if (charCode < 48 || charCode > 57) {
      event.preventDefault();
      return false;
    }

    // Block if already at max length (10 digits)
    if (currentValue && currentValue.length >= 10) { // NOSONAR
      event.preventDefault();
      return false;
    }

    return true;
  }

  validateWebsite(url: string) {
    const urlPattern = /^(https?):\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(\/.*)?$/; // NOSONAR - URL validation pattern
    this.invalidWebsite = !urlPattern.test(url);
  }

  validateAddress(address: string) {
    if (!address || address.trim() === '') {
      this.invalidAddress = false;
      return;
    }

    const trimmedAddress = address.trim();
    
    // Check minimum length
    if (trimmedAddress.length < this.minAddressLength) {
      this.invalidAddress = true;
      return;
    }
    
    // Check maximum length
    if (trimmedAddress.length > this.maxAddressLength) {
      this.invalidAddress = true;
      return;
    }
    
    // Allow alphanumeric, spaces, and common punctuation (.,/-#)
    // Disallow special characters like {, }, [, ], <, >, etc.
    const addressPattern = /^[a-zA-Z0-9\s.,/#-]+$/;
    this.invalidAddress = !addressPattern.test(trimmedAddress);
  }

  validateAddressInput(event: KeyboardEvent) {
    const char = event.key;
    
    // Allow navigation keys
    if (
      char === 'Backspace' ||
      char === 'Delete' ||
      char === 'ArrowLeft' ||
      char === 'ArrowRight' ||
      char === 'Tab' ||
      char === 'Enter'
    ) {
      return;
    }
    
    // Allow alphanumeric, space, and common punctuation
    const allowedPattern = /^[a-zA-Z0-9\s.,/#-]$/;
    if (!allowedPattern.test(char)) {
      event.preventDefault();
    }
  }

  validateGst(gst: string) {
    const gstPattern = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/; // NOSONAR - Indian GST number format

    // Only validate if there's actual content
    if (!gst || gst.trim().length === 0) {
      this.invalidGst = false;
    } else {
      // Convert to uppercase and validate
      const upperGst = gst.trim().toUpperCase();
      this.invalidGst = !gstPattern.test(upperGst);

      // Update the form data with uppercase version if valid
      if (!this.invalidGst) {
        this.formData.gst_number = upperGst;
      }
    }
  }

validateNameInput(event: KeyboardEvent) {
  const input = event.target as HTMLInputElement;

  if (input.value.length >= 50) {
    event.preventDefault();
    return false;
  }

  const char = event.key;

  if (!/^[a-zA-Z\s'-]$/.test(char)) {
    event.preventDefault();
    return false;
  }

  return true;
}

  validateAccountHolderNameInput(event: KeyboardEvent) { // NOSONAR
    const charCode = event.which ? event.which : event.keyCode; // NOSONAR - Using deprecated properties for cross-browser compatibility
    // Allow letters (a-z, A-Z), spaces, hyphens, and apostrophes
    const allowedChars = /^[a-zA-Z\s\-']+$/; // NOSONAR - Account holder name validation pattern
    const char = String.fromCharCode(charCode);

    // Allow control keys (backspace, delete, tab, etc.)
    if (charCode <= 32 || charCode === 8 || charCode === 9 || charCode === 46) { // NOSONAR
      return true; // NOSONAR
    }

    // Block if character doesn't match allowed pattern
    if (!allowedChars.test(char)) {
      event.preventDefault();
      return false;
    }

    return true;
  }

  validatePanHolderName(name: string) {
    const namePattern = /^[a-zA-Z\s]+$/; // NOSONAR - PAN holder name validation pattern

    // Only validate if there's actual content
    if (!name || name.trim().length === 0) {
      this.invalidPanHolderName = false;
    } else {
      // Check if name contains only alphabets and spaces
      this.invalidPanHolderName = !namePattern.test(name.trim());
    }
  }

  validatePanHolderNameInput(event: KeyboardEvent) {
    const charCode = event.which ? event.which : event.keyCode; // NOSONAR - Using deprecated properties for cross-browser compatibility
    // Allow letters (a-z, A-Z) and spaces only
    const allowedChars = /^[a-zA-Z\s]+$/; // NOSONAR - PAN holder name validation pattern
    const char = String.fromCharCode(charCode);

    // Allow control keys (backspace, delete, tab, etc.)
    if (charCode <= 32 || charCode === 8 || charCode === 9 || charCode === 46) {
      return true;
    }

    // Block if character doesn't match allowed pattern
    if (!allowedChars.test(char)) {
      event.preventDefault();
      return false;
    }

    return true;
  }

  validatePanCard(pan: string) {
    const panPattern = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/; // NOSONAR - Indian PAN card format

    // Only validate if there's actual content
    if (!pan || pan.trim().length === 0) {
      this.invalidPanCard = false;
    } else {
      // Convert to uppercase and validate
      const upperPan = pan.trim().toUpperCase();
      this.invalidPanCard = !panPattern.test(upperPan);

      // Update the form data with uppercase version if valid
      if (!this.invalidPanCard) {
        this.formData.pan_card = upperPan;
      }
    }
  }

  validatePanCardInput(event: KeyboardEvent) {
    const charCode = event.which ? event.which : event.keyCode; // NOSONAR - Using deprecated properties for cross-browser compatibility
    const currentValue = (event.target as HTMLInputElement).value;

    // Allow control keys (backspace, delete, tab, etc.)
    if (charCode <= 32 || charCode === 8 || charCode === 9 || charCode === 46) {
      return true;
    }

    // Block if already at max length (10 characters)
    if (currentValue && currentValue.length >= 10) { // NOSONAR
      event.preventDefault();
      return false;
    }

    // Allow only letters and digits (both uppercase and lowercase will be converted)
    const char = String.fromCharCode(charCode);
    if (!/^[A-Za-z0-9]$/.test(char)) { // NOSONAR - Alphanumeric validation pattern
      event.preventDefault();
      return false;
    }

    return true;
  }

  validateGstInput(event: KeyboardEvent) {
    const charCode = event.which ? event.which : event.keyCode; // NOSONAR - Using deprecated properties for cross-browser compatibility
    const currentValue = (event.target as HTMLInputElement).value;

    // Allow control keys (backspace, delete, tab, etc.)
    if (charCode <= 32 || charCode === 8 || charCode === 9 || charCode === 46) {
      return true;
    }

    // Block if already at max length (15 characters)
    if (currentValue && currentValue.length >= 15) { // NOSONAR
      event.preventDefault();
      return false;
    }

    // Allow only letters and digits (both uppercase and lowercase will be converted)
    const char = String.fromCharCode(charCode);
    if (!/^[A-Za-z0-9]$/.test(char)) { // NOSONAR - Alphanumeric validation pattern
      event.preventDefault();
      return false;
    }

    return true;
  }

  checkValues(): boolean {
    return this.formData.bank_acc_number === this.secondAcc_number;
  }

  isAccountNumberValid(): boolean {
    const accNumber = this.formData.bank_acc_number;
    return accNumber && accNumber.length >= 10 && accNumber.length <= 14;
  }

  // Method to trigger change detection for form validation
  private triggerChangeDetection(): void {
    this.cd.detectChanges();
  }

  // Override validation methods to trigger change detection
  validateAccountNumber(accountNumber: string) {
    // Remove any non-numeric characters
    const numericOnly = accountNumber.replace(/\D/g, '');

    // Update the form data with cleaned value
    if (numericOnly !== accountNumber) {
      this.formData.bank_acc_number = numericOnly;
    }

    // Enforce maximum length of 14 digits
    if (numericOnly.length > 14) {
      this.formData.bank_acc_number = numericOnly.substring(0, 14);
    }

    this.triggerChangeDetection();
  }

  validateReenterAccountNumber(accountNumber: string) {
    // Remove any non-numeric characters  
    const numericOnly = accountNumber.replace(/\D/g, '');

    // Update the secondAcc_number with cleaned value
    if (numericOnly !== accountNumber) {
      this.secondAcc_number = numericOnly;
    }

    // Enforce maximum length of 14 digits
    if (numericOnly.length > 14) {
      this.secondAcc_number = numericOnly.substring(0, 14);
    }

    this.triggerChangeDetection();
  }

  // Tab management
  setActiveTab(tabId: number) {
    this.activeTabId = tabId;
    this.activeTabIndex = tabId - 1;
  }

  getActiveTabCSSClass(tabId: number) {
    return tabId === this.activeTabId ? 'active' : '';
  }

  // Draft and Complete actions

  onDraftClick() {
    this.create('draft');
  }

  onCompleteClick() {
    this.create('submit');
  }

  validateNumber(event: KeyboardEvent) {
    const charCode = event.which ? event.which : event.keyCode; // NOSONAR - Using deprecated properties for cross-browser compatibility
    const currentValue = (event.target as HTMLInputElement).value;

    // Allow control keys (backspace, delete, tab, etc.)
    if (charCode <= 32 || charCode === 8 || charCode === 9 || charCode === 46) {
      return true;
    }

    // Block if not a number (0-9)
    if (charCode < 48 || charCode > 57) {
      event.preventDefault();
      return false;
    }

    // Block if already at max length (14 digits)
    if (currentValue && currentValue.length >= 14) { // NOSONAR
      event.preventDefault();
      return false;
    }

    return true;
  }

  validateAccountNumberInput(accountNumber: string) {
    // Remove any non-numeric characters
    const numericOnly = accountNumber.replace(/\D/g, '');

    // Update the form data with cleaned value
    if (numericOnly !== accountNumber) {
      this.formData.bank_acc_number = numericOnly;
    }

    // Enforce maximum length of 14 digits
    if (numericOnly.length > 14) {
      this.formData.bank_acc_number = numericOnly.substring(0, 14);
    }
  }

  validateReenterAccountNumberInput(accountNumber: string) {
    // Remove any non-numeric characters
    const numericOnly = accountNumber.replace(/\D/g, '');

    // Update the secondAcc_number with cleaned value
    if (numericOnly !== accountNumber) {
      this.secondAcc_number = numericOnly;
    }

    // Enforce maximum length of 14 digits
    if (numericOnly.length > 14) {
      this.secondAcc_number = numericOnly.substring(0, 14);
    }
  }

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
  onToastClosed(): void {
    this.showToast = false;
  }

  // Computed property to check if only Profile (Tab 1) is valid (for Draft button)
  get isProfileAndBankValid(): boolean {
    // Tab 1 - Profile: Required fields
    const profileRequiredFields = [
      'name', 'email_id', 'phone_number', 'business_type', 'business_category',
      'website', 'address', 'company_name', 'country', 'state', 'city', 'area_code'
    ];

    for (const field of profileRequiredFields) {
      const value = this.formData[field];
      if (!value || value.toString().trim() === '') {
        return false;
      }
    }

    // Validate Profile formats
    const emailPattern = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/; // NOSONAR - Standard email validation pattern
    if (!emailPattern.test(this.formData.email_id)) return false;

    const phonePattern = /^[6-9]\d{9}$/; // NOSONAR - Indian phone number validation
    if (!phonePattern.test(this.formData.phone_number)) return false;

    const urlPattern = /^(https?):\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(\/.*)?$/; // NOSONAR - URL validation pattern
    if (!urlPattern.test(this.formData.website)) return false;

    const areaCodePattern = /^\d{6}$/; // NOSONAR - Indian area code validation
    if (!areaCodePattern.test(this.formData.area_code)) return false;

    // Draft button only requires Profile tab to be valid
    return true;
  }

  // Computed property to check if form is valid
  get isFormValid(): boolean {
    // Tab 1 - Profile: Required fields
    const profileRequiredFields = [
      'name', 'email_id', 'phone_number', 'business_type', 'business_category',
      'website', 'address', 'company_name', 'country', 'state', 'city', 'area_code'
    ];

    // Check if any profile required field is empty
    for (const field of profileRequiredFields) {
      if (!this.formData[field] || this.formData[field].toString().trim() === '') {
        return false;
      }
    }

    // Tab 2 - Bank Account: Required fields
    const bankRequiredFields = [
      'bank_acc_holder_name', 'bank_ifsc', 'bank_acc_number'
    ];

    // Check if any bank required field is empty
    for (const field of bankRequiredFields) {
      if (!this.formData[field] || this.formData[field].toString().trim() === '') {
        return false;
      }
    }

    // Tab 3 - GST Details: Required fields
    const gstRequiredFields = [
      'gst_number', 'pan_card_holder', 'pan_card'
    ];

    // Check if any GST required field is empty
    for (const field of gstRequiredFields) {
      if (!this.formData[field] || this.formData[field].toString().trim() === '') {
        return false;
      }
    }

    // Check validation states for format errors
    if (this.invalidEmail || this.invalidPhone || this.invalidWebsite ||
      this.invalidAreaCode || this.invalidIfsc || this.invalidGst ||
      this.invalidPanHolderName || this.invalidPanCard) {
      return false;
    }

    // Check bank account number validation
    if (!this.isAccountNumberValid()) {
      return false;
    }

    // Check if account numbers match
    if (!this.secondAcc_number || !this.checkValues()) {
      return false;
    }

    // Contact Person Details: at least one contact is required, and every
    // contact's fields must be filled in with valid formats. Previously this
    // tab was NOT part of isFormValid, so the "Complete" button appeared
    // enabled even when contacts were incomplete — the click then failed
    // validation in validateContacts() with no visual cue as to why. Keep
    // this in sync with validateContacts() below.
    if (this.validateContacts() !== null) {
      return false;
    }

    return true;
  }

  onValidationModalClose(): void {
    this.showValidationModal = false;
    // Switch to the tab with validation error
    if (this.validationTabId) {
      this.activeTabId = this.validationTabId;
      this.activeTabIndex = this.validationTabId - 1;
    }
  }

}



