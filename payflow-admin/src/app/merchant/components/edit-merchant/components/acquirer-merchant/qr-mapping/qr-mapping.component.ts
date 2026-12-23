import { Component, DestroyRef, OnInit, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormArray, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { finalize } from 'rxjs/operators';

import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfCardComponent,
  PfCheckboxComponent,
  PfEmptyStateComponent,
  PfInputComponent,
} from '../../../../../../shared/components';
import { Merchant } from '../../../../../../shared/models';
import { DialogService, ToasterService } from '../../../../../../shared/services';
import { revealErrors } from '../../../../../../shared/utils';
import { MerchantConfigService, MerchantSaveAction } from '../../../../../merchant-config.service';
import { asArray, asRecord, plannedError, readString } from '../../../../../merchant.utils';

/** A virtual payment address such as `shop@bank`. */
const VPA_PATTERN = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z][a-zA-Z0-9.\-]{1,63}$/;

type QrRowGroup = FormGroup<{
  vpa: FormControl<string>;
  merchantName: FormControl<string>;
  status: FormControl<boolean>;
}>;

function qrRow(source: Record<string, unknown> = {}): QrRowGroup {
  const vpa = readString(source, 'code');
  const name = readString(source, 'name');
  return new FormGroup({
    vpa: new FormControl(vpa === 'NA' ? '' : vpa, {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(VPA_PATTERN)],
    }),
    merchantName: new FormControl(name === 'NA' ? '' : name, {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(100)],
    }),
    status: new FormControl(source['value'] !== 'I' && source['status'] !== false, { nonNullable: true }),
  });
}

/** ACQUIRERS > QR: VPA to merchant-name mappings used for QR payments (planned endpoints). */
@Component({
  selector: 'app-qr-mapping',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfCardComponent,
    PfCheckboxComponent,
    PfEmptyStateComponent,
    PfInputComponent,
  ],
  templateUrl: './qr-mapping.component.html',
  styleUrls: ['./qr-mapping.component.scss'],
})
export class QrMappingComponent implements OnInit {
  private readonly config = inject(MerchantConfigService);
  private readonly dialog = inject(DialogService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  readonly merchant = input.required<Merchant>();
  readonly readOnly = input<boolean>(false);

  protected readonly loading = signal(false);
  protected readonly saving = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly rows = new FormArray<QrRowGroup>([]);
  /** Activity-log action of the next save, as in the reference. */
  private pendingAction: MerchantSaveAction = 'Update';

  ngOnInit(): void {
    this.load();
  }

  protected load(): void {
    this.loading.set(true);
    this.config
      .getDoc(MerchantConfigService.byId('merchant/acquirer/byid', this.merchant().id))
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (doc) => {
          this.apiPending.set(false);
          this.rows.clear({ emitEvent: false });
          asArray(doc['qr_mapping']).forEach((entry) =>
            this.rows.push(qrRow(asRecord(entry)), { emitEvent: false }),
          );
          if (this.readOnly()) {
            this.rows.disable({ emitEvent: false });
          }
        },
        error: (error: unknown) => plannedError(error, this.apiPending, this.toaster),
      });
  }

  protected add(): void {
    this.rows.push(qrRow({ status: true }));
  }

  protected async remove(index: number): Promise<void> {
    const confirmed = await this.dialog.confirm({
      title: 'Remove QR mapping',
      message: 'Are you sure you want to remove this QR mapping?',
      confirmLabel: 'Remove',
      tone: 'warning',
    });
    if (confirmed) {
      this.rows.removeAt(index);
      this.pendingAction = 'Delete';
    }
  }

  protected save(): void {
    if (this.rows.invalid) {
      this.rows.controls.forEach((row) => revealErrors(row));
      this.toaster.error('Please enter a valid VPA and merchant name for every QR mapping.');
      return;
    }
    const qrMapping = this.rows.controls.map((row, index) => {
      const value = row.getRawValue();
      return {
        code: value.vpa.trim(),
        name: value.merchantName.trim(),
        priority: index + 1,
        value: value.status ? 'A' : 'I',
      };
    });
    this.saving.set(true);
    this.config
      .saveMerchant(this.merchant().id, { qr_mapping: qrMapping }, this.pendingAction)
      .pipe(finalize(() => this.saving.set(false)))
      .subscribe({
        next: () => {
          this.apiPending.set(false);
          this.pendingAction = 'Update';
          this.rows.markAsPristine();
          this.toaster.success('QR mapping saved successfully.');
        },
        error: (error: unknown) => plannedError(error, this.apiPending, this.toaster),
      });
  }
}
