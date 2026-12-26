import { ChangeDetectorRef, Component, inject, OnInit } from "@angular/core";
import { VmsCardComponent } from "../shared/components/layout-components/vms-card/vms-card.component";
import {
  VmsSelectComponent,
  VmsSelectOption,
} from "../shared/components/forms-components/vms-select/vms-select.component";
import { ApiService } from "../shared/services/api.service";

import { VmsSwitchComponent } from "../shared/components/forms-components/vms-switch/vms-switch.component";
import { VmsButtonComponent } from "../shared/components/forms-components/vms-button/vms-button.component";
import {
  FormArray,
  FormBuilder,
  FormGroup,
  FormControl,
  ReactiveFormsModule,
  FormsModule,
} from "@angular/forms";
import { VmsToastComponent } from "../shared/components/notification-components/vms-toast/vms-toast.component";
import { Subject, takeUntil } from "rxjs";
import { SimpleAccessService } from "../shared/services/simpleaccess.service";

interface Merchant {
  _id: string;
  name: string;
  email: string;
}

interface MerchantResponse {
  data?: Merchant[];
}

interface AcquirerCopy {
  acquirer_id: string;
  merchant_id: string;
  acquirer_name: string;
  is_payin: boolean;
  is_payout: boolean;
}

interface UpdateMerchantRequest {
  child_merchant_id: string;
  acquirers: unknown;
  payout_acquirers: unknown;
  payin_type: boolean;
  payout_type: boolean;
  payin_services: unknown;
  payout_services: unknown;
  is_qr_code: boolean;
  qr_mapping_name: string;
  qr_mapping_code: string;
  smart_rules: unknown;
  qr_mapping: unknown;
  is_bank_transfer: boolean;
  min_bank_transfer_amt: number;
  bank_transfer_details: unknown[];
}

@Component({
  selector: "app-merchant-acquirer-copy",
  imports: [
    VmsCardComponent,
    VmsSelectComponent,
    VmsSwitchComponent,
    VmsButtonComponent,
    ReactiveFormsModule,
    FormsModule,
    VmsToastComponent
],
  templateUrl: "./merchant-acquirer-copy.component.html",
  styleUrl: "./merchant-acquirer-copy.component.scss",
})
export class MerchantAcquirerCopyComponent implements OnInit {
  title = "Merchant Acquirer Copy";
  merchant: VmsSelectOption | null = null;
  merchantList: Merchant[] = [];
  merchantOptions: VmsSelectOption[] = [];
  child_merchant_list: Merchant[] = [];
  childMerchantOptions: VmsSelectOption[] = [];
  showChildMerchant = false;
  myForm: FormGroup;
  private readonly apiService = inject(ApiService);
  childMerchantFormArray: FormArray;
  isLoading = false;
  acquirer_copy: AcquirerCopy;
  private readonly fb = inject(FormBuilder);
  private readonly cdr = inject(ChangeDetectorRef);

  showToast = false;
  toastMessage = "";
  toastType: "success" | "error" | "warning" | "info" = "success";
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;

  constructor() {
    this.myForm = this.fb.group({
      childMerchant: this.fb.array([]),
    });
    this.childMerchantFormArray = this.myForm.get("childMerchant") as FormArray;

    this.acquirer_copy = {
      acquirer_id: "",
      merchant_id: "",
      acquirer_name: "",
      is_payin: false,
      is_payout: false,
    };
  }
  ngOnInit(): void {
    this.loadMerchants();
    this.isLoading = false;
    this.simpleAccessService.getData("Merchant Acquirer Copy", "Merchant Acquirer Copy").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
      this.cdr.detectChanges();
    });
  }

  loadMerchants() {
    this.apiService
      .get<Merchant[] | MerchantResponse>("/merchant/merchant/getMerchantList")
      .subscribe({
        next: (res) => {
          // Handle different response structures
          if (res && Array.isArray(res)) {
            this.merchantList = res;
          } else if (res && "data" in res && Array.isArray(res.data)) {
            this.merchantList = res.data;
          } else {
            console.warn("Unexpected response structure:", res);
            this.merchantList = [];
          }

          // Transform merchants to select options
          this.merchantOptions = this.merchantList.map((merchant) => ({
            id: merchant._id,
            itemName: merchant.name,
          }));
        },
        error: (err) => {
          console.error("Error loading merchants:", err);
          this.merchantList = [];
          this.merchantOptions = [];
        },
      });
  }

  getMerchantList(merchant_id: string) {
    this.child_merchant_list = this.merchantList.filter(
      (subelement) => subelement._id !== merchant_id
    );

    // Transform child merchants to select options
    this.childMerchantOptions = this.child_merchant_list.map((merchant) => ({
      id: merchant._id,
      itemName: merchant.name,
    }));

    this.showChildMerchant = true;
  }

  onSelectChange(event: VmsSelectOption) {
    this.merchant = event;

    if (this.merchant) {
      this.getMerchantList(this.merchant.id);
      // Clear previous selections
      this.childMerchantFormArray.clear();
    }
  }

  onChildMerchantChange(selectedOptions: VmsSelectOption | VmsSelectOption[]) {
    // Clear the form array first
    this.childMerchantFormArray.clear();

    // Handle both single and multiple selections
    const selections = Array.isArray(selectedOptions)
      ? selectedOptions
      : [selectedOptions];

    // Add selected merchant IDs to the form array
    selections.forEach((option) => {
      if (option?.id) {
        this.childMerchantFormArray.push(new FormControl(option.id));
      }
    });
  }

  onSave() {
    this.isLoading = true;

    if (!this.merchant) {
      console.warn("No merchant selected");
      return;
    }

    // Set the merchant ID for the acquirer copy
    this.acquirer_copy.merchant_id = this.merchant.id;

    this.apiService
      .get(`/merchant/merchant/byid/${this.acquirer_copy.merchant_id}`)
      .subscribe({
        next: (customer) => { // NOSONAR

          for (const merch_id in this.childMerchantFormArray.value) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const customerData = customer as any;
            const request: UpdateMerchantRequest = {
              child_merchant_id: this.childMerchantFormArray.value[merch_id],
              acquirers: customerData.data.acquirers ? customerData.data.acquirers : "",
              payout_acquirers: customerData.data.payout_acquirers
                ? customerData.data.payout_acquirers
                : "",
              payin_type: this.acquirer_copy.is_payin,
              payout_type: this.acquirer_copy.is_payout,
              payin_services: customerData.data.services
                ? customerData.data.services
                : "",
              payout_services: customerData.data.payout_services
                ? customerData.data.payout_services
                : "",
              is_qr_code: customerData.data.is_qr_code
                ? customerData.data.is_qr_code
                : false,
              qr_mapping_name: customerData.data.qr_mapping_name
                ? customerData.data.qr_mapping_name
                : "",
              qr_mapping_code: customerData.data.qr_mapping_code
                ? customerData.data.qr_mapping_code
                : "",
              smart_rules: customerData.data.rules ? customerData.data.rules : "",
              qr_mapping: customerData.data.qr_mapping
                ? customerData.data.qr_mapping
                : "",
              is_bank_transfer: customerData.data.is_bank_transfer
                ? customerData.data.is_bank_transfer
                : false,
              min_bank_transfer_amt: customerData.data.min_bank_transfer_amt
                ? customerData.data.min_bank_transfer_amt
                : 0,
              bank_transfer_details: customerData.data.bank_transfer_details
                ? customerData.data.bank_transfer_details
                : [],
            };

            this.updateMerchantData(request);
            this.showSuccessToast("Merchant Acquirers Copied Successfully");
            this.cdr.detectChanges();
          }
        },
        error: (err) => {
          console.error("Error loading merchant data:", err);
          this.showErrorToast("Failed to load merchant data");
          this.isLoading = false;
          this.cdr.detectChanges();

        },
      });
  }

  onChange(merchant: Merchant, event: Event | boolean) {
    const isChecked =
      typeof event === "boolean"
        ? event
        : (event.target as HTMLInputElement)?.checked || false;

    this.childMerchantFormArray = this.myForm.get("childMerchant") as FormArray;

    if (isChecked) {
      // You can store either the ID or the name, depending on your needs
      this.childMerchantFormArray.push(new FormControl(merchant._id)); // Store ID
      // Or if you want to store the name: this.childMerchantFormArray.push(new FormControl(merchant.name));
    } else {
      const index = this.childMerchantFormArray.controls.findIndex(
        (x) => x.value === merchant._id
      );
      if (index > -1) {
        this.childMerchantFormArray.removeAt(index);
      }
    }
  }

  updateMerchantData(request: UpdateMerchantRequest) {
    const req = {
      model: "merchant",
      data: request,
    };

    this.apiService.post("/merchant/merchant/updateAcquirers", req).subscribe({
      next: (res: unknown) => {
        const response = res as { status?: boolean };
        if (response.status === true) {
          this.isLoading = false;
          // Clear all selections and form inputs
          this.merchant = null;
          this.acquirer_copy = {
            acquirer_id: "",
            merchant_id: "",
            acquirer_name: "",
            is_payin: false,
            is_payout: false,
          };
          this.childMerchantFormArray.clear();
          this.child_merchant_list = [];
          this.childMerchantOptions = [];
          this.merchantList = [];
          this.showChildMerchant = false;
          this.showSuccessToast("Merchant Acquirers Copied Successfully");
          this.cdr.detectChanges();
        }
      },
      error: (err: unknown) => {
        console.error("Error updating merchant data:", err);
        this.showErrorToast("Failed to update merchant data");
        this.isLoading = false;
        this.cdr.detectChanges();
      },
    });
  }

  // No need for event handlers when using ngModel - two-way binding handles this automatically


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

  onReset(): void {
    this.merchant = null;
    this.acquirer_copy = {
      acquirer_id: "",
      merchant_id: "",
      acquirer_name: "",
      is_payin: false,
      is_payout: false,
    };
    this.childMerchantFormArray.clear();
    this.child_merchant_list = [];
    this.childMerchantOptions = [];
    this.showChildMerchant = false;
    this.cdr.detectChanges();
  }
}


