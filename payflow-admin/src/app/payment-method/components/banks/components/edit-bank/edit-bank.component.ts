import { Component, OnInit, OnChanges, SimpleChanges, ChangeDetectorRef, input, output } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { ApiService } from '../../../../../shared/services/api.service';
import { environment } from '../../../../../../environments/environment';

// VMS Components
import { VmsInputComponent } from '../../../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent } from '../../../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsButtonComponent } from '../../../../../shared/components/forms-components/vms-button/vms-button.component';

@Component({
  selector: 'app-edit-bank',
  standalone: true,
  imports: [
    FormsModule,
    VmsInputComponent,
    VmsSelectComponent,
    VmsButtonComponent
],
  templateUrl: './edit-bank.component.html',
  styleUrl: './edit-bank.component.scss'
})
export class EditBankComponent implements OnInit, OnChanges {
  readonly bankId = input<string>('');
  readonly bankData = input<any>(null);
  readonly isEdit = input<string>('true');
  readonly type = input<string>('banks');
  readonly onSave = output<any>(); //NOSONAR
  readonly onCancel = output<void>(); //NOSONAR
  readonly modalClose = output<void>();
  readonly saveResult = output<any>();

  customer: any = null;
  isLoading = false;
  isSaving = false;
  API_URL = environment.apiUrl;

  constructor(private readonly apiService: ApiService,private readonly cd: ChangeDetectorRef) {}

  ngOnInit(): void {
    this.loadBankData();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if ((changes['bankId'] && !changes['bankId'].firstChange) || 
        (changes['bankData'] && !changes['bankData'].firstChange)) {
      this.loadBankData();
    }
  }

  loadBankData(): void {
    const bankId = this.bankId();
    const bankData = this.bankData();
    if (bankId && bankData) {
      // Edit mode - use passed bank data (no API call needed)
      this.customer = { ...bankData }; // Create a copy to avoid modifying original data
      this.isLoading = false;
    } else if (bankId && !bankData) {
      // Edit mode - load existing bank from API (fallback)
      this.isLoading = true;
      let req = {
        id: bankId,
        fields: ['code', 'name', 'status'],
        model: this.type()
      }
      this.apiService.post(`${this.API_URL}/base/find/data/byid`, req).subscribe({
        next: (response: any) => {
          this.customer = response.data || response;
          this.isLoading = false;
        },
        error: (error: any) => {
          console.error('Error loading bank data:', error);
          this.isLoading = false;
          // Initialize empty bank for error case
          this.initializeEmptyBank();
        }
      });
    } else {
      // Create mode - initialize empty bank
      this.initializeEmptyBank();
    }
  }

  initializeEmptyBank(): void {
    this.customer = {
      code: '',
      name: '',
      image: '',
      status: true  // VMS select expects direct boolean value
    };
  }

  showimage(event: any, previewId: string): void {
    const file = event.target.files[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (e: any) => {
        const imgElement = document.getElementById(previewId) as HTMLImageElement;
        if (imgElement) {
          imgElement.src = e.target.result;
        }
      };
      reader.readAsDataURL(file);
      
      // Store the file for upload
      this.customer.imageFile = file;
    }
  }

  save(): void {
    if (!this.customer) return;

    this.isSaving = true;
    
    // Prepare form data
    let formData = new FormData();
    formData.append('code', this.customer.code || '');
    formData.append('name', this.customer.name || '');
    
    // Handle status - VMS select returns boolean directly, not object with id
    const statusValue = typeof this.customer.status === 'object' ? this.customer.status.id : this.customer.status;
    formData.append('status', statusValue ? 'true' : 'false');
    
    // Add image file if selected
    if (this.customer.imageFile) {
      formData.append('image', this.customer.imageFile);
    }

    this.customer.status= statusValue

    // Add ID if editing existing bank
    const bankId = this.bankId();
    if (bankId && this.isEdit() === 'true') {
      formData.append('_id', bankId);
    }

    let req = {
     model: this.type(),
     data: this.customer
    }

    // Use the correct FormData endpoint
    const apiCall = this.apiService.post(`${this.API_URL}/base/create`, req);

    apiCall.subscribe({
      next: (response: any) => {
        this.isSaving = false;
        this.onSave.emit(response);
        this.saveResult.emit(response);
        // TODO: The 'emit' function requires a mandatory void argument
        this.modalClose.emit();
        this.cd.detectChanges();
      },
      error: (error: any) => {
        console.error('Error saving bank:', error);
        this.isSaving = false;
        this.saveResult.emit({ success: false, message: 'Failed to save bank' });
        // TODO: The 'emit' function requires a mandatory void argument
        this.modalClose.emit();
        this.cd.detectChanges();
      }
    });
  }

  cancel(): void {
    // TODO: The 'emit' function requires a mandatory void argument
    this.onCancel.emit();
  }

  getImageUrl(): string {
    if (this.customer?.image) {
      return `${this.API_URL}/base/get/image/preview/${this.type()}/image/${this.customer._id}`;
    }
    return '';
  }
}


