import { ChangeDetectorRef, Component, computed, inject, Input, OnInit, input ,OnDestroy} from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  PfAlertComponent,
  PfButtonComponent,
  PfConfirmationDialogComponent,
  PfEmptyStateComponent,
  PfInputComponent,
  PfSelectComponent,
  PfSelectOption,
} from '../../../ui';

import { Subject, takeUntil } from 'rxjs';
import { SimpleAccessService } from '../../../shared/services/simpleaccess.service';

interface StatusMapping {
  code: string;
  aqcode: string;
  trncode: string;
  desc: string;
}

interface ValidationError {
  [key: number]: {
    [fieldName: string]: string;
  };
}

@Component({
  selector: 'app-status-coding-mapping',
  imports: [
    FormsModule,
    PfAlertComponent,
    PfButtonComponent,
    PfConfirmationDialogComponent,
    PfEmptyStateComponent,
    PfInputComponent,
    PfSelectComponent,
  ],
  templateUrl: './status-coding-mapping.component.html',
  styleUrl: './status-coding-mapping.component.scss'
})
export class StatusCodingMappingComponent implements OnInit {
  // TODO: Skipped for migration because:
  //  This input is used in a control flow expression (e.g. `@if` or `*ngIf`)
  //  and migrating would break narrowing currently.
  @Input() customer: any;
  readonly statuscodes = input<any[]>([]);

  /** The first entry takes a mapping back. */
  readonly codeOptions = computed<PfSelectOption[]>(() => [
    { id: '', itemName: 'Not mapped' },
    ...this.statuscodes().map(({ code, desc }) => ({ id: code, itemName: desc })),
  ]);

  validationErrors: ValidationError = {};
  showDeleteDialog = false;
  deleteDialogConfig = {
    title: 'Delete status code mapping',
    message: 'Are you sure you want to delete this status code mapping? This action cannot be undone.',
    confirmText: 'Delete',
    cancelText: 'Cancel',
    type: 'warning' as const,
  };
  deleteIndex: number | null = null;

  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  private readonly cdr = inject(ChangeDetectorRef);

  editAccess: boolean = false;

  ngOnInit(): void {
    this.simpleAccessService.getData("Configurations", "Acquirer Configuration")
      .pipe(takeUntil(this.destroy$))
      .subscribe(data => {
        if (data && data.access && data.access.includes("Edit")) { // NOSONAR
          this.editAccess = true;
        }
        this.cdr.detectChanges();
      });

    if (this.customer && !this.customer.status_mapping) {
      this.customer.status_mapping = [];
    }
  }

  /** The mapping stores the bare code, as text. */
  codeOf(option: PfSelectOption | null): string {
    return String(option?.id ?? '');
  }

  /**
   * Add a new empty status mapping entry
   */
  addStatus(): void {
    if (!this.customer.status_mapping) {
      this.customer.status_mapping = [];
    }
    this.customer.status_mapping.push({
      code: "",
      aqcode: "",
      trncode: "",
      desc: ""
    });
    this.cdr.detectChanges();
  }

  /**
   * Validate status code mapping entries
   * Rules:
   * 1. Acquirer Status Code (aqcode) is mandatory
   * 2. No duplicate Acquirer Status Codes allowed
   * @returns boolean - true if all validations pass
   */
  validateStatusMappings(): boolean {
    this.validationErrors = {};
    let isValid = true;

    if (!this.customer?.status_mapping || this.customer.status_mapping.length === 0) {
      return true; // Empty mapping is valid (optional field)
    }

    const mappings: StatusMapping[] = this.customer.status_mapping;

    // Check for mandatory fields and duplicates
    mappings.forEach((mapping, index) => {
      if (!this.validationErrors[index]) {
        this.validationErrors[index] = {};
      }

      // Rule 1: Acquirer Status Code is mandatory
      if (!mapping['aqcode'] || mapping['aqcode'].trim() === '') {
        this.validationErrors[index]['aqcode'] = 'Acquirer status code is mandatory';
        isValid = false;
      }

      // Rule 2: Check for duplicate Acquirer Status Codes
      if (mapping['aqcode'] && mapping['aqcode'].trim() !== '') {
        const duplicateCount = mappings.filter(
          m => m['aqcode'].trim().toLowerCase() === mapping['aqcode'].trim().toLowerCase()
        ).length;

        if (duplicateCount > 1) {
          this.validationErrors[index]['aqcode'] = 'Duplicate acquirer status code. Each code must be unique.';
          isValid = false;
        }
      }
    });

    this.cdr.detectChanges();
    return isValid;
  }

  /**
   * Get error message for a specific field (returns empty string if undefined)
   */
  getFieldError(index: number, fieldName: string): string {
    return this.validationErrors[index]?.[fieldName] || '';
  }

  /**
   * Check if a field has validation error
   */
  hasFieldError(index: number, fieldName: string): boolean {
    return !!this.validationErrors[index]?.[fieldName];
  }

  /**
   * Open delete confirmation dialog
   */
  openDeleteDialog(index: number): void {
    this.deleteIndex = index;
    this.showDeleteDialog = true;
    this.cdr.detectChanges();
  }

  /**
   * Confirm delete and remove the status code mapping
   */
  onDeleteConfirmed(): void {
    if (this.deleteIndex !== null && this.customer?.status_mapping) {
      this.customer.status_mapping.splice(this.deleteIndex, 1);
      this.validationErrors = {}; // Clear validation errors
      this.deleteIndex = null;
      this.showDeleteDialog = false;
      this.cdr.detectChanges();
    }
  }

  /**
   * Cancel delete operation
   */
  onDeleteCancelled(): void {
    this.deleteIndex = null;
    this.showDeleteDialog = false;
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }
}
