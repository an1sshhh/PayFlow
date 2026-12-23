import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  input,
  model,
  output,
  signal,
  untracked,
} from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { finalize } from 'rxjs';

import {
  PfButtonComponent,
  PfCheckboxComponent,
  PfModalComponent,
  PfNotificationBannerComponent,
  PfSelectComponent,
  PfTextAreaComponent,
} from '../../../shared/components';
import { ManualCloseStatus } from '../../../shared/models';
import { ToasterService } from '../../../shared/services';
import { apiErrorMessage, revealErrors } from '../../../shared/utils';
import { STATUS_NOTE_MAX } from '../../transactions.models';
import { TransactionsService } from '../../transactions.service';

/**
 * 'Update Status' of the Transaction Audit tab (staff): closes a stuck CREATED / PENDING payment
 * as Failed or Cancelled with a note (`POST /payments/:id/status`). No money moves; a charge the
 * acquirer reports later is refunded automatically.
 */
@Component({
  selector: 'app-status-change',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfCheckboxComponent,
    PfModalComponent,
    PfNotificationBannerComponent,
    PfSelectComponent,
    PfTextAreaComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './status-change.component.html',
  styleUrls: ['./status-change.component.scss'],
})
export class StatusChangeComponent {
  private readonly service = inject(TransactionsService);
  private readonly toaster = inject(ToasterService);
  private readonly fb = inject(FormBuilder);

  readonly open = model<boolean>(false);
  /** Payment to close. */
  readonly paymentId = input<string | null>(null);
  readonly saved = output<void>();

  protected readonly statusOptions = this.service.statusChangeOptions();
  protected readonly noteMax = STATUS_NOTE_MAX;
  protected readonly saving = signal(false);
  protected readonly statusErrors = { required: 'Please select a status' };
  protected readonly noteErrors = {
    required: 'Please enter a note',
    maxlength: `The note can be at most ${STATUS_NOTE_MAX} characters.`,
  };

  protected readonly form = this.fb.nonNullable.group({
    status: this.fb.control<string | number | boolean | null>(null, Validators.required),
    note: ['', [Validators.required, Validators.maxLength(STATUS_NOTE_MAX)]],
    notifyMerchant: [true],
  });

  constructor() {
    // Every opening starts from no status, an empty note and the webhook ticked.
    effect(() => {
      if (this.open()) {
        untracked(() => this.form.reset({ status: null, note: '', notifyMerchant: true }));
      }
    });
  }

  protected submit(): void {
    if (this.saving()) {
      return;
    }
    const id = this.paymentId();
    const note = this.form.controls.note.value.trim();
    if (note !== this.form.controls.note.value) {
      this.form.controls.note.setValue(note);
    }
    if (this.form.invalid || !id) {
      revealErrors(this.form);
      return;
    }
    const value = this.form.getRawValue();
    const status = String(value.status) as ManualCloseStatus;
    this.saving.set(true);
    this.service
      .changeStatus(id, { status, note, notifyMerchant: value.notifyMerchant })
      .pipe(finalize(() => this.saving.set(false)))
      .subscribe({
        next: (payment) => {
          this.toaster.success(
            `Payment closed as ${payment.status === 'FAILED' ? 'failed' : 'cancelled'}`,
          );
          this.open.set(false);
          this.saved.emit();
        },
        error: (error: unknown) => {
          this.toaster.error(apiErrorMessage(error, 'The status could not be changed.'));
        },
      });
  }

  protected close(): void {
    this.open.set(false);
  }
}
