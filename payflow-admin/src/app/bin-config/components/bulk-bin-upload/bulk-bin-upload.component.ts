import { Component, DestroyRef, ElementRef, computed, inject, input, output, signal, viewChild } from '@angular/core';
import { outputFromObservable, takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { skip, timer } from 'rxjs';

import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfNotificationBannerComponent,
  PfProgressBarComponent,
  PfSelectComponent,
  PfTableColumn,
  PfTableComponent,
} from '../../../shared/components';
import { SelectOption } from '../../../shared/models';
import { apiErrorMessage, downloadFile, isApiPending } from '../../../shared/utils';
import { BulkBinRow, BulkUploadComplete, BulkUploadStatus } from '../../bin-config.models';
import {
  BULK_ERROR_PREVIEW,
  BULK_FORMAT_REFERENCE,
  BULK_MAX_FILE_BYTES,
  BinConfigService,
  BulkUploadError,
  bulkResultsCsv,
  bulkResultsFileName,
  bulkTemplateCsv,
  parseBinCsv,
} from '../../bin-config.service';

type FormatRow = (typeof BULK_FORMAT_REFERENCE)[number];

/** How long the success message stays before the parent is told (ms). */
const COMPLETE_DELAY_MS = 1500;

/**
 * Bulk BIN upload: pick a merchant, download the CSV template, upload the filled CSV. Rows are
 * validated in the browser; the results file (Inserted / Remark per row) downloads afterwards.
 */
@Component({
  selector: 'app-bulk-bin-upload',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfNotificationBannerComponent,
    PfProgressBarComponent,
    PfSelectComponent,
    PfTableComponent,
  ],
  templateUrl: './bulk-bin-upload.component.html',
  styleUrls: ['./bulk-bin-upload.component.scss'],
})
export class BulkBinUploadComponent {
  private readonly service = inject(BinConfigService);
  private readonly destroyRef = inject(DestroyRef);

  readonly merchantOptions = input<SelectOption[]>([]);
  readonly completed = output<BulkUploadComplete>();

  private readonly fileInput = viewChild<ElementRef<HTMLInputElement>>('fileInput');

  protected readonly accept = '.csv';
  protected readonly merchant = new FormControl<string | null>(null);
  protected readonly file = signal<File | null>(null);
  protected readonly status = signal<BulkUploadStatus>('idle');
  protected readonly progress = signal(0);
  protected readonly message = signal('');
  protected readonly errorDetails = signal<string[]>([]);
  protected readonly apiPending = signal(false);
  protected readonly uploading = computed(() => this.status() === 'uploading');
  /** True while a CSV is parsed and uploaded (the host modal stays open meanwhile). */
  readonly busyChange = outputFromObservable(toObservable(this.uploading).pipe(skip(1)));
  protected readonly previewErrors = computed(() => this.errorDetails().slice(0, BULK_ERROR_PREVIEW));
  protected readonly moreErrors = computed(() => Math.max(0, this.errorDetails().length - BULK_ERROR_PREVIEW));
  protected readonly showStatus = computed(() => this.status() !== 'idle' || !!this.file());

  protected readonly formatRows = BULK_FORMAT_REFERENCE.map((row) => ({ ...row, id: row.header }));
  protected readonly formatColumns: PfTableColumn<FormatRow & { id: string }>[] = [
    { key: 'header', label: 'Column', format: (row) => (row.required ? `${row.header} *` : row.header) },
    { key: 'format', label: 'Format' },
    { key: 'example', label: 'Example', mono: true },
  ];

  protected downloadTemplate(): void {
    downloadFile('bulk-bin-template.csv', bulkTemplateCsv());
  }

  protected chooseFile(): void {
    this.fileInput()?.nativeElement.click();
  }

  protected onFileInput(event: Event): void {
    const target = event.target as HTMLInputElement;
    const picked = target.files?.[0] ?? null;
    target.value = '';
    if (!picked) return;
    if (!picked.name.toLowerCase().endsWith('.csv')) {
      this.fail('Please select a valid CSV file (.csv only)');
      this.file.set(null);
      return;
    }
    if (picked.size > BULK_MAX_FILE_BYTES) {
      this.fail(`File size exceeds 5MB limit. File size: ${(picked.size / 1024 / 1024).toFixed(2)}MB`);
      this.file.set(null);
      return;
    }
    this.file.set(picked);
    this.status.set('idle');
    this.message.set('');
    this.errorDetails.set([]);
  }

  protected async upload(): Promise<void> {
    const file = this.file();
    const merchantId = this.merchant.value;
    if (!file) {
      this.fail('Please select a file');
      return;
    }
    if (!merchantId) {
      this.fail('Please select a merchant');
      return;
    }
    this.apiPending.set(false);
    this.status.set('uploading');
    this.message.set('Processing CSV file');
    this.progress.set(0);
    this.errorDetails.set([]);

    let bins: BulkBinRow[];
    try {
      const parsed = parseBinCsv(await file.text());
      bins = parsed.bins;
      this.errorDetails.set(parsed.errors);
    } catch (error: unknown) {
      this.fail(error instanceof Error ? error.message : 'CSV parsing failed');
      return;
    }
    this.progress.set(60);
    this.message.set('Uploading BINs');

    this.service
      .bulkCreate(merchantId, bins)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (result) => {
          const inserted = result.insertedCount ?? 0;
          const skipped = result.skippedCount ?? 0;
          this.status.set('success');
          this.progress.set(100);
          this.message.set(
            `Successfully uploaded ${inserted} BIN(s)${skipped > 0 ? ` (${skipped} skipped)` : ''}. Downloading results file...`,
          );
          downloadFile(bulkResultsFileName(), bulkResultsCsv(bins, result));
          timer(COMPLETE_DELAY_MS)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(() =>
              this.completed.emit({
                insertedCount: inserted,
                message: `${inserted} BIN(s) inserted successfully. Check the downloaded results file for details.`,
              }),
            );
        },
        error: (error: unknown) => {
          if (isApiPending(error)) {
            this.apiPending.set(true);
            this.status.set('idle');
            this.message.set('');
            this.progress.set(0);
            return;
          }
          if (error instanceof BulkUploadError) {
            // The issues the API listed replace the rows rejected in the browser.
            this.errorDetails.set(error.details);
          }
          this.fail(apiErrorMessage(error, 'Failed to upload BINs'));
        },
      });
  }

  protected reset(): void {
    this.merchant.reset(null);
    this.file.set(null);
    this.status.set('idle');
    this.message.set('');
    this.progress.set(0);
    this.errorDetails.set([]);
    this.apiPending.set(false);
  }

  private fail(message: string): void {
    this.status.set('error');
    this.message.set(message);
  }
}
