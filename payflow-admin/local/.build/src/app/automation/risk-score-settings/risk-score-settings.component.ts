import { Component, inject, OnInit, ChangeDetectorRef } from "@angular/core";

import { FormsModule } from "@angular/forms";
import { ApiService } from "../../shared/services/api.service";
import { environment } from "../../../environments/environment";
import { VmsButtonComponent } from "../../shared/components/forms-components/vms-button/vms-button.component";
import { VmsInputComponent } from "../../shared/components/forms-components/vms-input/vms-input.component";
import {
  VmsSelectComponent,
  VmsSelectOption,
} from "../../shared/components/forms-components/vms-select/vms-select.component";
import { VmsBadgeComponent } from "../../shared/components/ui-components/vms-badge/vms-badge.component";
import { VmsModalComponent } from "../../shared/components/layout-components/vms-modal/vms-modal.component";
import { VmsToastComponent } from "../../shared/components/notification-components/vms-toast/vms-toast.component";
import { Subject, takeUntil } from "rxjs";
import { SimpleAccessService } from "../../shared/services/simpleaccess.service";

interface ApiAttributeOption {
  item_id: number;
  item_text: string;
}

interface RiskRule {
  _id?: string;
  parmanent: {
    threshold: number | string;
    attribute: ApiAttributeOption[];
  };
  temporary: {
    threshold: number | string;
    duration: number | string;
    attribute: ApiAttributeOption[];
  };
  billing_risk: RiskFactor[];
  type: string;
}

interface RiskFactor {
  name: string;
  to: number;
  between: number;
  and: number;
}

@Component({
  selector: "app-risk-score-settings",
  standalone: true,
  imports: [
    FormsModule,
    VmsButtonComponent,
    VmsInputComponent,
    VmsSelectComponent,
    VmsBadgeComponent,
    VmsModalComponent,
    VmsToastComponent
],
  templateUrl: "./risk-score-settings.component.html",
  styleUrl: "./risk-score-settings.component.scss",
})
export class RiskScoreSettingsComponent implements OnInit {
  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);

  showToast = false;
  toastMessage = "";
  toastType: "success" | "error" | "warning" | "info" = "success";

  API_URL = environment.apiUrl;

  riskRule: RiskRule = {
    parmanent: {
      threshold: "",
      attribute: [],
    },
    temporary: {
      threshold: "",
      duration: "",
      attribute: [],
    },
    billing_risk: [],
    type: "rule_setting",
  };

  isLoading = false;
  showEditModal = false;

  // Dropdown options
  permanentAttributeOptions: VmsSelectOption[] = [
    { id: 1, itemName: "Bin" },
    { id: 2, itemName: "Customer Id" },
    { id: 3, itemName: "Country" },
    { id: 4, itemName: "Email" },
    { id: 5, itemName: "Fingureprint" },
    { id: 6, itemName: "Payment Card Fingureprint" },
  ];

  temporaryAttributeOptions: VmsSelectOption[] = [
    { id: 1, itemName: "Country" },
    { id: 2, itemName: "Email" },
    { id: 3, itemName: "Email Domain" },
    { id: 4, itemName: "Fingureprint" },
    { id: 5, itemName: "IP Address" },
    { id: 6, itemName: "Payment Card Fingureprint" },
    { id: 7, itemName: "Address (street number/postal code)" },
  ];

  riskScoreList = [
    { name: "Billing Address Velocity" },
    { name: "Declined Payment Instrument Velocity" },
    { name: "Device Velocity" },
    { name: "Email Velocity" },
    { name: "Has Fake Name" },
    { name: "Has Mismatched Bank Country" },
    { name: "Has Mismatched Billing Address Country" },
    { name: "Has Mismatched Holder Name" },
    { name: "Has Mismatched Time Zone" },
    { name: "IP Velocity" },
    { name: "Is High Risk Country" },
    { name: "Is Hosting" },
    { name: "Is Proxy" },
    { name: "Is Tor" },
    { name: "Is VPN" },
    { name: "Payment Instrument Velocity" },
  ];

  get riskScoreOptions(): VmsSelectOption[] {
    return this.riskScoreList.map((r) => ({ id: r.name, itemName: r.name }));
  }

  filtermodel = {
    model: "rule_setting",
    filters: {},
    sortby: "_id",
    page: 0,
    pagesize: 10,
    sortdirection: -1,
    fields: [],
  };

  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;


  ngOnInit(): void {
    this.loadRiskSettings();
    this.simpleAccessService.getData("Automation", "Risk Score Settings").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
      this.cdr.detectChanges();
    });
  }

  // Helper methods to convert between API format and VMS select format
  private convertApiAttributesToVmsOptions(
    apiAttributes: ApiAttributeOption[]
  ): VmsSelectOption[] {
    return (
      apiAttributes?.map((attr) => ({
        id: attr.item_id,
        itemName: attr.item_text,
      })) || []
    );
  }

  // Get selected options for permanent attributes in VMS format
  get selectedPermanentAttributes(): VmsSelectOption[] {
    return this.convertApiAttributesToVmsOptions(
      this.riskRule.parmanent?.attribute || []
    );
  }

  // Get selected options for temporary attributes in VMS format
  get selectedTemporaryAttributes(): VmsSelectOption[] {
    return this.convertApiAttributesToVmsOptions(
      this.riskRule.temporary?.attribute || []
    );
  }

  loadRiskSettings(): void {
    this.isLoading = true;
    this.apiService
      .post<{ items?: RiskRule[] }>(
        this.API_URL + "/base/filter",
        this.filtermodel
      )
      .subscribe({
        next: (response) => {
          if (response.data?.items?.length) {
            this.riskRule = response.data.items[0];
          }
          this.isLoading = false;
          this.cdr.detectChanges();
        },
        error: (err) => {
          console.error("Error loading risk settings:", err);
          this.isLoading = false;
          this.cdr.detectChanges();
        },
      });
  }



  openEditModal(): void {
    this.showEditModal = true;
  }

  closeEditModal(): void {
    this.showEditModal = false;
  }

  onPermanentAttributeChange(
    selectedOptions: VmsSelectOption | VmsSelectOption[]
  ): void {
    // Handle both single and multiple selections
    const selections = Array.isArray(selectedOptions)
      ? selectedOptions
      : [selectedOptions];
    // Convert VmsSelectOption format to API format
    this.riskRule.parmanent.attribute = selections
      .filter((option) => option !== null)
      .map((option) => ({
        item_id: Number(option.id),
        item_text: option.itemName,
      }));
  }

  onTemporaryAttributeChange(
    selectedOptions: VmsSelectOption | VmsSelectOption[]
  ): void {
    // Handle both single and multiple selections
    const selections = Array.isArray(selectedOptions)
      ? selectedOptions
      : [selectedOptions];
    // Convert VmsSelectOption format to API format
    this.riskRule.temporary.attribute = selections
      .filter((option) => option !== null)
      .map((option) => ({
        item_id: Number(option.id),
        item_text: option.itemName,
      }));
  }

  addRiskFactor(selectedOption: VmsSelectOption | VmsSelectOption[]): void {
    // Handle single selection for adding risk factors
    const option = Array.isArray(selectedOption)
      ? selectedOption[0]
      : selectedOption;

    if ( // NOSONAR
      option && // NOSONAR
      option.itemName && // NOSONAR
      !this.riskRule.billing_risk.find((r) => r.name === option.itemName) // NOSONAR
    ) {
      this.riskRule.billing_risk.push({
        name: option.itemName,
        to: 12,
        between: 14,
        and: 55,
      });
    }
  }

  deleteRiskFactor(index: number): void {
    this.riskRule.billing_risk.splice(index, 1);
  }

  saveRiskSettings(): void {
    const requiredFields = {
      parmanent_threshold: this.riskRule.parmanent.threshold,
      temporary_threshold: this.riskRule.temporary.threshold,
      temporary_duration: this.riskRule.temporary.duration,
    };

    // Basic validation
    if (
      !requiredFields.parmanent_threshold ||
      !requiredFields.temporary_threshold ||
      !requiredFields.temporary_duration
    ) {
      this.showErrorToast("Please fill all required fields");
      return;
    }

    this.isLoading = true;

    this.apiService
      .post<RiskRule>(this.API_URL + "/base/uniqueInsert", {
        data: this.riskRule,
        model: "rule_setting",
      })
      .subscribe({
        next: () => {

          this.showSuccessToast('Risk settings saved successfully');
          this.closeEditModal();
          this.loadRiskSettings();
        },
        error: (err) => {
          console.error("Error saving risk settings:", err);
          this.showErrorToast('Failed to save risk settings');
          this.isLoading = false;
          this.cdr.detectChanges();
        },
      });
  }

  private showSuccessToast(message: string): void {
    this.toastMessage = message;
    this.toastType = "success";
    this.showToast = true;
    this.cdr.detectChanges();
  }
  onToastClosed(): void {
    this.showToast = false;
  }

  private showErrorToast(message: string): void {
    this.toastMessage = message;
    this.toastType = "error";
    this.showToast = true;

    // Force change detection
    this.cdr.detectChanges();
  }
}


