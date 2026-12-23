import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  model,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { finalize } from 'rxjs';

import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfCheckboxComponent,
  PfDatePickerComponent,
  PfModalComponent,
  PfNotificationBannerComponent,
  PfSelectComponent,
} from '../../../shared/components';
import { SelectOption } from '../../../shared/models/common.model';
import { ToasterService } from '../../../shared/services';
import { apiErrorMessage, downloadFile, isApiPending, istTodayValue } from '../../../shared/utils';
import {
  RECON_SAMPLE_FILE_NAME,
  ReconUploadForm,
  ReconUploadPrefill,
  ReconUploadTarget,
} from '../../reconciliation.models';
import { ReconciliationService } from '../../reconciliation.service';

/**
 * 'Upload File' (modal): a CSV of transactions reconciled against one merchant or one acquirer
 * for a period, plus the sample file. The PayFlow API does not serve file reconciliation yet.
 */
@Component({
  selector: 'app-reconciliation-upload',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfCheckboxComponent,
    PfDatePickerComponent,
    PfModalComponent,
    PfNotificationBannerComponent,
    PfSelectComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './reconciliation-upload.component.html',
  styleUrls: ['./reconciliation-upload.component.scss'],
})
export class ReconciliationUploadComponent {
  protected readonly service = inject(ReconciliationService);
  private readonly toaster = inject(ToasterService);
  private readonly fb = inject(FormBuilder);
  private readonly destroyRef = inject(DestroyRef);
  private readonly fileInput = viewChild<ElementRef<HTMLInputElement>>('fileInput');

  readonly open = model<boolean>(false);
  readonly prefill = input<ReconUploadPrefill | null>(null);
  readonly merchants = input<SelectOption[]>([]);
  readonly acquirers = input<SelectOption[]>([]);
  /** Shows 'Upload' (the Reconcillation 'Edit' access). */
  readonly canEdit = input<boolean>(false);
  readonly uploaded = output<void>();

  protected readonly today = istTodayValue();
  protected readonly accept = '.csv,text/csv';
  protected readonly saving = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly formError = signal<string | null>(null);
  protected readonly file = signal<File | null>(null);

  protected readonly form = this.fb.nonNullable.group({
    from: [''],
    to: [''],
    byMerchant: [false],
    byAcquirer: [false],
    merchantId: this.fb.control<string | number | boolean | null>(null),
    gatewayCode: this.fb.control<string | number | boolean | null>(null),
  });
  protected readonly byMerchant = toSignal(this.form.controls.byMerchant.valueChanges, {
    initialValue: false,
  });
  protected readonly byAcquirer = toSignal(this.form.controls.byAcquirer.valueChanges, {
    initialValue: false,
  });
  protected readonly title = computed(() =>
    this.prefill() ? 'Re-upload file' : 'Upload file',
  );

  constructor() {
    // Merchant and Acquirer exclude each other, like the reference's checkbox pair.
    this.form.controls.byMerchant.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((checked) => {
        if (checked) {
          this.form.controls.byAcquirer.setValue(false);
        } else {
          this.form.controls.merchantId.setValue(null);
        }
      });
    this.form.controls.byAcquirer.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((checked) => {
        if (checked) {
          this.form.controls.byMerchant.setValue(false);
        } else {
          this.form.controls.gatewayCode.setValue(null);
        }
      });
    // Every opening starts from the prefill (Edit) or an empty form.
    effect(() => {
      if (this.open()) {
        const prefill = this.prefill();
        untracked(() => this.resetForm(prefill));
      }
    });
  }

  protected chooseFile(): void {
    this.fileInput()?.nativeElement.click();
  }

  protected onFileInput(event: Event): void {
    const target = event.target as HTMLInputElement;
    const picked = target.files?.[0] ?? null;
    target.value = '';
    if (!picked) {
      return;
    }
    const problem = this.service.fileProblem(picked);
    if (problem) {
      this.formError.set(problem);
      this.file.set(null);
      return;
    }
    this.formError.set(null);
    this.file.set(picked);
  }

  protected downloadSample(): void {
    downloadFile(RECON_SAMPLE_FILE_NAME, this.service.sampleCsv(), 'text/csv');
  }

  protected submit(): void {
    if (this.saving()) {
      return;
    }
    const value = this.formValue();
    const problem = this.service.validateUpload(value);
    if (problem) {
      this.formError.set(problem);
      return;
    }
    this.formError.set(null);
    this.saving.set(true);
    this.service
      .upload(this.service.uploadFormData(value))
      .pipe(finalize(() => this.saving.set(false)))
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message || 'File uploaded');
          this.open.set(false);
          this.uploaded.emit();
        },
        error: (error: unknown) => {
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.formError.set(apiErrorMessage(error));
        },
      });
  }

  protected close(): void {
    this.open.set(false);
  }

  private formValue(): ReconUploadForm {
    const raw = this.form.getRawValue();
    const target: ReconUploadTarget | null = raw.byMerchant
      ? 'MERCHANT'
      : raw.byAcquirer
        ? 'ACQUIRER'
        : null;
    const id = target === 'MERCHANT' ? raw.merchantId : raw.gatewayCode;
    return {
      from: raw.from,
      to: raw.to,
      target,
      targetId: typeof id === 'string' && id ? id : null,
      file: this.file(),
    };
  }

  private resetForm(prefill: ReconUploadPrefill | null): void {
    this.apiPending.set(false);
    this.formError.set(null);
    this.file.set(null);
    this.form.reset(
      {
        from: prefill?.from ?? '',
        to: prefill?.to ?? '',
        byMerchant: prefill?.target === 'MERCHANT',
        byAcquirer: prefill?.target === 'ACQUIRER',
        merchantId: prefill?.target === 'MERCHANT' ? prefill.targetId : null,
        gatewayCode: prefill?.target === 'ACQUIRER' ? prefill.targetId : null,
      },
      { emitEvent: false },
    );
    // toSignal follows valueChanges: push the reset values once.
    this.form.controls.byMerchant.setValue(prefill?.target === 'MERCHANT', { emitEvent: true });
    this.form.controls.byAcquirer.setValue(prefill?.target === 'ACQUIRER', { emitEvent: true });
    if (prefill?.target === 'MERCHANT') {
      this.form.controls.merchantId.setValue(prefill.targetId);
    }
    if (prefill?.target === 'ACQUIRER') {
      this.form.controls.gatewayCode.setValue(prefill.targetId);
    }
  }
}
