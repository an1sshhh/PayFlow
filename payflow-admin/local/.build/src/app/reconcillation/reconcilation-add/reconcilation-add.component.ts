import { Component, OnInit, ChangeDetectorRef, inject } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ApiService } from '../../shared/services/api.service';
import { firstValueFrom, Subject, takeUntil } from 'rxjs';
import { VmsDatePickerComponent } from '../../shared/components/forms-components/vms-date-picker/vms-date-picker.component';
import { VmsCheckboxComponent } from '../../shared/components/forms-components/vms-checkbox/vms-checkbox.component';
import { VmsSelectComponent } from '../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsFieldGroupComponent } from '../../shared/components/forms-components/vms-field-group/vms-field-group.component';
import { VmsButtonComponent } from '../../shared/components/forms-components/vms-button/vms-button.component';

import { environment } from '../../../environments/environment';
import { UploadedFile, VmsFileUploadComponent } from '../../shared/components/forms-components/vms-file-upload/vms-file-upload.component';
import { SimpleAccessService } from '../../shared/services/simpleaccess.service';


@Component({
  standalone: true,
  selector: 'app-reconcillation-add',
  imports: [
    FormsModule,
    VmsDatePickerComponent,
    VmsCheckboxComponent,
    VmsSelectComponent,
    VmsFieldGroupComponent,
    VmsButtonComponent,
    VmsFileUploadComponent
],
  providers: [DatePipe],
  templateUrl: './reconcilation-add.component.html',
  styleUrl: './reconcilation-add.component.scss'
})


export class ReconcilationAddComponent implements OnInit {
  private readonly ApiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly datePipe = inject(DatePipe);
  currentlyChecked: string | undefined;
  merchantRes: any;
  acquirerRes: any;
  maxDate = new Date();

  merchant_name: string | null = null;
  acquirer_name: string | null = null;

  search_filter = {
    from_date: "",
    to_date: "",
    merchant_name: null,
    acquirer_name: null
  }
  file: string | Blob | undefined;
  uploadFile: any = null;
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;

  ngOnInit(): void {
    this.simpleAccessService.getData("Payments", "Reconcillation").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
    });
  }

  async onCheckboxChange(event: boolean, type: string) {
    this.currentlyChecked = event ? type : undefined;
    const API_URL = '/base/list';

    const fetchData = async (model: string, fields: string[], resKey: 'merchantRes' | 'acquirerRes', nameKey: 'merchant_name' | 'acquirer_name', idField: string) => {
      const response = await firstValueFrom(this.ApiService.post(API_URL, { model, fields }));
      this[resKey] = [];
      this[nameKey] = '';
      const items = (response?.data && typeof response.data === 'object' && 'items' in response.data && Array.isArray(response.data.items)) // NOSONAR
        ? response.data.items // NOSONAR
        : []; // NOSONAR
      this[resKey] = items.map(item => ({ id: item[idField], itemName: item.name }));
      this.cdr.detectChanges();
    };

    if (type === "merchant") {
      await fetchData("merchant", ["mid", "name"], "merchantRes", "merchant_name", "mid");
    } else if (type === "acquirer") {
      await fetchData("acquirer", ["code", "name"], "acquirerRes", "acquirer_name", "code");
    }
  }

  onFromDateChange(value: string | Date) {
    const dateValue = value instanceof Date ? this.datePipe.transform(value, 'yyyy-MM-dd') : value;
    this.search_filter.from_date = dateValue || ''; // NOSONAR
  }

  onToDateChange(value: string | Date) {
    const dateValue = value instanceof Date ? this.datePipe.transform(value, 'yyyy-MM-dd') : value;
    this.search_filter.to_date = dateValue || ''; // NOSONAR
  }

  uploadBtn() {


    let filter = ''
    Object.keys(this.search_filter).forEach((filt: string, index) => {
      if (index == 0) {
        if (this.search_filter[filt as keyof typeof this.search_filter]) {
          filter += `${filt}=${this.search_filter[filt as keyof typeof this.search_filter]}`;
        }
      } else {
        if (this.search_filter[filt as keyof typeof this.search_filter]) { // NOSONAR
          filter += `&${filt}=${this.search_filter[filt as keyof typeof this.search_filter]}`;
        }
      }
    });

    const formdata = new FormData()
    formdata.append('file', this.uploadFile)


    const API_URL = `/base/recon?${filter}`

    this.ApiService.post(API_URL, formdata).subscribe({
      next: (response: any) => {

      },
      error: (error: any) => {
        console.error('Error fetching role access:', error);
      }
    });
  }

  sampleFileBtn() {
    const url = `${environment.apiUrl}/base/reconcilation/sample-file`;
    const link = document.createElement('a');
    link.href = url;
    link.download = 'sample-file'; // Optional: specify a default filename
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  onFilesChange(event: UploadedFile[]): void {
    if (event.length > 0) {
      const uploadedFile = event[0];
      if (this.validateFileType(uploadedFile.file)) {
        this.uploadFile = uploadedFile.file;

      } else {
        alert('Please select a valid image file (CSV)');
        this.uploadFile = null;
      }
    } else {
      this.uploadFile = null;
    }
  }

  private validateFileType(file: File): boolean {
    const validTypes = ['text/csv', 'application/vnd.ms-excel'];
    const validExtensions = ['csv'];
    const fileExtension = file.name.split('.').pop()?.toLowerCase();
    return validTypes.includes(file.type) &&
      validExtensions.includes(fileExtension || ''); // NOSONAR
  }

  // Method to reset all form data
  resetForm(): void {
    this.currentlyChecked = undefined;
    this.merchantRes = [];
    this.acquirerRes = [];
    this.merchant_name = null;
    this.acquirer_name = null;
    this.search_filter = {
      from_date: "",
      to_date: "",
      merchant_name: null,
      acquirer_name: null
    };
    this.file = undefined;
    this.uploadFile = null;
    this.cdr.detectChanges();
  }

}