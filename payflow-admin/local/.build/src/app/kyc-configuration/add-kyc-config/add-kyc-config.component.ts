/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  ChangeDetectorRef,
  Component,
  inject,
  OnInit,
  OnChanges,
  SimpleChanges,
  input,
  output
} from "@angular/core";
import { SimpleAccessService } from "../../shared/services/simpleaccess.service";
import {
  VmsSelectComponent,
  VmsSelectOption,
} from "../../shared/components/forms-components/vms-select/vms-select.component";
import { VmsButtonComponent } from "../../shared/components/forms-components/vms-button/vms-button.component";

import { ApiService } from "../../shared/services/api.service";
import { FormsModule } from "@angular/forms";
import { VmsInputComponent } from "../../shared/components/forms-components/vms-input/vms-input.component";
import { VmsTextAreaComponent } from "../../shared/components/forms-components/vms-text-area/vms-text-area.component";
import { VmsCheckboxComponent } from "../../shared/components/forms-components/vms-checkbox/vms-checkbox.component";
import { Subject, takeUntil } from "rxjs";

import { VmsSpinnerComponent } from "../../shared/components/ui-components/vms-spinner/vms-spinner.component";

@Component({
  selector: "app-add-kyc-config",
  imports: [
    VmsSelectComponent,
    VmsButtonComponent,
    VmsTextAreaComponent,
    FormsModule,
    VmsInputComponent,
    VmsCheckboxComponent,
    VmsSpinnerComponent
],
  templateUrl: "./add-kyc-config.component.html",
  styleUrl: "./add-kyc-config.component.scss",
})
export class AddKycConfigComponent implements OnInit, OnChanges {
  readonly id = input<string>();
  readonly modalClose = output<void>();
  readonly saveResult = output<any>();
  businessType: { id: string; itemName: string } = { id: "", itemName: "" };

  BusinessTypeData: {
    _id: string;
    code: string;
    name: string;
    image?: string;
    status?: string;
  }[] = [];
  document_type = [
    { code: "personal_identity", name: "Personal Identification" },
    { code: "business_identity_proof", name: "Business Identity Proof" },
    { code: "business_address", name: "Business Adress Of Operatig Office" },
    { code: "finance_proof", name: "Financial Proof" },
    { code: "others", name: "Others" },
    
  ];
  get documentTypeOptions(): VmsSelectOption[] {
    return this.document_type.map((doc) => ({
      id: doc.code,
      itemName: doc.name,
    }));
  }
  items: any[] = [];

  filtermodel: {
    model: string;
    filters: Record<string, string | boolean | unknown>; // NOSONAR
    sortby: string;
    page: number;
    pagesize: number;
    sortdirection: number;
    fields: string[];
  } = {
      model: "businesstypes",
      filters: {},
      sortby: "code",
      page: 0,
      pagesize: 10,
      sortdirection: -1,
      fields: ["code", "name", "image", "status"],
    };
  options: VmsSelectOption[] = [];
  value: { id: string; itemName: string } = { id: "", itemName: "" };
  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess = false;

  isLoading = false;
  ngOnInit(): void {
    this.filterData();
    this.loadCustomer();
    this.simpleAccessService.getData("Configurations", "KYC Configuration").pipe(takeUntil(this.destroy$)).subscribe((data: any) => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
      this.cdr.detectChanges();
    });
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes["id"]) {
      const curr = changes["id"].currentValue;
      if (curr) {
        this.loadCustomer();
      } else {
        // Reset state when switching to add mode (no id)
        this.businessType = { id: "", itemName: "" };
        this.value = { id: "", itemName: "" };
        this.items = [];
        this.cdr.detectChanges();
      }
    }
  }

  filterData() {
    this.isLoading = true;
    this.apiService.post("/base/filter", this.filtermodel).subscribe({
      next: (res: any) => {
        this.BusinessTypeData = res.data.items;
        const transformedOptions = res.data.items.map((item: any) => ({
          id: item._id,  // Use _id for the value to send to backend
          itemName: item.name,  // Display name in dropdown
        }));
        this.options = transformedOptions;

        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error(err);
        this.isLoading = false;
        this.cdr.detectChanges();
      },
    });
  }

  onBusinessTypeChange(event: any) {
    this.businessType = { id: event.id, itemName: event.itemName };
    this.value = { id: event.id, itemName: event.itemName };
    this.cdr.detectChanges();
  }

  add() {
    this.items.push({
      documenttype: "",
      selection_type: "",
      documentname: "",
      description: "",
      mandatory: false,
    });
  }

  onDocumentTypeChange(event: any, index: number): void {
    this.items[index].documenttype = event.id;
    this.cdr.detectChanges();
  }

  getSelectedDocumentType(documentTypeId: string): { id: string; itemName: string } {
    const docType = this.document_type.find(doc => doc.code === documentTypeId);
    return docType ? { id: docType.code, itemName: docType.name } : { id: "", itemName: "" };
  }

  save() {
    if (!this.businessType?.id) {
      alert("Please select business type");
      return;
    }

    // Validate that items have required fields
    if (this.items.length === 0) {
      alert("Please add at least one document");
      return;
    }

    // Validate each item has required fields
    for (let i = 0; i < this.items.length; i++) {
      const item = this.items[i];
      if (!item.documenttype || !item.documentname) {
        alert(`Please fill all required fields for document ${i + 1}`);
        return;
      }
    }

    const currentId = this.id();
    const docjson: any = {
      business_type: this.businessType.id,
      document_data: this.items
    };

    // Include _id when updating an existing config so the activity log correctly records it as Update
    if (currentId) {
      docjson._id = currentId;
    }

    this.apiService.post("/base/createDocument/document", docjson).subscribe({
      next: (res: any) => {
        if (res.status === true) {
          // Check if it was an update or create based on the response data
          const isUpdate = res.data && res.data.updatedAt && res.data.createdAt && 
                          new Date(res.data.updatedAt).getTime() > new Date(res.data.createdAt).getTime();
          
          const message = isUpdate 
            ? "KYC Configuration updated successfully" 
            : "KYC Configuration created successfully";
          
          this.saveResult.emit({ 
            status: true, 
            message: message, 
            data: res.data 
          });
          // TODO: The 'emit' function requires a mandatory void argument
          this.modalClose.emit();
          this.cdr.detectChanges();
        } else {
          const message = res.message || "Failed to save KYC Configuration";
          this.saveResult.emit({ status: false, message: message });
        }
      },
      error: (err) => {
        console.error('Error saving document:', err);
        const errorMessage = err.error?.message || err.message || "Failed to save KYC Configuration";
        this.saveResult.emit({ status: false, message: errorMessage });
      },
    });
  }

  cancel() {
    // TODO: The 'emit' function requires a mandatory void argument
    this.modalClose.emit();
    this.cdr.detectChanges();
  }

  loadCustomer() {
    this.isLoading = true;
    const id = this.id();
    if (!id) {
      // Ensure loading state is cleared when creating a new config
      this.isLoading = false;
      return;
    }
    this.apiService
      .post("/base/find/data/byId", {
        model: "document",
        id: id,
        fields: ["business_type", "document_data"],
      })
      .subscribe({
        next: (res: any) => {
          if (res) {
            // Ensure documenttype is stored as string, not object
            this.items = res.document_data?.map((item: any) => ({
              ...item,
              documenttype: typeof item.documenttype === 'object' ? item.documenttype.id : item.documenttype
            })) || [];

            // Find the business type in BusinessTypeData to get the name
            const businessTypeData = this.BusinessTypeData.find(
              (item: any) => item._id === res.business_type
            );
            
            if (businessTypeData) {
              this.value = { id: businessTypeData._id, itemName: businessTypeData.name };
              this.businessType = { id: businessTypeData._id, itemName: businessTypeData.name };
            } else {
              this.businessType = { id: res.business_type, itemName: "" };
              this.value = { id: res.business_type, itemName: "" };
            }
            
            this.isLoading = false;
            this.cdr.detectChanges();
          }
        },
        error: (err) => {
          this.isLoading = false;
          this.cdr.detectChanges();
          console.error(err);
        },
      });
  }
}


