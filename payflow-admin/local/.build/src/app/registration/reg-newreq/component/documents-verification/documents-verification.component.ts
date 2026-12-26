import { Component, OnInit, inject, ChangeDetectorRef, input } from '@angular/core';

import { FormsModule } from '@angular/forms'; // Add this import
import { TableColumn } from '../../../../shared/components/data-components/vms-table/vms-table.component';
import { VmsInputComponent } from '../../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsTextAreaComponent } from '../../../../shared/components/forms-components/vms-text-area/vms-text-area.component';
import { VmsButtonComponent } from '../../../../shared/components/forms-components/vms-button/vms-button.component';
import { ApiService } from '../../../../shared/services/api.service';
import { environment } from '../../../../../environments/environment';
import { VmsSpinnerComponent } from '../../../../shared/components/ui-components/vms-spinner/vms-spinner.component';


interface DocumentData {
  name: string;
  desc: string;
  attachment?: string;
  code?: string;
}

@Component({
  selector: 'app-documents-verification',
  standalone: true,
  imports: [
    FormsModule,
    VmsInputComponent,
    VmsTextAreaComponent,
    VmsButtonComponent,
    VmsSpinnerComponent
],
  templateUrl: './documents-verification.component.html',
  styleUrl: './documents-verification.component.scss'
})
export class DocumentsVerificationComponent implements OnInit {
  readonly registrationData = input<any>(null);

  private readonly apiService = inject(ApiService);
  private readonly cd = inject(ChangeDetectorRef);

  documents: DocumentData[] = [];
  isLoading = false;
  API_URL = environment.apiUrl;

  columns: TableColumn[] = [
    {
      key: 'name',
      label: 'Document Name',
      type: 'text'
    },
    {
      key: 'desc',
      label: 'Description',
      type: 'text'
    },
    {
      key: 'attachment',
      label: 'Attachment',
      type: 'text' // Changed from 'custom' to 'text'
    }
  ];

  ngOnInit(): void {
    this.loadDocuments();
  }

  loadDocuments(): void {
    this.isLoading = true;
    const registrationData = this.registrationData();
    if (registrationData?.kyc_documents) {
      this.documents = registrationData.kyc_documents.map((doc: any) => ({
        name: doc.name || '',
        desc: doc.desc || doc.description || '',
        code: doc.code || '',
        attachment: doc.attachment || ''
      }));
    } else if (registrationData?.business_category) {
      // Load documents based on business category
      this.getDocumentsByBusinessCategory(registrationData.business_category);
    } else {
      // Default documents if no specific data available
      this.documents = [
        { name: 'Business Registration Certificate', desc: 'Certificate of business registration' },
        { name: 'PAN Card', desc: 'Permanent Account Number card' },
        { name: 'GST Certificate', desc: 'Goods and Services Tax registration certificate' },
        { name: 'Bank Account Proof', desc: 'Bank account verification document' },
        { name: 'Address Proof', desc: 'Business address verification document' }
      ];
      this.isLoading = false;
      this.cd.detectChanges();
    }
  }
  trackByFn(index: number, item: DocumentData): any {
    return index;
  }

  getDocumentsByBusinessCategory(categoryType: string): void {
    this.isLoading = true;

    // API call to get documents by business category
    this.apiService.post(`${this.API_URL}/merchant/merchant/documents_by_type`, {
      category: categoryType
    }).subscribe({
      next: (result: any) => {
        if (result?.document_data) {
          this.documents = result.document_data.map((doc: any) => ({
            name: doc.documentname || doc.name || '',
            desc: doc.description || doc.desc || '',
            code: doc.code || ''
          }));
        }
        this.isLoading = false;
        this.cd.detectChanges();
      },
      error: (error) => {
        console.error('Error loading documents:', error);
        this.isLoading = false;
        // Use default documents on error
        this.loadDocuments();
      }
    });
  }

  uploadDocument(file: File, docIndex: number): void {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('documentType', this.documents[docIndex].name);
    formData.append('merchantId', this.registrationData()?._id || '');

    // API call to upload document
    this.apiService.post(`${this.API_URL}/merchant/upload-document`, formData)
      .subscribe({
        next: (response: any) => {
          // Update the document with attachment info
          this.documents[docIndex].attachment = response.filename;
        },
        error: (error) => {
          console.error('Error uploading document:', error);
        }
      });
  }

  getImageUrl(attachment: string | undefined): string {
    if (!attachment) return '/assets/images/upload-placeholder.png';

    return `${this.API_URL}/merchant/assets/image/merchant/${this.registrationData()?._id}/${attachment}`;
  }

  hasAttachment(doc: DocumentData): boolean {
    return !!(doc.attachment);
  }

  onDocumentNameChange(value: any, index: any): void {
    if (this.documents[index]) {
      this.documents[index].name = value;
    }
  }

  onDocumentDescChange(value: any, index: any): void {
    if (this.documents[index]) {
      this.documents[index].desc = value;
    }
  }

  onFileSelect(event: any, docIndex: any): void {
    const target = event.target as HTMLInputElement;
    const files = target.files;

    if (files && files[0]) { // NOSONAR
      const file = files[0];
      this.uploadDocument(file, docIndex);
    }
  }

  removeDocument(index: number): void {
    if (this.documents.length > 1) {
      this.documents.splice(index, 1);
    }
  }

  addDocument(): void {
    this.documents.push({
      name: '',
      desc: '',
      attachment: ''
    });
  }

  // removeDocument(index: number): void {
  //   if (this.documents.length > 1) {
  //     this.documents.splice(index, 1);
  //   }
  // }
}