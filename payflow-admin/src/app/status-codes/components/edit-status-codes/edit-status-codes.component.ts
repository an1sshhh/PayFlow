import { Component, DestroyRef, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ReactiveFormsModule } from '@angular/forms';
import { finalize } from 'rxjs/operators';

import { MENU_PERMISSIONS } from '../../../app.permissions';
import {
  PfInputComponent,
  PfSelectComponent,
  PfSpinnerComponent,
} from '../../../shared/components';
import { SimpleAccessService, ToasterService } from '../../../shared/services';
import { applyServerIssues, revealErrors } from '../../../shared/utils';
import { StatusCodeMode, StatusCodeResult } from '../../status-codes.models';
import {
  CODE_INPUT_MESSAGE,
  NO_BRACES_MESSAGE,
  STATUS_CODE_MAX_LENGTHS,
  STATUS_OPTIONS,
  StatusCodesService,
} from '../../status-codes.service';

/** Id of the status code form, so the modal footer's submit button can reach it. */
export const STATUS_CODE_FORM_ID = 'status-code-form';

/**
 * Create / View / Edit a status code, inside the list's modal. The Cancel / Save buttons live in
 * the modal footer; it reads `isViewMode`, `loading`, `saving` and `submitLabel` from here.
 */
@Component({
  selector: 'app-edit-status-codes',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfInputComponent,
    PfSelectComponent,
    PfSpinnerComponent,
  ],
  templateUrl: './edit-status-codes.component.html',
  styleUrls: ['./edit-status-codes.component.scss'],
})
export class EditStatusCodesComponent implements OnInit {
  private readonly service = inject(StatusCodesService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  readonly mode = input<StatusCodeMode>('create');
  readonly statusCodeId = input<string | null>(null);
  /** null on cancel or when the record cannot be loaded, the outcome after a save. */
  readonly modalClose = output<StatusCodeResult | null>();

  protected readonly canEdit = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.statusCodes, 'Edit'),
  );
  readonly isViewMode = computed(() => this.mode() === 'view' || !this.canEdit());
  readonly loading = signal(false);
  readonly saving = signal(false);
  protected readonly formId = STATUS_CODE_FORM_ID;
  /** Stays the same while saving; the footer button's [loading] shows progress. */
  readonly submitLabel = computed(() =>
    this.mode() === 'create' ? 'Add status code' : 'Save changes'
  );

  protected readonly form = this.service.form();
  protected readonly statusOptions = STATUS_OPTIONS;
  protected readonly textMessages = { pattern: NO_BRACES_MESSAGE };
  protected readonly codeMessages = { pattern: CODE_INPUT_MESSAGE };
  protected readonly maxLengths = STATUS_CODE_MAX_LENGTHS;

  ngOnInit(): void {
    if (this.isViewMode()) {
      this.form.disable();
    }
    const id = this.statusCodeId();
    if (id && this.mode() !== 'create') {
      this.load(id);
    }
  }

  private load(id: string): void {
    this.loading.set(true);
    this.service
      .byId(id)
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (record) => this.form.reset(this.service.formValue(record)),
        // The interceptor already reported the error (404 included).
        error: () => this.modalClose.emit(null),
      });
  }

  protected submit(): void {
    if (this.isViewMode()) {
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    const creating = this.mode() === 'create';
    this.saving.set(true);
    this.service
      .save(this.service.toBody(this.form), creating ? null : this.statusCodeId())
      .pipe(
        finalize(() => this.saving.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () =>
          this.modalClose.emit({
            saved: true,
            message: creating
              ? 'Status code added'
              : 'Status code updated',
          }),
        // Validation and conflict errors stay in the open form, under their fields.
        error: (error: unknown) => {
          const { issues, message } = this.service.saveErrorIssues(error);
          const unmatched = applyServerIssues(this.form, issues);
          if (!issues.length || unmatched.length) {
            this.toaster.error(
              unmatched.length
                ? unmatched.map((issue) => issue.message).join(' ')
                : message || 'Failed to save status code. Please try again.',
            );
          }
        },
      });
  }
}
