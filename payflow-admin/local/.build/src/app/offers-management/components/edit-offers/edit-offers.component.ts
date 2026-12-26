import { ChangeDetectorRef, Component, OnInit, OnDestroy, OnChanges, SimpleChanges, input, output } from '@angular/core';
import { of, Subscription } from 'rxjs';
import { DatePipe, CommonModule } from '@angular/common';
import { environment } from '../../../../environments/environment';
import { catchError, first, tap } from 'rxjs/operators';
import { ApiService } from '../../../shared/services/api.service';
import { FormsModule } from '@angular/forms';
import { VmsInputComponent } from '../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent } from '../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsButtonComponent } from '../../../shared/components/forms-components/vms-button/vms-button.component';

@Component({
  selector: 'app-edit-offers',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    VmsInputComponent,
    VmsSelectComponent,
    VmsButtonComponent,
  ],
  templateUrl: './edit-offers.component.html',
  styleUrls: ['./edit-offers.component.scss'],
  providers: [DatePipe]
})
export class EditOffersComponent implements OnInit, OnDestroy, OnChanges {
  readonly id = input<number | string>();
  readonly offerData = input<any>(); // Accept offer data directly
  readonly isEdit = input<boolean>(true);
  readonly save = output<any>(); //NOSONAR
  readonly OnSave = output<any>(); //NOSONAR
  readonly close = output<void>(); //NOSONAR

  isLoading$ = false;
  activeTabId = 1;
  coupon: any;
  selectedFiles: any;

  rules: any[] = [{
    id: '1',
    parameter: "",
    condition: "",
    value: ""
  }];

  outcome: any[] = [{
    id: '1',
    select: "",
    value: "",
    type: ""
  }];

  target_aud: any[] = [{
    id: '1',
    name: "",
    contact: "",
    emailId: ""
  }];

  filterModel: any;
  banner: any;
  srcImg: string | null = null;
  imageFile: any;

  API_URL = `${environment.apiUrl}`;
  check: boolean = true;
  required: any;

  // Modal properties (for compatibility with NgbActiveModal pattern)
  modal = {
    dismiss: () => this.onCancel(),
    close: () => this.onSave()
  };

  // VMS Table configurations
  rulesColumns = [
    { key: 'parameter', label: 'Parameter' },
    { key: 'condition', label: 'Condition' },
    { key: 'value', label: 'Value' },
    { key: 'actions', label: 'Actions' }
  ];

  targetColumns = [
    { key: 'name', label: 'Name' },
    { key: 'contact', label: 'Mobile' },
    { key: 'emailId', label: 'Email' },
    { key: 'actions', label: 'Actions' }
  ];

  outcomeColumns = [
    { key: 'select', label: 'Select' },
    { key: 'value', label: 'Value' },
    { key: 'type', label: 'Type' },
    { key: 'actions', label: 'Actions' }
  ];

  // Dropdown options
  statusOptions = [
    { id: 'true', itemName: 'Active' },
    { id: 'false', itemName: 'Suspended' }
  ];

  parameterOptions = [
    { id: 'amt', itemName: 'Amount' },
    { id: 'curr', itemName: 'Currency' },
    { id: 'day', itemName: 'Day' },
    { id: 'tim', itemName: 'Time' },
    { id: 'area', itemName: 'Area' }
  ];

  conditionOptions = [
    { id: 'eq', itemName: 'Equal' },
    { id: 'noteq', itemName: 'Not Equal' },
    { id: 'gtr', itemName: 'Greater Than' },
    { id: 'ltr', itemName: 'Less Than' }
  ];

  outcomeSelectOptions = [
    { id: 'amt', itemName: 'Amount' }
  ];

  outcomeTypeOptions = [
    { id: 'flt', itemName: 'Flat' },
    { id: 'percnt', itemName: '%' }
  ];

  private readonly subscriptions: Subscription[] = [];

  constructor(
    private readonly apiService: ApiService,
    private readonly cd: ChangeDetectorRef,
    private readonly datePipe: DatePipe
  ) { }

  ngOnInit(): void {
    this.isLoading$ = true;
    this.loadCustomer();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['offerData'] || changes['id']) {
      this.loadCustomer();
    }
  }

  ngOnDestroy(): void {
    this.subscriptions.forEach(sb => sb.unsubscribe());
  }

  setpreview(event: any) {
    const comp = this;
    const img = <File>event.target.files[0];
    const promise = new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = function () {
        resolve(reader.result);
      }
      reader.readAsDataURL(img);
    });

    promise.then(img => {
      comp.srcImg = img as string;
      comp.cd.detectChanges();
    });
  }

  add_new() {
    const newId = Date.now().toString();
    this.rules.splice(0, 0, { id: newId, parameter: "", condition: "", value: "" });
  }

  add_new_target() {
    const newId = Date.now().toString();
    this.target_aud.splice(0, 0, { id: newId, name: "", contact: "", emailId: "" });
  }

  add_new_outcome() {
    const newId = Date.now().toString();
    this.outcome.splice(0, 0, { id: newId, select: "", value: "", type: "" });
  }

  removeRule(index: number) {
    this.rules.splice(index, 1);
  }

  removeTarget(index: number) {
    this.target_aud.splice(index, 1);
  }

  removeOutcome(index: number) {
    this.outcome.splice(index, 1);
  }

  setActiveTab(tabId: number) {
    this.activeTabId = tabId;
  }

  getActiveTabCSSClass(tabId: number) {
    if (tabId !== this.activeTabId) {
      return '';
    }
    return 'active';
  }

  loadCustomer() {
    const id = this.id();
    if (this.offerData() && id) {
      this.loadFromInputOffer();
      return;
    }
    if (!id) {
      this.initializeNewCoupon();
      return;
    }
    this.fetchCouponById();
  }

  private loadFromInputOffer() {
    this.isLoading$ = false;
    const src = this.offerData() || {};
    this.coupon = {
      _id: src._id ?? this.id(),
      code: src.code ?? '',
      offer_desc: src.offer_desc ?? '',
      banner: src.banner ?? {},
      terms: src.terms ?? '',
      startfrom: this.transformDate(src.startfrom) ?? this.today(),
      endon: this.transformDate(src.endon) ?? this.today(),
      amount_threshold: src.amount_threshold ?? '',
      count_threshold: src.count_threshold ?? '',
      rules: src.rules ?? [],
      taget_audience: src.taget_audience ?? [],
      outcome: src.outcome ?? [],
      status: (src.status ?? true).toString()
    };
    this.rules = this.mapWithIds(src.rules, () => ({ id: '1', parameter: "", condition: "", value: "" }));
    this.target_aud = this.mapWithIds(src.taget_audience, () => ({ id: '1', name: "", contact: "", emailId: "" }));
    this.outcome = this.mapWithIds(src.outcome, () => ({ id: '1', select: "", value: "", type: "" }));
    // Reset srcImg to null to show existing image from server
    this.srcImg = null;
    this.cd.detectChanges();
  }

  private initializeNewCoupon() {
    this.isLoading$ = false;
    this.coupon = {
      code: '',
      offer_desc: '',
      banner: {},
      terms: '',
      startfrom: this.today(),
      endon: this.today(),
      amount_threshold: '',
      count_threshold: '',
      rules: [],
      taget_audience: [],
      outcome: [],
      status: 'true'
    };
    this.rules = [{ id: '1', parameter: "", condition: "", value: "" }];
    this.outcome = [{ id: '1', select: "", value: "", type: "" }];
    this.target_aud = [{ id: '1', name: "", contact: "", emailId: "" }];
    this.srcImg = null;
    this.imageFile = null;
    this.selectedFiles = null;
    const fileInput = document.getElementById('banner') as HTMLInputElement;
    if (fileInput) fileInput.value = '';
    this.cd.detectChanges();
  }

  private fetchCouponById() {
    const sb = this.apiService.post('/base/findbyid', {
      _id: this.id(),
      projection: ['code', 'offer_desc', 'terms', 'startfrom', 'endon', 'amount_threshold', 'count_threshold', 'rules', 'outcome', 'status', 'taget_audience'],
      model: "coupons"
    }).pipe(
      first(),
      catchError(err => {
        this.onCancel();
        console.error('Failed to load coupon data', err);
        return of({});
      })
    ).subscribe((response: any) => {
      this.isLoading$ = false;
      const item = response?.items;
      if (!item) return;
      this.coupon = item;
      this.rules = this.mapWithIds(item.rules, () => ({ id: '1', parameter: "", condition: "", value: "" }));
      this.target_aud = this.mapWithIds(item.taget_audience, () => ({ id: '1', name: "", contact: "", emailId: "" }));
      this.outcome = this.mapWithIds(item.outcome, () => ({ id: '1', select: "", value: "", type: "" }));
      if (item.startfrom) this.coupon.startfrom = this.transformDate(item.startfrom);
      if (item.endon) this.coupon.endon = this.transformDate(item.endon);
      // Reset srcImg to null to show existing image from server
      this.srcImg = null;
      this.cd.detectChanges();
    });
    this.subscriptions.push(sb);
  }

  private mapWithIds(arr: any[] | undefined, fallback: () => any): any[] {
    if (!arr || arr.length === 0) return [fallback()];
    return arr.map((x, i) => ({ ...x, id: x.id || (i + 1).toString() }));
  }

  private transformDate(date: any): string | null {
    return date ? this.datePipe.transform(date, 'yyyy-MM-dd') : null;
  }

  private today(): string {
    return this.datePipe.transform(new Date(), 'yyyy-MM-dd') as string;
  }

  onChange(value: any, type: string) {
    if (type === "startfrom") {
      this.coupon.startfrom = this.datePipe.transform(value, 'yyyy-MM-dd');
    }
    if (type === "endon") {
      this.coupon.endon = this.datePipe.transform(value, 'yyyy-MM-dd');
    }
    this.coupon[type] = value;
  }

  onStartDateChange(event: any) {
    const value = (event.target as HTMLInputElement).value;
    this.onChange(value, 'startfrom');
  }

  onEndDateChange(event: any) {
    const value = (event.target as HTMLInputElement).value;
    this.onChange(value, 'endon');
  }

  setPhoto(event: any) {
    this.imageFile = event.target.files[0];
    this.cd.detectChanges();
  }

  openFileDialog() {
    const fileInput = document.getElementById('banner') as HTMLInputElement;
    if (fileInput) {
      fileInput.click();
    }
  }

  onSave() {
    this.createCoupon();
  }

  onCancel() {
    this.resetForm();
    // TODO: The 'emit' function requires a mandatory void argument
    this.close.emit();
  }

  /**
   * Public method to reset the form - can be called from parent component
   */
  public resetFormData(): void {
    this.resetForm();
  }

  resetForm() {
    // Reset all form data to initial state
    this.coupon = {
      code: '',
      offer_desc: '',
      banner: {},
      terms: '',
      startfrom: this.datePipe.transform(new Date(), 'yyyy-MM-dd'),
      endon: this.datePipe.transform(new Date(), 'yyyy-MM-dd'),
      amount_threshold: '',
      count_threshold: '',
      rules: [],
      taget_audience: [],
      outcome: [],
      status: 'true'
    };

    // Reset arrays to default state
    this.rules = [{
      id: '1',
      parameter: "",
      condition: "",
      value: ""
    }];

    this.outcome = [{
      id: '1',
      select: "",
      value: "",
      type: ""
    }];

    this.target_aud = [{
      id: '1',
      name: "",
      contact: "",
      emailId: ""
    }];

    // Reset image related data
    this.srcImg = null;
    this.imageFile = null;
    this.selectedFiles = null;

    // Reset active tab
    this.activeTabId = 1;

    // Clear any file inputs
    const fileInput = document.getElementById('banner') as HTMLInputElement;
    if (fileInput) {
      fileInput.value = '';
    }

    // Force change detection
    this.cd.detectChanges();
  }

  createCoupon() {  //NOSONAR

    // Basic validation
    if (!this.coupon.offer_desc || !this.coupon.code) {
      console.error('Please fill in required fields');
      this.OnSave.emit({ status: false, message: 'Please fill in required fields' });
      return;
    }

    if (!this.coupon.startfrom) {
      this.coupon.startfrom = this.datePipe.transform(new Date(), 'yyyy-MM-dd');
    }
    if (!this.coupon.endon) {
      this.coupon.endon = this.datePipe.transform(new Date(), 'yyyy-MM-dd');
    }

    // Remove the temporary 'id' property used for UI tracking before saving
    this.coupon.rules = this.rules.map(({ id, ...rest }) => rest);
    this.coupon.taget_audience = this.target_aud.map(({ id, ...rest }) => rest);
    this.coupon.outcome = this.outcome.map(({ id, ...rest }) => rest);

    // Ensure status is properly formatted - handle both string and object formats
    if (typeof this.coupon.status === 'string') {
      this.coupon.status = this.coupon.status === 'true';
    } else if (typeof this.coupon.status === 'object' && this.coupon.status.id) {
      // Handle VMS select component format
      this.coupon.status = this.coupon.status.id === 'true';
    }

    const formData = new FormData();

    // Ensure _id is included for updates
    if (this.id() && this.coupon._id) {
      formData.append('_id', this.coupon._id.toString());
    }

    for (const key in this.coupon) {
      if (key === '_id') continue; // Skip _id as it's already added above
      
      // Skip banner field - it will be handled separately
      if (key === 'banner') continue;

      if (typeof this.coupon[key] === "object") {
        formData.append(key, JSON.stringify(this.coupon[key]));
      } else {
        formData.append(key, this.coupon[key]);
      }
    }

    // Only add banner if a new image file is uploaded
    if (this.imageFile) {
      formData.append('banner', this.imageFile);
    }

    const sbCreate = this.apiService.post('/coupon_mgmt/create', formData).pipe(
      // Decide success/failure based on API response shape, not coupon.status
      // Backend returns either a saved document (with _id) or { status: false }
      tap((res: any) => {
        if (res?.status === false && !res._id) {
          const message = this.id() ? 'Failed to update offer' : 'Failed to create offer';
          this.OnSave.emit({ status: false, message });
        } else {
          this.save.emit(this.coupon);
          const message = this.id() ? 'Offer updated successfully' : 'Offer created successfully';
          this.OnSave.emit({ status: true, message });
          // TODO: The 'emit' function requires a mandatory void argument
          this.close.emit();
        }
      }),
      catchError((errorMessage) => {
        console.error('Failed to save coupon', errorMessage);
        const message = this.id() ? 'Failed to update offer' : 'Failed to create offer';
        this.OnSave.emit({ status: false, message: message });
        // Return null to avoid triggering any misleading success handling downstream
        return of(null);
      }),
    ).subscribe((res: any) => {
      // Update local model if API returned the saved document
      if (res?.items) {
        this.coupon = res.items;
      } else if (res?._id) {
        this.coupon = res;
      }
      
      // Reset image preview to show updated image from server
      if (res) {
        this.srcImg = null;
        this.imageFile = null;
        this.cd.detectChanges();
      }
    });
    this.subscriptions.push(sbCreate);
  }
}


