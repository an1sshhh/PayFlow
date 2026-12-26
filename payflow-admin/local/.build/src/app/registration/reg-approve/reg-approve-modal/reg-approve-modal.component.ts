import {
  Component,
  OnInit,
  OnChanges,
  SimpleChanges,
  ChangeDetectorRef,
  inject,
  input,
  output
} from "@angular/core";

import { FormsModule } from "@angular/forms";
import { environment } from "../../../../environments/environment";
import { BackendService } from "../../../shared/services/backend.service";
import { Subscription } from "rxjs";
import { Router } from "@angular/router";

// VMS Components
import { VmsInputComponent } from "../../../shared/components/forms-components/vms-input/vms-input.component";
import { VmsButtonComponent } from "../../../shared/components/forms-components/vms-button/vms-button.component";
import { VmsCheckboxComponent } from "../../../shared/components/forms-components/vms-checkbox/vms-checkbox.component";
import { VmsSpinnerComponent } from "../../../shared/components/ui-components/vms-spinner/vms-spinner.component";
import { VmsToastComponent } from "../../../shared/components/notification-components/vms-toast/vms-toast.component";

export interface ApprovalItem {
  key: string;
  value: any;
  is_approve: boolean;
  is_reject: boolean;
  note: string;
}

@Component({
  selector: "app-reg-approve-modal",
  imports: [
    FormsModule,
    VmsInputComponent,
    VmsButtonComponent,
    VmsCheckboxComponent,
    VmsSpinnerComponent,
    VmsToastComponent
],
  templateUrl: "./reg-approve-modal.component.html",
  styleUrl: "./reg-approve-modal.component.scss",
})
export class RegApproveModalComponent implements OnInit, OnChanges {
  readonly ruleId = input("");
  readonly registrationData = input<any>(null);
  readonly isEdit = input("true");
  readonly onSave = output<any>(); //NOSONAR
  readonly onCancel = output<void>(); //NOSONAR
  readonly editAccess = input<any>();
  customer: any = null;
  registration: any = null;
  displayError = false;
  allChecked = false;
  isLoading$ = false;
  isProceeding = false;
  role_id: string | null = null;
  API_URL = environment.apiUrl;
  model: any = {
    registration_location: "",
    name: "",
    isd_code: "91",
    phone_number: "",
    email_id: "",
    company_name: "",
    website: "",
    address: "",
    city: "",
    area_code: "",
    business_type: "",
    business_category: "",
    monthly_transactions: "",
    employees: "",
    current_gatewaye: "",
    isstartup: "",
    country: "",
    state: "",
    bank_acc_number: "",
    bank_ifsc: "",
    bank_acc_holder_name: "",
    bank_acc_type: "",
    bank_acc_note: "",
    gst_number: "",
    pan_card: "",
    pan_card_holder: "",
    about_company: "",
    about_us: "",
    contact_us: "",
    privacy_policy: "",
    tandc: "",
    cancellation_refund_policy: "",
    image: "",
    attachment: "",
    document: [
      {
        name: "",
        desc: "",
      },
    ],
    contacts: [],
  };
  obj_array: any[] = [];
  model_new: any;
  approval_items: ApprovalItem[] = [];
  documents: any;
  contacts: any;
  showEmailVerified = false;
  websiteVerified = false;
  phoneVerified = false;
  displayNote: boolean = false;
  ID: any;

  // Toast properties
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  private readonly subscriptions: Subscription[] = [];

  private readonly backendService = inject(BackendService);
  private readonly cd = inject(ChangeDetectorRef);
  private readonly router = inject(Router);


  statusOptions = [
    { id: "APPROVED", itemName: "Approved" },
    { id: "UNAPPROVED", itemName: "Unapproved" },
    { id: "UNDER_APPROVED", itemName: "Under Review" },
    { id: "REJECTED", itemName: "Rejected" },
  ];


  ngOnInit(): void {
    this.isLoading$ = true;

    const ruleId = this.ruleId();
    if (ruleId) {
      this.loadCustomer();
      this.getMerchantDataByID(ruleId);
      this.role_id = localStorage.getItem("ROLE");
    } else {
      this.isLoading$ = false;

    }
  }
  ngOnChanges(changes: SimpleChanges): void {

    if (changes["ruleId"] && changes["ruleId"].currentValue) { // NOSONAR
      this.loadCustomer();
      this.getMerchantDataByID(changes["ruleId"].currentValue);
    }

    if (
      changes["selectedRegistrationData"] &&
      !changes["selectedRegistrationData"].firstChange
    ) {
      this.loadCustomer();
    }
  }
  loadCustomer(): void {
    this.isLoading$ = true;
    const ruleId = this.ruleId();
    if (ruleId) {
      const sb = this.backendService
        .findById(
          ruleId,
          [
            "status",
            "fname",
            "lname",
            "phone",
            "email",
            "company_name",
            "company_website",
            "kyc_documents.code",
            "kyc_documents.name",
            "kyc_documents.desc",
          ],
          "merchant_registration"
        )
        .subscribe({
          next: (customer: any) => {
            this.isLoading$ = false;
            this.customer = customer;

            this.registration = customer; // Set registration data

            this.cd.detectChanges();
          },
          error: (err) => {
            console.error('Error loading customer:', err);
            this.showErrorToast('Failed to load registration data. Please try again.');
            this.isLoading$ = false;
            this.cd.detectChanges();
          }
        });
      this.subscriptions.push(sb);
    } else {
      this.isLoading$ = false;
      this.initializeEmptyRegistration();
    }
  }
  getMerchantDataByID(mrt_id: any) {
    this.isLoading$ = true;
    this.backendService
      .getMerchantOnboardingData(mrt_id)
      .subscribe({
        next: (result: any) => {
          this.model = result["data"] || result;
          this.documents = result["documents"]
            ? result["documents"].document_data
            : [];
          this.contacts = result["contacts"] ? result["contacts"] : [];

          this.model_new = { ...this.model };
          this.transformModelKeys();
          this.setVerificationFlags();
          this.cleanupModelData();
          this.buildApprovalItems();

          this.isLoading$ = false;
          this.cd.detectChanges();
        },
        error: (err) => {
          console.error('Error loading merchant data:', err);
          this.showErrorToast('Failed to load merchant data. Please try again.');
          this.cd.detectChanges();
        }
      });
  }

  private transformModelKeys(): void {
    const keyMappings = this.getKeyMappings();

    keyMappings.forEach(mapping => {
      this.renameKey(mapping.oldKey, mapping.newKey);
    });
  }

  private getKeyMappings(): { oldKey: string; newKey: string }[] {
    return [
      { oldKey: 'about_company', newKey: 'About Company' },
      { oldKey: 'address', newKey: 'Address' },
      { oldKey: 'area_code', newKey: 'Area Code' },
      { oldKey: 'bank_acc_holder_name', newKey: 'Bank Acc Holder Name' },
      { oldKey: 'bank_acc_number', newKey: 'Bank Acc Number' },
      { oldKey: 'bank_ifsc', newKey: 'IFSC Code' },
      { oldKey: 'business_category', newKey: 'Business Category' },
      { oldKey: 'business_type', newKey: 'Business Type' },
      { oldKey: 'city', newKey: 'City' },
      { oldKey: 'company_name', newKey: 'Company Name' },
      { oldKey: 'country', newKey: 'Country' },
      { oldKey: 'current_gatewaye', newKey: 'Payment Gateway' },
      { oldKey: 'email_id', newKey: 'Email Id' },
      { oldKey: 'employees', newKey: 'No of Employees' },
      { oldKey: 'gst_number', newKey: 'GST Number' },
      { oldKey: 'isd_code', newKey: 'ISD Code' },
      { oldKey: 'isstartup', newKey: 'It is a start-up?' },
      { oldKey: 'monthly_transactions', newKey: 'Monthly Transactions' },
      { oldKey: 'name', newKey: 'Name' },
      { oldKey: 'pan_card', newKey: 'PAN Card' },
      { oldKey: 'pan_card_holder', newKey: 'PAN Card Holder Name' },
      { oldKey: 'percent', newKey: 'Percent' },
      { oldKey: 'phone_number', newKey: 'Phone Number' },
      { oldKey: 'state', newKey: 'State' },
      { oldKey: 'website', newKey: 'Website' },
      { oldKey: 'about_us', newKey: 'About US' },
      { oldKey: 'cancellation_refund_policy', newKey: 'Cancellation or Refund Policy' },
      { oldKey: 'contact_us', newKey: 'Contact US' },
      { oldKey: 'privacy_policy', newKey: 'Privacy Policy' },
      { oldKey: 'tandc', newKey: 'Terms and Conditions' }
    ];
  }

  private renameKey(oldKey: string, newKey: string): void {
    if (oldKey in this.model_new) {
      this.model_new[newKey] = this.model_new[oldKey];
      delete this.model_new[oldKey];
    }
  }

  private setVerificationFlags(): void {
    this.showEmailVerified = this.isFieldVerified('Email Id', 'email_verified');
    this.phoneVerified = this.isFieldVerified('Phone Number', 'phone_verified');
    this.websiteVerified = this.isFieldVerified('Website', 'website_verified');
  }

  private isFieldVerified(fieldName: string, verificationKey: string): boolean {
    return !!(
      this.model_new[fieldName] &&
      this.model_new[verificationKey] &&
      this.model_new[verificationKey] === 'V'
    );
  }

  private cleanupModelData(): void {
    delete this.model_new._id;
    delete this.model_new.assigned_to;
  }

  private buildApprovalItems(): void {
    this.approval_items = Object.keys(this.model_new).map((key) => ({
      key: key,
      value: this.model_new[key],
      is_approve: false,
      is_reject: false,
      note: "",
    }));
  }

  // The 'contacts' field stores an array of contact-person objects (name,
  // designation, phone_number, email_id), not a scalar. The template used to
  // hide the value column entirely for this key (@if (item.key !== 'contacts')),
  // which is why "Contacts" always rendered blank on the Edit screen even
  // though the data was saved correctly. Render a readable summary instead.
  getContactsDisplay(value: any): string {
    let contactsArr: any[] = [];

    if (Array.isArray(value)) {
      contactsArr = value;
    } else if (typeof value === 'string' && value.trim()) {
      try {
        const parsed = JSON.parse(value);
        contactsArr = Array.isArray(parsed) ? parsed : [];
      } catch {
        return value;
      }
    } else if (value && typeof value === 'object') {
      contactsArr = Object.values(value);
    }

    if (!contactsArr.length) return '';

    return contactsArr
      .map((c) => {
        const name = c?.name || '';
        const designation = c?.designation ? ` (${c.designation})` : '';
        const phone = c?.phone_number ? ` | ${c.phone_number}` : '';
        const email = c?.email_id ? ` | ${c.email_id}` : '';
        return `${name}${designation}${phone}${email}`.trim();
      })
      .filter((line) => line)
      .join('; ');
  }



  initializeEmptyRegistration(): void {
    this.registration = {
      name: "",
      email_id: "",
      phone_number: "",
      company_name: "",
      approver_status: "UNAPPROVED",
    };
  }


  onApproveChange(item: any, isChecked: boolean, index: number): void {

    if (!item) return;

    // Update the item's approve status
    item.is_approve = isChecked;

    // If approving, ensure reject is false
    if (isChecked) {
      item.is_reject = false;
      item.note = "";
    }

    this.updateObjArray(item, isChecked, "A", "");
  }

  onRejectChange(item: any, isChecked: boolean, index: number): void {

    if (!item) return;

    // Update the item's reject status
    item.is_reject = isChecked;

    // If rejecting, ensure approve is false
    if (isChecked) {
      item.is_approve = false;
      // Note will be handled separately in onNoteChange
    }

    this.updateObjArray(item, isChecked, "R", item.note || "");
  }

  onNoteChange(item: any, noteValue: any): void {

    if (!item) return;

    // Update the item's note
    item.note = noteValue;

    // If there's a rejection, update the obj_array
    if (item.is_reject) {
      this.updateObjArray(item, true, "R", noteValue);
    }
  }

  private updateObjArray(
    item: any,
    isChecked: boolean,
    action_val: string,
    reject_note: string
  ): void {
    // Remove existing entry for this item
    const existingIndex = this.obj_array.findIndex(
      (obj) => obj[item.key] === item.value
    );

    if (existingIndex !== -1) {
      this.obj_array.splice(existingIndex, 1);
    }

    // Add new entry if checked
    if (isChecked) {
      let obj: any = {};
      obj[item.key] = item.value;

      if (action_val === "A") {
        obj.is_approve = true;
        obj.is_reject = false;
        obj.note = "";
      } else if (action_val === "R") {
        obj.is_approve = false;
        obj.is_reject = true;
        obj.note = reject_note;

        // Show note requirement if rejecting without note
        if (!reject_note) {
          this.displayNote = true;
        }
      }

      this.obj_array.push(obj);
    }

  }

  save(): void {

    // Check if validation passes
    this.check();

    if (this.allChecked) {
      this.displayError = false;
      this.isProceeding = true;


      // Call the save method
      const sb = this.backendService.ApproveMerchantRequests(this.ruleId(), this.obj_array).subscribe((res: any) => { // NOSONAR

        if (res.id) {
          this.showSuccessToast('Registration request processed successfully!');
          this.onSave.emit(res);
          // TODO: The 'emit' function requires a mandatory void argument
          this.onCancel.emit();
        } else {
          this.showErrorToast('Failed to process the registration request. Please try again.');
          console.error('Failed to save the record');
          // TODO: The 'emit' function requires a mandatory void argument
          this.onCancel.emit();
        }

        this.isProceeding = false;
      }, (error) => {
        this.showErrorToast('An error occurred while processing the request.');
        console.error('Error processing request:', error);
        this.isProceeding = false;
      });

      this.subscriptions.push(sb);
    } else {
      // Show validation message
      this.displayError = true;
    }
  }
  check(): void {
    // Check if all required validations pass
    const rejectedItems = this.approval_items.filter(item => item.is_reject);
    const rejectedWithoutNotes = rejectedItems.filter(item => !item.note || item.note.trim() === '');

    // Check if at least one checkbox is selected for each item
    const unselectedItems = this.approval_items.filter(item =>
      !item.is_approve && !item.is_reject &&
      item.key !== 'email_verified' &&
      item.key !== 'phone_verified' &&
      item.key !== 'website_verified'
    );

    // If there are rejected items without notes or unselected items, validation fails
    this.allChecked = rejectedWithoutNotes.length === 0 && unselectedItems.length === 0;

  }

  cancel(): void {
    // Clear any validation message left from a failed save attempt
    this.displayError = false;
    this.allChecked = false;
    // TODO: The 'emit' function requires a mandatory void argument
    this.onCancel.emit();
  }

  getModelArray() {
    if (!this.model_new || typeof this.model_new !== "object") {
      return [];
    }

    return Object.keys(this.model_new).map((key) => ({
      key: key,
      value: this.model_new[key],
      is_approve: false,
      is_reject: false,
      note: "",
    }));
  }

  // Toast methods following KYC configuration pattern
  private showSuccessToast(message: string): void {
    this.showToast = false; // Reset first

    // Use setTimeout to ensure proper rendering
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = 'success';
      this.showToast = true;
      this.cd.markForCheck();
      this.cd.detectChanges();
    }, 10);
  }

  private showErrorToast(message: string): void {
    this.showToast = false; // Reset first

    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = 'error';
      this.showToast = true;
      this.cd.markForCheck();
      this.cd.detectChanges();
    }, 10);
  }

  private showInfoToast(message: string): void {
    this.showToast = false; // Reset first

    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = 'info';
      this.showToast = true;
      this.cd.markForCheck();
      this.cd.detectChanges();
    }, 10);
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cd.detectChanges();
  }


}


