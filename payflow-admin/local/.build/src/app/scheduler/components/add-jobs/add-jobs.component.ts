import { Component, Input, Output, EventEmitter, OnInit, OnDestroy, OnChanges, SimpleChanges, inject, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormBuilder, FormGroup, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';

// VMS Components
import { VmsInputComponent } from '../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent } from '../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsButtonComponent } from '../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsTextAreaComponent } from '../../../shared/components/forms-components/vms-text-area/vms-text-area.component';
import { VmsDatePickerComponent } from '../../../shared/components/forms-components/vms-date-picker/vms-date-picker.component';

// Services
import { SchedulerService } from '../../../services/scheduler.service';

@Component({
  selector: 'app-add-jobs',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    VmsInputComponent,
    VmsSelectComponent,
    VmsButtonComponent,
    VmsTextAreaComponent,
    VmsDatePickerComponent,
  ],
  templateUrl: './add-jobs.component.html',
  styleUrl: './add-jobs.component.scss',
})
export class AddJobsComponent implements OnInit, OnDestroy, OnChanges {
  @Input() isOpen: boolean = false;
  @Input() isEditMode: boolean = false;
  @Input() editingJob: any = null;
  @Output() close = new EventEmitter<void>();
  @Output() jobAdded = new EventEmitter<void>();
  @Output() jobError = new EventEmitter<string>();

  private readonly fb = inject(FormBuilder);
  private readonly schedulerService = inject(SchedulerService);
  private readonly destroy$ = new Subject<void>();
  private handlersLoaded$ = new Subject<void>();
  private readonly cdr = inject(ChangeDetectorRef);

  jobForm!: FormGroup;
  isSubmitting: boolean = false;
  isFormSubmitted: boolean = false;
  selectedTriggerType: string = '';
  selectedHandler: string = '';
  selectedTriggerTypeOption: { id: string; itemName: string } | null = null;
  selectedHandlerOption: { id: string; itemName: string } | null = null;
  selectedMerchantOption: { id: string; itemName: string } | null = null;
  modalTitle: string = 'Add New Job';
  submitError: string = '';
  minEndDate: Date | null = null; // Minimum date for end date picker (based on start date)

  triggerTypes = [
    { id: 'cron', itemName: 'Cron' },
    { id: 'interval', itemName: 'Interval' },
    // { id: 'oneTime', itemName: 'One Time' },
  ];

  handlerOptions: { id: string; itemName: string }[] = [];
  merchantOptions: { id: string; itemName: string }[] = [];
  allMerchants: { id: string; itemName: string }[] = []; // Store all merchants
  pgpMerchants: { id: string; itemName: string }[] = []; // Store PGP merchants

  ngOnInit(): void {
    this.initializeForm();
    this.setupTriggerTypeListener();
    this.loadHandlers();
    
    // Load all merchants on init
    this.loadAllMerchants();
  }

  loadAllMerchants(): void {
    
    // Load all active merchants and store them
    this.schedulerService.getMerchantList().subscribe({
      next: (response: any) => {
        
        let merchants = [];
        if (response?.data) {
          merchants = Array.isArray(response.data) ? response.data : [];
        } else if (Array.isArray(response)) {
          merchants = response;
        }
        
        
        if (Array.isArray(merchants) && merchants.length > 0) {
          this.allMerchants = merchants.map((m: any) => ({
            id: m._id || m.id || m.merchantId,
            itemName: `${m.name || 'Unknown'} (${m.mid || m._id || 'No MID'})`
          }));
          
          // Set as default merchant options - use direct assignment
          this.merchantOptions = this.allMerchants.slice();
          this.selectedMerchantOption = this.findOptionById(
            this.merchantOptions,
            this.jobForm?.get('merchantId')?.value,
          );
          
     
          // Force change detection
          this.cdr.detectChanges();
        } else {
          this.allMerchants = [];
          this.merchantOptions = [];
        }
      },
      error: (error: any) => {
        this.allMerchants = [];
        this.merchantOptions = [];
        this.cdr.markForCheck();
      },
    });
    
    // Also load PGP merchants separately
    this.loadPgpMerchantsData();
  }

  loadPgpMerchantsData(): void {
    // Load PGP-specific merchants and store them separately
    this.schedulerService.getPgpMerchantList().subscribe({
      next: (response: any) => {
        
        let merchants = [];
        if (response?.data) {
          merchants = Array.isArray(response.data) ? response.data : [];
        } else if (Array.isArray(response)) {
          merchants = response;
        }
        
        
        if (Array.isArray(merchants) && merchants.length > 0) {
          this.pgpMerchants = merchants.map((m: any) => ({
            id: m._id || m.id || m.merchantId,
            itemName: `${m.name || 'Unknown'} (${m.mid || m._id || 'No MID'})`
          }));
          
        }
        
        this.cdr.markForCheck();
      },
      error: (error: any) => {
        this.pgpMerchants = [];
      },
    });
  }

  loadMerchants(): void {
    // Switch to all merchants
    this.merchantOptions = this.allMerchants.slice();
    this.selectedMerchantOption = this.findOptionById(
      this.merchantOptions,
      this.jobForm?.get('merchantId')?.value,
    );
    this.cdr.detectChanges();
  }

  loadPgpMerchants(): void {
    // Switch to PGP merchants
    this.merchantOptions = this.pgpMerchants.slice();
    this.selectedMerchantOption = this.findOptionById(
      this.merchantOptions,
      this.jobForm?.get('merchantId')?.value,
    );
    this.cdr.detectChanges();
  }

  private processMerchantResponse(response: any): void {
    // This method is no longer used but kept for compatibility
  }

  loadHandlers(): void {
    this.schedulerService.listHandlers().subscribe({
      next: (response: any) => {
        
        // Response structure: { status: true, data: [{ id: 'PGP_DECRYPTION', name: 'PGP Decryption', ... }] }
        const handlers = response.data || response || [];
                
        // Map handlers to VMS select options
        if (Array.isArray(handlers) && handlers.length > 0) {
          this.handlerOptions = handlers.map((h: any) => {
            const mappedOption = {
              id: h.id || h,
              itemName: h.name || h.itemName || h
            };
            return mappedOption;
          });
          this.selectedHandlerOption = this.findOptionById(this.handlerOptions, this.selectedHandler);
          
          
          // Trigger change detection to update the view
          this.cdr.markForCheck();
          this.cdr.detectChanges();
          
          // If we have PGP_DECRYPTION handler, preload PGP merchants
          const hasPgpHandler = this.handlerOptions.some(h => h.id === 'PGP_DECRYPTION');
          if (hasPgpHandler) {
            // Don't set it immediately, just preload the data
            this.loadPgpMerchants();
          }
        } else {
          this.handlerOptions = [];
        }
        
        this.handlersLoaded$.next(); // Signal that handlers are loaded
      },
      error: (error: any) => {
        this.handlerOptions = [];
        this.cdr.markForCheck();
        this.handlersLoaded$.next(); // Signal loaded even on error
      },
    });
  }

  ngOnChanges(changes: SimpleChanges): void {
    // When modal opens
    if (changes['isOpen'] && this.isOpen) {
      // Ensure merchants are loaded
      if (this.allMerchants.length === 0) {
        this.loadAllMerchants();
      }
      
      setTimeout(() => {
        // Check if in edit mode with job data
        if (this.isEditMode && this.editingJob) {
          this.loadEditingJobData();
        } else {
          // Reset to add mode
          this.loadEditingJobData();
        }
      }, 0);
    }
    // When edit mode or job data changes
    else if ((changes['editingJob'] || changes['isEditMode']) && this.isOpen) {
      setTimeout(() => {
        if (this.isEditMode && this.editingJob) {
          this.loadEditingJobData();
        } else {
          this.loadEditingJobData();
        }
      }, 0);
    }
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  private loadEditingJobData(): void {
    // Reset submission flag when modal opens
    this.isFormSubmitted = false;
    this.submitError = '';
    
    if (this.isEditMode && this.editingJob) {
      this.modalTitle = 'Edit Job';
      
      // Disable jobId in edit mode
      const jobIdControl = this.jobForm.get('jobId');
      if (jobIdControl) {
        jobIdControl.disable();
      }
      
      const triggerType = this.editingJob.triggerType;
      this.selectedTriggerType = triggerType; // Set selected trigger type for display
      this.selectedHandler = this.editingJob.handler; // Set selected handler for display
      
      // Convert isEnabled from string to boolean if needed
      let isEnabledValue: boolean = true;
      if (typeof this.editingJob.isEnabled === 'string') {
        isEnabledValue = this.editingJob.isEnabled.toLowerCase() === 'enabled' || this.editingJob.isEnabled === 'true';
      } else if (typeof this.editingJob.isEnabled === 'boolean') {
        isEnabledValue = this.editingJob.isEnabled;
      } else {
        isEnabledValue = Boolean(this.editingJob.isEnabled);
      }
      
      // Reset trigger config first
      this.updateTriggerConfig(triggerType);
      
      // Wait for handlers to be loaded before patching form
      this.handlersLoaded$.pipe(takeUntil(this.destroy$)).subscribe(() => {
        setTimeout(() => {
          this.jobForm.patchValue({
            jobId: this.editingJob.jobId,
            name: this.editingJob.name,
            description: this.editingJob.description || '',
            triggerType: triggerType,
            handler: this.editingJob.handler,
            merchantId: this.editingJob.merchantId || '', // Load merchantId if present
            useCustomDateRange: !!(this.editingJob.customDateRange?.startDate && this.editingJob.customDateRange?.endDate),
            customStartDate: this.editingJob.customDateRange?.startDate || '',
            customEndDate: this.editingJob.customDateRange?.endDate || '',
            isEnabled: isEnabledValue,
            retries: this.editingJob.retries || 0,
            timeoutMs: this.editingJob.timeoutMs || 30000,
          });
          this.selectedTriggerTypeOption = this.findOptionById(this.triggerTypes, triggerType);
          this.selectedHandlerOption = this.findOptionById(this.handlerOptions, this.editingJob.handler);
          this.selectedMerchantOption = this.findOptionById(this.merchantOptions, this.editingJob.merchantId);

          // Populate trigger config values after patching main form
          if (this.editingJob.triggerConfig) {
            this.populateTriggerConfigValues(triggerType, this.editingJob.triggerConfig);
          }

          // Mark pristine to avoid dirty state
          this.jobForm.markAsPristine();
        }, 10);
      });
    } else {
      this.modalTitle = 'Add New Job';
      
      // Enable jobId in add mode
      const jobIdControl = this.jobForm.get('jobId');
      if (jobIdControl) {
        jobIdControl.enable();
      }
      
      // Reset form for add mode
      this.jobForm.reset({ isEnabled: true });
      this.selectedTriggerType = '';
      this.selectedHandler = ''; // Reset selected handler
      this.selectedTriggerTypeOption = null;
      this.selectedHandlerOption = null;
      this.selectedMerchantOption = null;
    }
  }

  private populateTriggerConfigValues(triggerType: string, config: any): void {
    const triggerConfigGroup = this.jobForm.get('triggerConfig') as FormGroup;
    
    switch (triggerType) {
      case 'cron':
        if (config.cron) {
          triggerConfigGroup.patchValue({
            cronExpression: config.cron.cronExpression,
            timezone: config.cron.timezone,
          });
        }
        break;
      case 'interval':
        if (config.interval) {
          triggerConfigGroup.patchValue({
            intervalMs: config.interval.intervalMs,
          });
        }
        break;
      case 'oneTime':
        if (config.oneTime) {
          triggerConfigGroup.patchValue({
            executeAt: config.oneTime.executeAt,
          });
        }
        break;
    }
  }

  get triggerConfigGroup(): FormGroup {
    return this.jobForm.get('triggerConfig') as FormGroup;
  }

  private initializeForm(): void {
    this.jobForm = this.fb.group({
      jobId: ['', [Validators.required, Validators.minLength(3)]],
      name: ['', [Validators.required]],
      description: [''],
      triggerType: ['', [Validators.required]],
      triggerConfig: this.fb.group({}),
      handler: ['', [Validators.required]],
      merchantId: [''], // Optional - required only for PGP_DECRYPTION handler
      useCustomDateRange: [false], // Toggle for ENBD_REPORT custom date range
      customStartDate: [''], // Start date for custom range
      customEndDate: [''], // End date for custom range
      isEnabled: [true],
      retries: [0, [Validators.required, Validators.min(0)]],
      timeoutMs: [30000, [Validators.required, Validators.min(1000)]],
    });

    // Listen to handler changes to conditionally require merchantId for PGP_DECRYPTION
    this.jobForm.get('handler')?.valueChanges.pipe(takeUntil(this.destroy$)).subscribe((handler) => {
      const handlerId = typeof handler === 'object' ? handler?.id : handler;
   
      this.selectedHandler = handlerId; // Track the selected handler for conditional display
      
      const merchantControl = this.jobForm.get('merchantId');
      
      if (handlerId === 'PGP_DECRYPTION') {
        merchantControl?.setValidators([Validators.required]);
        // Switch to PGP merchants
        this.loadPgpMerchants();
      } else if (handlerId) {
        merchantControl?.clearValidators();
        // Switch to all merchants
        this.loadMerchants();
      }
      merchantControl?.updateValueAndValidity();

      // Reset custom date range when handler changes away from ENBD_REPORT
      if (handlerId !== 'ENBD_REPORT') {
        this.jobForm.get('useCustomDateRange')?.setValue(false);
        this.jobForm.get('customStartDate')?.clearValidators();
        this.jobForm.get('customEndDate')?.clearValidators();
        this.jobForm.get('customStartDate')?.updateValueAndValidity();
        this.jobForm.get('customEndDate')?.updateValueAndValidity();
      }
    });

    // Listen to useCustomDateRange toggle to conditionally require date fields
    this.jobForm.get('useCustomDateRange')?.valueChanges.pipe(takeUntil(this.destroy$)).subscribe((useCustomDate) => {
      const startDateControl = this.jobForm.get('customStartDate');
      const endDateControl = this.jobForm.get('customEndDate');

      if (useCustomDate && this.selectedHandler === 'ENBD_REPORT') {
        startDateControl?.setValidators([Validators.required]);
        endDateControl?.setValidators([Validators.required]);
      } else {
        startDateControl?.clearValidators();
        endDateControl?.clearValidators();
        startDateControl?.setValue('');
        endDateControl?.setValue('');
        this.minEndDate = null;
      }
      startDateControl?.updateValueAndValidity();
      endDateControl?.updateValueAndValidity();
    });

    // Listen to customStartDate changes to set minDate on end date picker
    this.jobForm.get('customStartDate')?.valueChanges.pipe(takeUntil(this.destroy$)).subscribe((startDate) => {
      if (startDate) {
        const date = startDate instanceof Date ? startDate : new Date(startDate);
        this.minEndDate = date;

        // If end date is before start date, clear it
        const endDate = this.jobForm.get('customEndDate')?.value;
        if (endDate) {
          const endDateObj = endDate instanceof Date ? endDate : new Date(endDate);
          if (endDateObj < date) {
            this.jobForm.get('customEndDate')?.setValue('');
          }
        }
      } else {
        this.minEndDate = null;
      }
    });
  }

  private setupTriggerTypeListener(): void {
    this.jobForm
      .get('triggerType')
      ?.valueChanges.pipe(takeUntil(this.destroy$))
      .subscribe((triggerType) => {
        // Extract ID if it's an object (from VMS select)
        const triggerTypeId = typeof triggerType === 'object' ? triggerType?.id : triggerType;
        this.selectedTriggerType = triggerTypeId;
        this.updateTriggerConfig(triggerTypeId);
      });
  }

  onTriggerTypeSelected(option: { id: string; itemName: string } | null): void {
    this.selectedTriggerTypeOption = option;
    this.jobForm.get('triggerType')?.setValue(option?.id || '');
    this.jobForm.get('triggerType')?.markAsTouched();
  }

  onHandlerSelected(option: { id: string; itemName: string } | null): void {
    this.selectedHandlerOption = option;
    this.jobForm.get('handler')?.setValue(option?.id || '');
    this.jobForm.get('handler')?.markAsTouched();
  }

  onMerchantSelected(option: { id: string; itemName: string } | null): void {
    this.selectedMerchantOption = option;
    this.jobForm.get('merchantId')?.setValue(option?.id || '');
    this.jobForm.get('merchantId')?.markAsTouched();
  }

  private findOptionById(
    options: { id: string; itemName: string }[],
    id: string | null | undefined,
  ): { id: string; itemName: string } | null {
    if (!id) return null;
    return options.find(option => String(option.id) === String(id)) || null;
  }

  private updateTriggerConfig(triggerType: string): void {
    const triggerConfigGroup = this.jobForm.get('triggerConfig') as FormGroup;

    // Clear existing controls
    Object.keys(triggerConfigGroup.controls).forEach((key) => {
      triggerConfigGroup.removeControl(key);
    });

    // Add controls based on trigger type
    switch (triggerType) {
      case 'cron':
        triggerConfigGroup.addControl(
          'cronExpression',
          this.fb.control('*/5 * * * *', Validators.required),
        );
        triggerConfigGroup.addControl('timezone', this.fb.control('UTC', Validators.required));
        break;
      case 'interval':
        triggerConfigGroup.addControl(
          'intervalMs',
          this.fb.control(1800000, [Validators.required, Validators.min(1000)]),
        );
        break;
      case 'oneTime':
        triggerConfigGroup.addControl('executeAt', this.fb.control('', Validators.required));
        break;
      default:
        break;
    }
  }

  onSubmit(): void {
    // Mark form as submitted
    this.isFormSubmitted = true;
    this.submitError = '';

    if (this.jobForm.invalid) {
      console.warn('Form is invalid');
      return;
    }

    this.isSubmitting = true;
    
    // Get all form values including disabled fields
    const formValue = this.jobForm.value;
    const jobIdValue = this.isEditMode ? this.editingJob.jobId : formValue.jobId;
    
    const formData = {
      ...formValue,
      jobId: jobIdValue,
    };

    // Extract trigger type ID if it's an object
    const triggerType =
      typeof formData.triggerType === 'object' ? formData.triggerType?.id : formData.triggerType;

    // Extract handler ID if it's an object (from VMS select)
    const handler =
      typeof formData.handler === 'object' ? formData.handler?.id : formData.handler;

    // Extract merchant ID if it's an object (from VMS select)
    let merchantId = formData.merchantId;
    if (merchantId && typeof merchantId === 'object') {
      merchantId = merchantId?.id || merchantId?.merchantId;
    }

    const triggerConfigData = formData.triggerConfig;

    const payload = {
      ...formData,
      triggerType,
      handler,
      merchantId: merchantId || undefined, // Remove if empty
      triggerConfig: this.formatTriggerConfig(triggerType, triggerConfigData),
      customDateRange: formData.useCustomDateRange && handler === 'ENBD_REPORT' ? {
        startDate: formData.customStartDate instanceof Date ? this.formatDateToLocal(formData.customStartDate) : formData.customStartDate,
        endDate: formData.customEndDate instanceof Date ? this.formatDateToLocal(formData.customEndDate) : formData.customEndDate,
      } : null,
    };

    // Remove form-only fields from payload
    delete (payload as any).useCustomDateRange;
    delete (payload as any).customStartDate;
    delete (payload as any).customEndDate;


    if (this.isEditMode && this.editingJob) {
      // Call update API for edit mode
      this.schedulerService.updateJob(this.editingJob.jobId, payload).subscribe({
        next: (response: any) => {
          this.isSubmitting = false;
          this.jobForm.reset({ isEnabled: true });
          this.jobAdded.emit();
        },
        error: (error: any) => {
          console.error('Error updating job:', error);
          this.isSubmitting = false;
          this.submitError = this.extractErrorMessage(error, 'Failed to update job. Please try again.');
          this.jobError.emit(this.submitError);
        },
      });
    } else {
      // Call create API for add mode
      this.schedulerService.createJob(payload).subscribe({
        next: (response: any) => {
          this.isSubmitting = false;
          this.jobForm.reset({ isEnabled: true });
          this.jobAdded.emit();
        },
        error: (error: any) => {
          console.error('Error creating job:', error);
          this.isSubmitting = false;
          this.submitError = this.extractErrorMessage(error, 'Failed to create job. Please try again.');
          this.jobError.emit(this.submitError);
        },
      });
    }
  }

  /**
   * Extract a user-friendly error message from an HttpErrorResponse.
   * Surfaces duplicate-job (409) and validation errors returned by the API.
   */
  private extractErrorMessage(error: any, fallback: string): string {
    if (error?.status === 409) {
      return error?.error?.message || 'A job with this Job ID already exists.';
    }
    return error?.error?.message || error?.message || fallback;
  }

  /**
   * Format a Date object to YYYY-MM-DD using local date components (avoids UTC timezone shift).
   */
  private formatDateToLocal(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  private formatTriggerConfig(triggerType: string, configData: any): any {
    switch (triggerType) {
      case 'cron':
        return {
          cron: {
            cronExpression: configData.cronExpression,
            timezone: configData.timezone,
          },
        };
      case 'interval':
        return {
          interval: {
            intervalMs: configData.intervalMs,
          },
        };
      case 'oneTime':
        return {
          oneTime: {
            executeAt: configData.executeAt,
          },
        };
      default:
        return {};
    }
  }

  onCancel(): void {
    this.jobForm.reset({ isEnabled: true });
    this.close.emit();
  }
}
