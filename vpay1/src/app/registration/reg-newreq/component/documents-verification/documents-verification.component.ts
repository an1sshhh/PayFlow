import { Component, DestroyRef, OnInit, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormArray, FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { finalize } from 'rxjs/operators';

import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfEmptyStateComponent,
  PfIconComponent,
  PfInputComponent,
  PfSpinnerComponent,
  PfTextAreaComponent,
} from '../../../../shared/components';
import { ToasterService } from '../../../../shared/services';
import { apiErrorMessage, isApiPending } from '../../../../shared/utils';
import { DocumentRow, RegistrationDetail } from '../../reg-newreq.models';
import { RegNewreqService } from '../../reg-newreq.service';

type DocumentForm = FormGroup<{
  name: FormControl<string>;
  desc: FormControl<string>;
  code: FormControl<string>;
  attachment: FormControl<string>;
}>;

/** File types accepted for a KYC document. */
const ACCEPTED_FILES = 'image/*,.pdf,.doc,.docx';
const IMAGE_FILE = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;

/** Document Verification tab: required KYC documents with their attachments. */
@Component({
  selector: 'app-documents-verification',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfEmptyStateComponent,
    PfIconComponent,
    PfInputComponent,
    PfSpinnerComponent,
    PfTextAreaComponent,
  ],
  templateUrl: './documents-verification.component.html',
  styleUrls: ['./documents-verification.component.scss'],
})
export class DocumentsVerificationComponent implements OnInit {
  readonly registrationData = input<RegistrationDetail | null>(null);

  private readonly service = inject(RegNewreqService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly accept = ACCEPTED_FILES;
  protected readonly loading = signal(false);
  protected readonly apiPending = signal(false);
  /** Row indexes with an upload in progress. */
  protected readonly uploading = signal<ReadonlySet<number>>(new Set());

  protected readonly documents = new FormArray<DocumentForm>([]);

  ngOnInit(): void {
    this.loadDocuments();
  }

  protected attachmentUrl(attachment: string): string {
    return this.service.attachmentUrl(this.registrationData()?._id ?? '', attachment);
  }

  protected isImage(attachment: string): boolean {
    return IMAGE_FILE.test(attachment);
  }

  protected isUploading(index: number): boolean {
    return this.uploading().has(index);
  }

  protected onFileSelect(event: Event, index: number): void {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || !target.files?.length) return;
    const file = target.files[0];
    target.value = '';
    this.upload(file, index);
  }

  protected removeDocument(index: number): void {
    if (this.documents.length > 1) {
      this.documents.removeAt(index);
    }
  }

  private loadDocuments(): void {
    const data = this.registrationData();
    const own = this.service.registrationDocuments(data);
    if (own) {
      this.setDocuments(own);
      return;
    }
    if (data?.business_category) {
      this.loadByCategory(data.business_category);
      return;
    }
    this.setDocuments(this.service.defaultDocuments());
  }

  private loadByCategory(category: string): void {
    this.loading.set(true);
    this.service
      .documentsByCategory(category)
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (rows) => this.setDocuments(rows.length ? rows : this.service.defaultDocuments()),
        error: (error: unknown) => {
          // The default list stays usable whatever the error.
          this.setDocuments(this.service.defaultDocuments());
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.toaster.error(apiErrorMessage(error));
        },
      });
  }

  private upload(file: File, index: number): void {
    const row = this.documents.at(index);
    if (!row) return;
    this.setUploading(index, true);
    this.service
      .uploadDocument(file, row.controls.name.value, this.registrationData()?._id ?? '')
      .pipe(
        finalize(() => this.setUploading(index, false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (filename) => {
          row.controls.attachment.setValue(filename || file.name);
          this.toaster.success('Document uploaded');
        },
        error: (error: unknown) => {
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.toaster.error(apiErrorMessage(error, 'Error uploading document'));
        },
      });
  }

  private setDocuments(rows: DocumentRow[]): void {
    this.documents.clear();
    for (const row of rows) {
      this.documents.push(
        new FormGroup({
          name: new FormControl(row.name, { nonNullable: true }),
          desc: new FormControl(row.desc, { nonNullable: true }),
          code: new FormControl(row.code, { nonNullable: true }),
          attachment: new FormControl(row.attachment, { nonNullable: true }),
        }),
      );
    }
  }

  private setUploading(index: number, active: boolean): void {
    this.uploading.update((current) => {
      const next = new Set(current);
      if (active) next.add(index);
      else next.delete(index);
      return next;
    });
  }
}
