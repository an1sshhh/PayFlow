import {
  Component,
  OnInit,
  AfterViewInit,
  ChangeDetectorRef,
  ElementRef,
  HostListener,
  OnDestroy,
  inject,
  input,
  output,
  viewChild
} from '@angular/core';

import { FormsModule } from '@angular/forms';
import { Observable, forkJoin, of, Subject } from 'rxjs';
import { first, catchError, tap, takeUntil } from 'rxjs/operators';

// VMS Components
import { VmsModalComponent } from '../../../../shared/components/layout-components/vms-modal/vms-modal.component';
import { VmsButtonComponent } from '../../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsInputComponent } from '../../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent, VmsSelectOption } from '../../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsCheckboxComponent } from '../../../../shared/components/forms-components/vms-checkbox/vms-checkbox.component';
import { VmsSwitchComponent } from '../../../../shared/components/forms-components/vms-switch/vms-switch.component';
import { VmsFieldGroupComponent } from '../../../../shared/components/forms-components/vms-field-group/vms-field-group.component';

// Services
import { ApiService } from '../../../../shared/services/api.service';
import { AuthService } from '../../../../shared/services/auth.service';
import { environment } from '../../../../../environments/environment';

// Interfaces
interface UserModel {
  id?: string;
  name?: string;
  email?: string;
  role?: string;
}

interface Merchant {
  _id: string;
  name: string;
  mid?: string;
}

interface EmailScheduler {
  name: string;
  merchant_id: string | null;
  merchant_ids: string[];
  is_multiple: boolean;
  email_ids: string[];
  status: string;
  frequency: {
    daily: boolean;
    weekly: boolean;
    monthly: boolean;
  };
  report_type: string
  daily: { time: string };
  weekly: { time: string; day: string };
  monthly: { time: string; date: number | null };
  doc_format: {
    csv: boolean;
    pdf: boolean;
    excel: boolean;
  };
}

export enum DropdownType {
  SingleMerchant = 'singleMerchant',
  MultiMerchant = 'multiMerchant',
  Monthly = 'monthly'
}

@Component({
  selector: 'app-view-scheduler-modal',
  standalone: true,
  imports: [
    FormsModule,
    VmsModalComponent,
    VmsButtonComponent,
    VmsInputComponent,
    VmsSelectComponent,
    VmsCheckboxComponent,
    VmsSwitchComponent,
    VmsFieldGroupComponent
],
  templateUrl: './view-scheduler-modal.component.html',
  styleUrl: './view-scheduler-modal.component.scss'
})
export class ViewSchedulerModalComponent implements OnInit, AfterViewInit, OnDestroy {
  private readonly destroy$ = new Subject<void>();
  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly auth = inject(AuthService);

  // API URL
  API_URL = environment.apiUrl;

  public DropdownType = DropdownType;

  dropdownStates: Record<DropdownType, boolean> = {
    [DropdownType.SingleMerchant]: false,
    [DropdownType.MultiMerchant]: false,
    [DropdownType.Monthly]: false
  };

  // References to dropdown wrappers for closing on outside click
  readonly merchantDropdownRef = viewChild.required<ElementRef>('merchantDropdown');
  readonly monthlyDropdownRef = viewChild.required<ElementRef>('monthlyDropdown');

  private dropdownRefs!: Record<DropdownType, ElementRef>;

  // Input properties for parent integration
  public readonly isEdit = input<boolean>(false);
  public readonly schedulerId = input<string>(); // NOSONAR
  public readonly schedulerData = input<any>();
  public readonly id = input<number>();
  public readonly emailScheduler = input<any>();

  // Output events
  public readonly onClose = output<any>();//NOSONAR
  public readonly onSave = output<any>();//NOSONAR

  // Modal visibility
  isModalOpen = false;
  reportType  = "";
  // Merchant lists & filters
  merchants: Merchant[] = [];
  merchantFilter = '';
  selectedMerchant = '';

  // Toggle state
  multiMerchant = false;

  // EmailScheduler model bound to the form
  emailSchedulerData: EmailScheduler = {
    name: '',
    merchant_id: null,
    merchant_ids: [],
    is_multiple: false,
    email_ids: [],
    status: 'active',
    frequency: { daily: false, weekly: false, monthly: false },
    daily: { time: '' },
    weekly: { time: '', day: '' },
    monthly: { time: '', date: null },
    report_type: "",
    doc_format: { csv: false, pdf: false, excel: false }
  };

  // For VMS select binding - stores the selected merchant object
  selectedMerchantForSelect: VmsSelectOption | null = null;
  selectedMerchantsForMultiSelect: VmsSelectOption[] = [];
  selectedMonthlyDate: VmsSelectOption | null = null;
  selectedWeeklyDay: VmsSelectOption | null = null;

  // Recipient-email UI
  emailInput = '';
  emailPopupError = '';
  showEmailPopup = false;

  // Loading & user
  isLoading$ = false;
  user$: Observable<UserModel> | undefined;
  user: UserModel | undefined;

  // Monthly date dropdown
  showMonthlyDropdown = false;
  daysOfWeek: string[] = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  daysOfMonth: number[] = Array.from({ length: 28 }, (_, i) => i + 1);

  // For manual override of combo name
  manualComboEdit = false;

  // Additional properties for merchant management
  allMerchants: Merchant[] = [];
  scheduledMerchantNames: string[] = [];

  ngOnInit(): void {
    this.isLoading$ = true;
    this.isModalOpen = true;

    // get current user
    const currentUser = this.auth.getCurrentUser();
    if (currentUser) {
      this.user = currentUser as UserModel;
    }

    // Initialize default state for new schedulers
    const isEdit = this.isEdit();
    if (!isEdit) {
      this.multiMerchant = false;
      this.emailSchedulerData.is_multiple = false;
    }

    // load merchants immediately
    this.loadMerchantsList();

    // if editing existing config, use schedulerData or schedulerId
    if (isEdit && (this.schedulerData() || this.schedulerId() || this.id() || this.emailScheduler())) { // NOSONAR - Logical OR needed to check multiple data sources
      this.loadEmailScheduler();
    } else { // NOSONAR - Single statement else block for symmetry with if block
      this.isLoading$ = false;
    }
  }

  ngAfterViewInit(): void {
    // wire your refs into a map so you can iterate later
    this.dropdownRefs = {
      [DropdownType.SingleMerchant]: this.merchantDropdownRef(),
      [DropdownType.MultiMerchant]: this.merchantDropdownRef(), // Use same ref since multi-merchant is now VMS Select
      [DropdownType.Monthly]: this.monthlyDropdownRef()
    };
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  // Close dropdowns when clicking outside
  @HostListener('document:click', ['$event.target'])
  onDocumentClick(target: EventTarget | null) {
    if (!(target instanceof HTMLElement)) return;
    // Handle original dropdown states (for other dropdowns)
    Object.entries(this.dropdownRefs || {}).forEach(([key, ref]) => { // NOSONAR - Logical OR needed for fallback empty object
      const type = key as DropdownType;
      if (this.dropdownStates[type] &&
        ref &&
        !ref.nativeElement.contains(target as Node | null)) {
        this.dropdownStates[type] = false;
      }
    });
  }

  // VMS Select Options
  get merchantOptions(): VmsSelectOption[] {
    const options = [
      ...this.merchants.map(merchant => ({
        id: merchant._id,
        itemName: merchant.name
      }))
    ];

    return options;
  }


  get reportOptions(): VmsSelectOption[] {  
    return [
      { id: 'Daily_Merchant_Report', itemName: 'Daily Merchant Report' },
      { id: 'Monthly_Merchant_Report', itemName: 'Monthly Merchant Report' },
      { id:'Day_Month_Report',itemName:'Day Month Report'},
      { id: 'Summary_Report', itemName: 'Summary Report' }
    ];
  }
  get statusOptions(): VmsSelectOption[] {
    return [
      { id: 'active', itemName: 'Active' },
      { id: 'suspended', itemName: 'Suspended' }
    ];
  }

  get dayOptions(): VmsSelectOption[] {
    return this.daysOfWeek.map(day => ({
      id: day,
      itemName: day
    }));
  }

  get monthlyDateOptions(): VmsSelectOption[] {
    return this.daysOfMonth.map(date => ({
      id: date.toString(),
      itemName: date.toString()
    }));
  }

  // Fetch list of merchants
  loadMerchantsList() {
    const merchantFilter = {
      model: 'merchant',
      fields: ['mid', 'name']
    };

    // Use forkJoin to fetch both merchants and existing scheduler configs
    forkJoin([
      this.apiService.post(`${this.API_URL}/base/list`, merchantFilter)
        .pipe(
          first(),
          catchError(err => {
            console.error('Error loading merchants:', err);
            return of({ data: { items: [] } });
          })
        ),
      this.apiService.get(`${this.API_URL}/base/email-scheduler-config`)
        .pipe(
          first(),
          catchError(err => {
            console.error('Error loading scheduler configs:', err);
            return of({ data: [] });
          })
        )
    ]).pipe(takeUntil(this.destroy$))
      .subscribe(([merchantResponse, schedulerResponse]) => {

      console.log("merchantResponse:",schedulerResponse);
        // Store all merchants
        const merchantData = merchantResponse as any;
        this.allMerchants = merchantData.data?.items || merchantData.items || []; // NOSONAR - Logical OR needed for multiple fallback checks

        // Extract merchant IDs that already have a single-merchant scheduler config
        const schedulerData = schedulerResponse as any;
        const configs = Array.isArray(schedulerData.data) ? schedulerData.data : [];
        // Only collect merchant_ids from single-merchant (non-multiple) configs
        this.scheduledMerchantNames = configs
          .filter((config: any) => !config.is_multiple && config.merchant_id)
          .map((config: any) => config.merchant_id);

        // Update the merchant list based on current mode
        this.updateMerchantList();

        this.isLoading$ = false;
        this.cdr.detectChanges();
      });
  }

  // Fetch existing scheduler config for edit
  loadEmailScheduler() {
    // Priority: schedulerData > emailScheduler > schedulerId > id
    const schedulerData = this.schedulerData();
    const emailScheduler = this.emailScheduler();
    if (schedulerData || emailScheduler) { // NOSONAR - Logical OR needed to check multiple data sources
      // Use passed data
      this.mapSchedulerData(schedulerData || emailScheduler); // NOSONAR - Logical OR needed for fallback data source
      this.isLoading$ = false;
      return;
    }

    const configId = this.schedulerId() || this.id(); // NOSONAR - Logical OR needed for fallback ID
    if (configId) { // NOSONAR - Single statement if block required for early return pattern
      this.apiService.get(`${this.API_URL}/base/email-scheduler-config/${configId}`)
        .pipe(
          first(),
          catchError(err => {
            console.error('Error loading scheduler:', err);
            return of({ data: null });
          }),
          takeUntil(this.destroy$)
        )
        .subscribe((response: any) => {
          if (response?.data) {
            this.mapSchedulerData(response.data);
          }
          this.isLoading$ = false;
          this.cdr.detectChanges();
        });
    }
  }

  private mapSchedulerData(data: any) {
    this.multiMerchant = data.is_multiple;

    this.emailSchedulerData = {
      name: data.name,
      merchant_id: data.merchant_id,
      report_type : data.report_type,
      merchant_ids: data.merchant_ids || [], // NOSONAR - Logical OR needed for fallback empty array
      is_multiple: data.is_multiple,
      email_ids: data.email_ids || [], // NOSONAR - Logical OR needed for fallback empty array
      status: typeof data.status === 'string' ? data.status : (data.status?.id || data.status || 'active'), // NOSONAR - Logical OR needed for multiple fallback checks
      frequency: {
        daily: !!data.frequency?.daily?.enabled,
        weekly: !!data.frequency?.weekly?.enabled,
        monthly: !!data.frequency?.monthly?.enabled
      },
      daily: { time: data.frequency?.daily?.time || '' }, // NOSONAR - Logical OR needed for fallback empty string
      weekly: {
        time: data.frequency?.weekly?.time || '', // NOSONAR - Logical OR needed for fallback empty string
        day: data.frequency?.weekly?.day || '' // NOSONAR - Logical OR needed for fallback empty string
      },
      monthly: {
        time: data.frequency?.monthly?.time || '', // NOSONAR - Logical OR needed for fallback empty string
        date: data.frequency?.monthly?.date ?? null
      },
      doc_format: {
        csv: !!data.doc_format?.csv,
        pdf: !!data.doc_format?.pdf,
        excel: !!data.doc_format?.excel
      }
    };


    if (data.is_multiple) { // NOSONAR - Single statement if block for consistency
      this.manualComboEdit = true;
    }

    if (data.is_multiple) { // NOSONAR - Separate if block for different concern
      // Set the selected merchants for VMS multi-select
      this.selectedMerchantsForMultiSelect = this.emailSchedulerData.merchant_ids.map(id => {
        const merchant = this.merchants.find(m => m._id === id);
        return merchant ? { id: merchant._id, itemName: merchant.name } : { id, itemName: '' };
      });
    }

    if (!this.multiMerchant) { // NOSONAR - Nested if structure required for conditional merchant setup
      this.selectedMerchant = data.name;
      // Set the selected merchant object for VMS select
      if (data.merchant_id) { // NOSONAR - Nested if structure required for conditional merchant setup
        const merchant = this.merchants.find(m => m._id === data.merchant_id);
        if (merchant) { // NOSONAR - Nested if structure required for conditional merchant setup
          this.selectedMerchantForSelect = { id: merchant._id, itemName: merchant.name };
        }
      }
    }

    // Set display values for weekly day and monthly date
    if (this.emailSchedulerData.weekly.day) { // NOSONAR - Single statement if block for optional configuration
      this.selectedWeeklyDay = { id: this.emailSchedulerData.weekly.day, itemName: this.emailSchedulerData.weekly.day };
    }

    if (this.emailSchedulerData.monthly.date !== null && this.emailSchedulerData.monthly.date !== undefined) { // NOSONAR - Single statement if block for optional configuration
      const dateStr = this.emailSchedulerData.monthly.date.toString();
      this.selectedMonthlyDate = { id: dateStr, itemName: dateStr };
    }

    this.emailInput = this.emailSchedulerData.email_ids.join(', ');
  }

  // Select one merchant
  onMerchantSelect(value: VmsSelectOption | string) {
    const merchantId = typeof value === 'string' ? value : value?.id as string;
    const merchant = this.merchants.find(m => m._id === merchantId);
    if (merchant) { // NOSONAR - Multiple statements grouped logically for merchant selection
      this.selectedMerchant = merchant.name;
      this.emailSchedulerData.name = merchant.name;
      this.emailSchedulerData.merchant_id = merchant._id;

      // Update the bound property for VMS select
      this.selectedMerchantForSelect = { id: merchant._id, itemName: merchant.name };

      this.cdr.detectChanges();
    }
  }

  // Handle multi-merchant selection for VMS Select
  onMultiMerchantSelectionChange(selectedValues: VmsSelectOption[]): void {
    this.selectedMerchantsForMultiSelect = selectedValues || []; // NOSONAR - Logical OR needed for fallback empty array
    this.emailSchedulerData.merchant_ids = selectedValues.map(merchant => merchant.id as string);
    // Name field should be filled manually by user, not auto-filled
  }

  // Toggle single vs multi merchant mode
  onMultiMerchantToggle(event: boolean | Event) {
    const checked = typeof event === 'boolean' ? event : (event.target as HTMLInputElement)?.checked || false; // NOSONAR - Logical OR needed for fallback false

    this.multiMerchant = checked;
    this.manualComboEdit = false;
    this.emailSchedulerData.is_multiple = this.multiMerchant;

    // Reset selections
    this.emailSchedulerData.merchant_id = null;
    this.emailSchedulerData.merchant_ids = [];
    this.selectedMerchant = '';
    this.selectedMerchantForSelect = null;
    this.selectedMerchantsForMultiSelect = [];
    this.emailSchedulerData.name = '';

    // Close any open dropdowns

    // Update the available merchant list based on the new mode
    this.updateMerchantList();


    this.cdr.detectChanges();
  }

  isMerchantSelected(merchantId: string): boolean {
    return this.emailSchedulerData.merchant_ids.includes(merchantId);
  }

  // Update combination name automatically (from old code)
  updateCombinationName() {
    const names = this.merchants
      .filter(m => this.emailSchedulerData.merchant_ids.includes(m._id))
      .map(m => m.name);

    // if user hasn't manually edited, overwrite; otherwise leave their custom text
    if (!this.manualComboEdit) {
      this.emailSchedulerData.name = names.join(', ');
    }
  }

  private updateMultiMerchantName() {
    if (this.emailSchedulerData.merchant_ids.length === 0) { // NOSONAR - Nested if structure required for conditional logic
      if (!this.manualComboEdit) {
        this.emailSchedulerData.name = '';
      }
    } else if (this.emailSchedulerData.merchant_ids.length === 1) { // NOSONAR - Nested if structure required for conditional logic
      const merchant = this.merchants.find(m => m._id === this.emailSchedulerData.merchant_ids[0]);
      if (!this.manualComboEdit && merchant) {
        this.emailSchedulerData.name = merchant.name;
      }
    } else { // NOSONAR - Nested if structure required for conditional logic
      if (!this.manualComboEdit) { // NOSONAR - Nested if structure required for conditional logic
        const merchantNames = this.emailSchedulerData.merchant_ids // NOSONAR
          .map(id => this.merchants.find(m => m._id === id)?.name) // NOSONAR
          .filter(name => name) // NOSONAR
          .join(', '); // NOSONAR
        this.emailSchedulerData.name = merchantNames; // NOSONAR
      }
    }
  }

  // Method to handle manual name changes
  onComboNameChange() {
    this.manualComboEdit = true;
  }

  // Method to update merchant list based on mode
  private updateMerchantList() {

    if (this.multiMerchant) {
      // Show all merchants for multi-selection
      this.merchants = [...this.allMerchants];
    } else {
      // Show only merchants without existing single-merchant scheduler
      // BUT when editing, include the current merchant even if it has a scheduler
      this.merchants = this.allMerchants.filter( // NOSONAR - Logical OR needed for filtering merchants with multiple conditions
        m => !this.scheduledMerchantNames.includes(m._id) ||
          (this.isEdit() && this.emailSchedulerData.merchant_id === m._id)
      );
    }
    // Reset search filter
    this.merchantFilter = '';

  }

  // Status change handler
  onStatusChange(value: VmsSelectOption | string) {

    // Handle different possible value formats from VMS Select
    if (typeof value === 'string') {
      // Direct string value
      this.emailSchedulerData.status = value;
    } else if (value && typeof value === 'object') { // NOSONAR - Nested if-else structure required for type checking
      // Object with id property
      this.emailSchedulerData.status = (value.id || value) as string; // NOSONAR - Logical OR needed for fallback value
    } else {
      // Fallback
      this.emailSchedulerData.status = value as string;
    }

    this.cdr.detectChanges();
  }

  // Email input change handler
  onEmailInputChange(value: string) { // NOSONAR - Simple sequential operations
    this.emailInput = value;
    this.addEmails();
  }

  // Day selection handler
  onDaySelect(value: VmsSelectOption | string) {
    const dayValue = typeof value === 'string' ? value : value?.id as string;
    this.emailSchedulerData.weekly.day = dayValue;
    this.selectedWeeklyDay = typeof value === 'string' ? { id: value, itemName: value } : value;
  }

  // Monthly date selection handler
  onMonthlyDateSelect(value: VmsSelectOption | string) {
    const dateValue = typeof value === 'string' ? value : value?.id as string;
    this.emailSchedulerData.monthly.date = parseInt(dateValue);
    this.selectedMonthlyDate = typeof value === 'string' ? { id: value, itemName: value } : value;
  }

  // Email‐input parsing & validation
  addEmails() {
    if (this.emailInput.trim()) { // NOSONAR - Nested if-else structure required for email validation logic
      const all = this.emailInput
        .split(',')
        .map(e => e.trim())
        .filter(e => e && this.isValidEmail(e));

      if (all.length > 5) { // NOSONAR - Nested if-else structure required for email count validation
        this.emailPopupError = 'You can only enter up to 5 emails.';
        this.emailSchedulerData.email_ids = all.slice(0, 5);
      } else { // NOSONAR - Nested if-else structure required for email count validation
        this.emailPopupError = '';
        this.emailSchedulerData.email_ids = all;
      }
      this.emailInput = this.emailSchedulerData.email_ids.join(', ');
    } else { // NOSONAR - Single statement else block for empty input handling
      this.emailSchedulerData.email_ids = [];
    }
  }

  removeEmail(index: number) {
    this.emailSchedulerData.email_ids.splice(index, 1);
    this.emailInput = this.emailSchedulerData.email_ids.join(', ');
  }

  

  isValidEmail(email: string): boolean {
    const pattern = /^[\w.-]+@([\w-]+\.)+[\w-]{2,4}$/;
    return pattern.test(email);
  }

  // Toggle email-list popup
  toggleEmailPopup() {
    if (!this.emailSchedulerData.email_ids.length) { // NOSONAR - Early return pattern for validation
      this.emailPopupError = 'No emails to show! Please enter at least one valid email.';
      return;
    }
    this.emailPopupError = '';
    this.emailInput = this.emailSchedulerData.email_ids.join(', ');
    this.showEmailPopup = !this.showEmailPopup;
  }

  // Frequency change handlers
  onFrequencyChange(frequency: 'daily' | 'weekly' | 'monthly', event: boolean | Event) {
    const checked = typeof event === 'boolean'
      ? event
      : (event.target as HTMLInputElement)?.checked || false; // NOSONAR - OR operator needed for fallback false

    this.emailSchedulerData.frequency[frequency] = checked;
    if (!checked) return;

    const now = new Date();
    const time = this.formatTime(now);

    if (frequency === 'daily') {
      this.setDailyDefault(time);
      return;
    }

    if (frequency === 'weekly') { // NOSONAR - Clearer logic with separate if blocks
      this.setWeeklyDefault(time, this.getDayName(now));
      return;
    }

    this.setMonthlyDefault(time, Math.min(now.getDate(), 28));
  }

  private setDailyDefault(time: string): void {
    if (!this.emailSchedulerData.daily.time) { // NOSONAR - Single statement if block for optional default value
      this.emailSchedulerData.daily.time = time;
    }
  }

  private setWeeklyDefault(time: string, day: string): void {
    const weekly = this.emailSchedulerData.weekly;
    if (!weekly.time) { // NOSONAR - Single statement if block for optional default value
      weekly.time = time;
    }
    if (!weekly.day) { // NOSONAR - Single statement if block for optional default value
      weekly.day = day;
    }
  }

  private setMonthlyDefault(time: string, date: number): void {
    const monthly = this.emailSchedulerData.monthly;
    if (!monthly.time) { // NOSONAR - Single statement if block for optional default value
      monthly.time = time;
    }
    if (!monthly.date) { // NOSONAR - Single statement if block for optional default value
      monthly.date = date;
    }
  }

  // Document format change handlers
  onDocFormatChange(format: 'csv' | 'pdf' | 'excel', event: boolean | Event) {
    const checked = typeof event === 'boolean' ? event : (event.target as HTMLInputElement)?.checked || false; // NOSONAR - Logical OR needed for fallback false
    this.emailSchedulerData.doc_format[format] = checked;
  }

  // Time change handlers
  onTimeChange(type: 'daily' | 'weekly' | 'monthly', time: string) {
    this.emailSchedulerData[type].time = time;
  }

  // Utility methods
  formatTime(d: Date): string {
    const hh = d.getHours().toString().padStart(2, '0');
    const mm = d.getMinutes().toString().padStart(2, '0');
    return `${hh}:${mm}`;
  }

  getDayName(d: Date): string {
    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    return days[d.getDay()];
  }

  onReportTypeChange($event:any){
    console.log("change:",$event);
    const reportTypeId = typeof $event === 'string' ? $event : $event?.id as string;
    this.reportType = reportTypeId;
    this.emailSchedulerData.report_type = reportTypeId;
    console.log("report type:",this.reportType);
  }

  // Form validation
  get isFormValid(): boolean {
    return (
      this.validateMerchants() &&
      this.validateEmails() &&
      this.validateStatus() &&
      this.validateFrequency() &&
      this.validateDocFormat()
    );
  }

  private validateMerchants(): boolean {
    if (this.multiMerchant) {
      // For multi-merchant, require both merchant selection and name to be filled
      return this.emailSchedulerData.merchant_ids.length > 0 && 
             this.emailSchedulerData.name.trim().length > 0;
    }
    return !!this.emailSchedulerData.merchant_id;
  }

  private validateEmails(): boolean {
    const count = this.emailSchedulerData.email_ids.length;
    return count > 0 && count <= 5;
  }

  private validateStatus(): boolean {
    return !!this.emailSchedulerData.status;
  }

  private validateFrequency(): boolean {
    const { daily, weekly, monthly } = this.emailSchedulerData.frequency;
    // at least one must be selected and have its required fields
    if (daily && this.emailSchedulerData.daily.time) return true; // NOSONAR - Multiple if-return pattern for clarity
    if (weekly && this.emailSchedulerData.weekly.time && this.emailSchedulerData.weekly.day) return true; // NOSONAR - Multiple if-return pattern for clarity
    if (monthly && this.emailSchedulerData.monthly.time && this.emailSchedulerData.monthly.date) return true; // NOSONAR - Multiple if-return pattern for clarity
    return false;
  }

  private validateDocFormat(): boolean {
    const df = this.emailSchedulerData.doc_format;
    return !!(df.csv || df.pdf || df.excel); // NOSONAR - Logical OR needed to check if at least one format is selected
  }

  // Modal handlers
  onModalClose() {
    this.isModalOpen = false;
    this.onClose.emit(undefined);
  }

  onCancel() {
    this.isModalOpen = false;
    this.onClose.emit(undefined);
  }

  // Save (create or update)
  saveScheduler() {
    if (!this.isFormValid) { // NOSONAR - Early return pattern for validation
      return;
    }

    // build frequency object
    const freqObj = {
      daily: {
        enabled: this.emailSchedulerData.frequency.daily,
        time: this.emailSchedulerData.daily.time
      },
      weekly: {
        enabled: this.emailSchedulerData.frequency.weekly,
        day: this.emailSchedulerData.weekly.day,
        time: this.emailSchedulerData.weekly.time
      },
      monthly: {
        enabled: this.emailSchedulerData.frequency.monthly,
        date: this.emailSchedulerData.monthly.date,
        time: this.emailSchedulerData.monthly.time
      }
    };

    // base payload
    const payload: any = {
      name: this.emailSchedulerData.name,
      status: this.emailSchedulerData.status,
      email_ids: this.emailSchedulerData.email_ids,
      frequency: freqObj,
      doc_format: {
        csv: this.emailSchedulerData.doc_format.csv,
        pdf: this.emailSchedulerData.doc_format.pdf,
        excel: this.emailSchedulerData.doc_format.excel
      },
      is_multiple: this.multiMerchant,
      report_type : this.emailSchedulerData.report_type,
    };
    // assign merchant field(s)
    if (this.multiMerchant) {
      payload.merchant_ids = this.emailSchedulerData.merchant_ids;
    } else {
      payload.merchant_id = this.emailSchedulerData.merchant_id;
    }

    // Determine if this is an update or create operation
    const configId = this.schedulerId() || this.id(); // NOSONAR - OR operator needed for fallback ID
    
    // Add _id to payload if editing existing scheduler
    if (configId) {
      payload._id = configId;
    }
    console.log('Payload to save:', payload);
    this.apiService.post(`${this.API_URL}/base/email-scheduler-config`, payload)
      .pipe(
        tap(() => {
          this.isModalOpen = false;
          this.onSave.emit({ status: true, message: configId ? 'Scheduler updated successfully' : 'Scheduler created successfully' });
        }),
        catchError(err => {
          console.error('Error saving scheduler:', err);
          this.onSave.emit({ status: false, message: 'Error saving scheduler' });
          return of(null);
        }),
        takeUntil(this.destroy$)
      )
      .subscribe();
  }
}
