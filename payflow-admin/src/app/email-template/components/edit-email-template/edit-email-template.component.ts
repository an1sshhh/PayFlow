import { Component, DestroyRef, OnInit, effect, inject, input, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { finalize } from 'rxjs';

import {
  PfApiPendingBannerComponent,
  PfInputComponent,
  PfSpinnerComponent,
  PfTextAreaComponent,
} from '../../../shared/components';
import { ToasterService } from '../../../shared/services/toaster.service';
import { apiErrorMessage, isApiPending, revealErrors } from '../../../shared/utils';
import { EmailTemplate } from '../../email-template.models';
import {
  EMAIL_TEMPLATE_MESSAGES,
  EmailTemplateService,
  NO_BRACES_MESSAGE,
  NO_BRACES_PATTERN,
  emptyTemplate,
} from '../../email-template.service';

/** Id of the template form, so the modal footer's Save button can submit it. */
export const TEMPLATE_FORM_ID = 'email-template-form';

/**
 * Add / edit one email template: code (fixed once created), description, subject and the HTML
 * body. Cancel restores what was loaded. Read-only without the Edit access. The Cancel / Save
 * buttons live in the parent modal's footer; it reads `loading` and `saving` and calls `cancel()`.
 */
@Component({
  selector: 'app-edit-email-template',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfInputComponent,
    PfSpinnerComponent,
    PfTextAreaComponent,
  ],
  templateUrl: './edit-email-template.component.html',
  styleUrls: ['./edit-email-template.component.scss'],
})
export class EditEmailTemplateComponent implements OnInit {
  private readonly service = inject(EmailTemplateService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  /** The template to edit; null adds a new one. */
  readonly templateId = input<string | null>(null);
  readonly canEdit = input<boolean>(false);

  /** Emits the success message once the template is saved. */
  readonly saved = output<string>();
  readonly cancelled = output<void>();

  protected readonly codeErrors = { pattern: NO_BRACES_MESSAGE };
  protected readonly formId = TEMPLATE_FORM_ID;
  readonly loading = signal(false);
  readonly saving = signal(false);
  protected readonly apiPending = signal(false);

  /** What was loaded (Cancel goes back to it). */
  private original: EmailTemplate = emptyTemplate();

  protected readonly form = new FormGroup({
    tmp_code: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(NO_BRACES_PATTERN)],
    }),
    tmp_desc: new FormControl('', { nonNullable: true }),
    subject: new FormControl('', { nonNullable: true }),
    tmp_template: new FormControl('', { nonNullable: true }),
  });

  constructor() {
    effect(() => {
      const locked = !this.canEdit() || this.loading() || this.saving();
      if (locked) {
        this.form.disable({ emitEvent: false });
      } else {
        this.form.enable({ emitEvent: false });
        // The code identifies the template: fixed once it exists.
        if (this.templateId()) {
          this.form.controls.tmp_code.disable({ emitEvent: false });
        }
      }
    });
  }

  ngOnInit(): void {
    const id = this.templateId();
    if (id) {
      this.load(id);
    }
  }

  protected save(): void {
    if (!this.canEdit() || this.saving()) {
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    const value = this.form.getRawValue();
    const id = this.templateId();
    const template: EmailTemplate = { ...value, ...(id ? { _id: id } : {}) };
    this.saving.set(true);
    this.service
      .save(template)
      .pipe(
        finalize(() => this.saving.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.original = { ...template };
          this.saved.emit(EMAIL_TEMPLATE_MESSAGES.saved);
        },
        error: (error: unknown) => this.handleError(error, EMAIL_TEMPLATE_MESSAGES.saveFailed),
      });
  }

  cancel(): void {
    this.form.reset(this.formValue(this.original));
    this.cancelled.emit();
  }

  private load(id: string): void {
    this.loading.set(true);
    this.service
      .get(id)
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (template) => {
          this.apiPending.set(false);
          this.original = { ...template };
          this.form.reset(this.formValue(template));
        },
        error: (error: unknown) => this.handleError(error),
      });
  }

  private formValue(template: EmailTemplate): Omit<EmailTemplate, '_id'> {
    return {
      tmp_code: template.tmp_code,
      tmp_desc: template.tmp_desc,
      subject: template.subject,
      tmp_template: template.tmp_template,
    };
  }

  private handleError(error: unknown, fallback?: string): void {
    if (isApiPending(error)) {
      this.apiPending.set(true);
      return;
    }
    this.toaster.error(apiErrorMessage(error, fallback));
  }
}
