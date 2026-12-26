import { ChangeDetectorRef, Component, inject, OnInit, OnChanges, SimpleChanges, OnDestroy, input, output } from "@angular/core";

import { FormsModule } from "@angular/forms";

import { VmsInputComponent } from "../../../shared/components/forms-components/vms-input/vms-input.component";
import { VmsSelectComponent } from "../../../shared/components/forms-components/vms-select/vms-select.component";
import { VmsButtonComponent } from '../../../shared/components/forms-components/vms-button/vms-button.component';

import { BackendService } from "../../../shared/services/backend.service";
import { Subject, takeUntil } from "rxjs";
import { SimpleAccessService } from "../../../shared/services/simpleaccess.service";
import { VmsSpinnerComponent } from "../../../shared/components/ui-components/vms-spinner/vms-spinner.component";


type ComponentMode = "create" | "view" | "edit";

@Component({
  selector: "app-edit-status-codes",
  imports: [
    FormsModule,
    VmsInputComponent,
    VmsSelectComponent,
    VmsButtonComponent,
    VmsSpinnerComponent
],
  templateUrl: "./edit-status-codes.component.html",
  styleUrl: "./edit-status-codes.component.scss",
})
export class EditStatusCodesComponent implements OnInit, OnChanges, OnDestroy {
  readonly mode = input<ComponentMode>("create");
  readonly statusCodeId = input<string | null>(null);
  readonly saved = output<any>();
  readonly cancelled = output<any>();

  activeTabIndex = 0;

  statusCodes: any;
  isViewMode = false;
  isLoading = false;

  // Form fields
  code = "";
  selectedStatus: any;
  abbreviation = "";
  desc = "";
  message = "";

  statusOptions = [
    { id: "true", itemName: "Active" },
    { id: "false", itemName: "Suspended" }
  ];

  private readonly backendService = inject(BackendService);
  cdr = inject(ChangeDetectorRef);
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;

  ngOnInit(): void {
    this.initializeComponent();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['mode'] || changes['statusCodeId']) {
      this.initializeComponent();
    }
    this.simpleAccessService.getData("Status Codes", "Status Codes List").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
      this.cdr.detectChanges();
    });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
    this.clearForm();
  }

  private initializeComponent(): void {
    this.isLoading = true;
    this.isViewMode = this.mode() === 'view';

    // Always clear form first to ensure clean state
    this.clearForm();

    const mode = this.mode();
    if (this.statusCodeId() && (mode === 'edit' || mode === 'view')) {
      this.loadStatusCode();
    } else {
      // For create mode, form is already cleared
      this.isLoading = false;
    }
  }

  private clearForm(): void {
    this.code = "";
    this.desc = "";
    this.abbreviation = "";
    this.message = "";
    this.selectedStatus = null;
    this.statusCodes = null;

    // Trigger change detection to ensure UI updates
    this.cdr.detectChanges();
  }

  onCancel(): void {
    this.clearForm();
    this.cancelled.emit(undefined);
  }

  onSubmit(): void {
    if (this.isFormValid()) {
      this.isLoading = true;
      const statusCodeData: {
        status: boolean;
        message: string;
        code: string;
        abbreviation: string;
        desc: string;
        _id?: string;
      } = {
        status: this.selectedStatus?.id === "true",
        message: this.message,
        code: this.code,
        abbreviation: this.abbreviation,
        desc: this.desc
      };
      // Only add _id for update
      const statusCodeId = this.statusCodeId();
      if (this.mode() === 'edit' && statusCodeId) {
        statusCodeData._id = statusCodeId;
      }
 
      // Use the same API for both create and update
      this.backendService.create(statusCodeData, 'status_codes')
        .subscribe({
          next: (res: any) => {
            if (res && res.status) {
              this.saved.emit({status: true, data: res});
            } else if(res.status === false && res.message){ 
              this.saved.emit({status: false, message: res.message});
            } else if (res.status === false) {
              this.saved.emit({status: false, message: 'An error occurred'});
            }
          },
          error: (err) => {
            console.error("Error saving status codes:", err);
            // Since the error response body is encrypted and not accessible,
            // show a generic duplicate key message for 500 errors
            let errorMessage = 'An error occurred';
            
            if (err.message && err.message.includes('500') && this.mode() === 'create') {
              // Likely a duplicate key error when creating
              errorMessage = `A status code with code "${this.code}" may already exist. Please use a different code.`;
            } else if (err.message) {
              errorMessage = 'Failed to save status code. Please try again.';
            }
            
            this.saved.emit({status: false, message: errorMessage});
            this.isLoading = false;
          },
          complete: () => {
            this.isLoading = false;
          }
        });
    }
  }

  isFormValid(): boolean {
    return !!(this.selectedStatus && this.code && this.abbreviation && this.desc && this.message);
  }

  getButtonLabel(): string {
    if (this.isLoading) {
      return this.mode() === 'create' ? 'Creating...' : 'Updating...';
    }
    return this.mode() === 'create' ? 'Create Status Code' : 'Update Status Code';
  }

  private loadStatusCode(): void {
    this.isLoading = true;
    const statusCodeId = this.statusCodeId();
    if (!statusCodeId) return;

    this.backendService.loadStatusCodes(statusCodeId)
      .subscribe({
        next: (res: any) => {

          // The findById endpoint returns the data directly, not wrapped in status/data structure
          if (res && res._id) { // NOSONAR
            this.statusCodes = res;

            // ✅ Populate bound variables directly from res (not res.data.items[0])
            this.code = res.code || "";
            this.message = res.message || "";
            this.abbreviation = res.abbreviation || "";
            this.desc = res.desc || "";
            this.selectedStatus = this.statusOptions.find(option =>
              option.id === (res.status ? "true" : "false")
            );



            this.isLoading = false;
            this.cdr.detectChanges(); // Manually trigger change detection
          }
        },
        error: (err) => {
          console.error("Error loading status codes:", err);
          this.isLoading = false;
          this.cdr.detectChanges();
        }
      });
  }

  onStatusChange(event: { id: string; itemName: string }): void {
    this.selectedStatus = event;
  }
}