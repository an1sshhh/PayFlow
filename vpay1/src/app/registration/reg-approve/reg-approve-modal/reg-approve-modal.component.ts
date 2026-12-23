import { Component, DestroyRef, OnInit, inject, input, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormArray, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { finalize } from 'rxjs/operators';

import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfCheckboxComponent,
  PfIconComponent,
  PfInputComponent,
  PfNotificationBannerComponent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
} from '../../../shared/components';
import { ToasterService } from '../../../shared/services';
import { apiErrorMessage, isApiPending } from '../../../shared/utils';
import { ApprovalItem, ApprovalResult, ApproveRow } from '../reg-approve.models';
import { NOTE_PATTERN, RegApproveService } from '../reg-approve.service';

type DecisionForm = FormGroup<{
  approve: FormControl<boolean>;
  reject: FormControl<boolean>;
  note: FormControl<string>;
}>;

/**
 * Field-by-field review of one registration: every field is approved or rejected (a rejection
 * needs a note), then "Proceed" sends the decisions.
 */
@Component({
  selector: 'app-reg-approve-modal',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfCheckboxComponent,
    PfIconComponent,
    PfInputComponent,
    PfNotificationBannerComponent,
    PfTableCellDirective,
    PfTableComponent,
  ],
  templateUrl: './reg-approve-modal.component.html',
  styleUrls: ['./reg-approve-modal.component.scss'],
})
export class RegApproveModalComponent implements OnInit {
  readonly ruleId = input.required<string>();
  readonly registrationData = input<ApproveRow | null>(null);
  readonly editAccess = input<boolean>(false);
  readonly saved = output<ApprovalResult>();
  readonly cancelled = output<void>();
  /** True while the decisions are being sent (the parent blocks closing). */
  readonly busyChange = output<boolean>();

  private readonly service = inject(RegApproveService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly loading = signal(true);
  protected readonly apiPending = signal(false);
  protected readonly proceeding = signal(false);
  protected readonly displayError = signal(false);
  protected readonly items = signal<ApprovalItem[]>([]);
  protected readonly decisions = new FormArray<DecisionForm>([]);

  protected readonly noteMessages = { pattern: 'Braces and brackets are not allowed', required: 'Please add rejection note' };

  protected readonly columns: PfTableColumn<ApprovalItem>[] = [
    { key: 'label', label: 'Field', width: '200px' },
    { key: 'display', label: 'Value' },
    { key: 'decision', label: 'Decision', width: '200px' },
    { key: 'note', label: 'Note', width: '260px' },
  ];

  ngOnInit(): void {
    this.load();
  }

  protected decision(index: number): DecisionForm {
    return this.decisions.at(index);
  }

  protected save(): void {
    if (!this.editAccess() || this.proceeding()) return;
    const values = this.decisions.getRawValue();
    this.decisions.controls.forEach((group) => group.markAllAsTouched());
    if (!this.service.isComplete(values) || this.decisions.invalid) {
      this.displayError.set(true);
      return;
    }
    this.displayError.set(false);
    this.setProceeding(true);
    this.service
      .submit(this.ruleId(), this.service.entries(this.items(), values))
      .pipe(
        finalize(() => this.setProceeding(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (result) => {
          if (!result.id) {
            // The API answered without the processed request's id: nothing was saved.
            this.toaster.error('Failed to process the registration request. Please try again.');
            this.cancelled.emit();
            return;
          }
          this.toaster.success('Registration request processed successfully');
          this.saved.emit(result);
        },
        error: (error: unknown) => {
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.toaster.error(apiErrorMessage(error, 'An error occurred while processing the request.'));
        },
      });
  }

  protected cancel(): void {
    this.displayError.set(false);
    this.cancelled.emit();
  }

  private load(): void {
    this.loading.set(true);
    this.service
      .approvalItems(this.ruleId())
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (items) => this.setItems(items),
        error: (error: unknown) => {
          this.setItems([]);
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.toaster.error(apiErrorMessage(error, 'Failed to load merchant data. Please try again.'));
        },
      });
  }

  private setItems(items: ApprovalItem[]): void {
    this.decisions.clear();
    for (let index = 0; index < items.length; index++) {
      this.decisions.push(this.createDecision());
    }
    if (!this.editAccess()) {
      this.decisions.disable({ emitEvent: false });
    }
    this.items.set(items);
  }

  /** Approve and Reject exclude each other; the note is only for (and required by) a rejection. */
  private createDecision(): DecisionForm {
    const group: DecisionForm = new FormGroup({
      approve: new FormControl(false, { nonNullable: true }),
      reject: new FormControl(false, { nonNullable: true }),
      note: new FormControl(
        { value: '', disabled: true },
        { nonNullable: true, validators: [Validators.required, Validators.pattern(NOTE_PATTERN)] },
      ),
    });
    const { approve, reject, note } = group.controls;
    approve.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((checked) => {
      if (checked) {
        reject.setValue(false, { emitEvent: false });
        reject.disable({ emitEvent: false });
        note.reset('', { emitEvent: false });
        note.disable({ emitEvent: false });
      } else {
        reject.enable({ emitEvent: false });
      }
    });
    reject.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((checked) => {
      if (checked) {
        approve.setValue(false, { emitEvent: false });
        approve.disable({ emitEvent: false });
        note.enable({ emitEvent: false });
        note.markAsTouched();
      } else {
        approve.enable({ emitEvent: false });
        note.reset('', { emitEvent: false });
        note.disable({ emitEvent: false });
      }
    });
    return group;
  }

  private setProceeding(value: boolean): void {
    this.proceeding.set(value);
    this.busyChange.emit(value);
  }
}
