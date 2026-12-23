import {
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  AbstractControl,
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  ValidationErrors,
  ValidatorFn,
  Validators,
} from '@angular/forms';
import { finalize } from 'rxjs/operators';

import {
  PfButtonComponent,
  PfIconComponent,
  PfInputComponent,
  PfSelectComponent,
  PfSwitchComponent,
  PfTextAreaComponent,
  PfValidationMessageComponent,
} from '../../../shared/components';
import { PaymentMethodCardType } from '../../../shared/models';
import { ApiError } from '../../../shared/services/api.service';
import { ToasterService } from '../../../shared/services';
import { apiErrorMessage, applyServerIssues, revealErrors, uniqueId } from '../../../shared/utils';
import { LOGO_ACCEPT, LOGO_MAX_BYTES, LOGO_TYPES } from '../../payment-method-config.service';
import {
  EditEntity,
  EditFieldConfig,
  EditFormValue,
  EntityConfig,
  inSentence,
} from '../../payment-method.models';
import { PaymentMethodService } from '../../payment-method.service';

type EditControls = Record<string, FormControl<string | boolean>>;

/** API field of the logo issues (PUT .../logo). */
const LOGO_KEY = 'logo';

/**
 * Generic add / edit form of the payment-method tabs (local copy of the reference panel's shared
 * CommonEditComponent): text, text area, select, switch and logo fields from an EntityConfig.
 * Rendered inside the tab's pf-modal; a fresh instance per opening. Saves through
 * PaymentMethodService.save (create / PATCH changed fields, then the logo); validation issues
 * and 409 conflicts are shown on the matching field.
 */
@Component({
  selector: 'app-common-edit',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfIconComponent,
    PfInputComponent,
    PfSelectComponent,
    PfSwitchComponent,
    PfTextAreaComponent,
    PfValidationMessageComponent,
  ],
  templateUrl: './common-edit.component.html',
  styleUrls: ['./common-edit.component.scss'],
})
export class CommonEditComponent implements OnInit {
  private readonly service = inject(PaymentMethodService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  readonly config = input.required<EntityConfig>();
  /** Record to edit, null to create. */
  readonly entity = input<EditEntity | null>(null);
  /** View only: fields disabled, no Save button. */
  readonly readOnly = input<boolean>(false);
  /** Card type of the cards tab (CREDIT / DEBIT). */
  readonly cardType = input<PaymentMethodCardType | null>(null);

  /** Saved: the message to show. */
  readonly saved = output<string>();
  readonly cancelled = output<void>();
  /** Busy state for the surrounding modal. */
  readonly busyChange = output<boolean>();

  protected readonly formId = uniqueId('payment-method-edit');
  /** Mid-sentence form of a label ("UPI logo" stays, "Card logo" -> "card logo"). */
  protected readonly inSentence = inSentence;
  protected readonly logoAccept = LOGO_ACCEPT;
  protected readonly logoMaxKb = Math.round(LOGO_MAX_BYTES / 1024);
  protected readonly saving = signal(false);
  protected readonly formError = signal<string | null>(null);
  /** Shown logo: the stored one (object URL from the list) or the chosen file (data URL). */
  protected readonly preview = signal('');
  protected readonly logoFile = signal<File | null>(null);
  protected readonly removeLogo = signal(false);
  protected readonly logoError = signal<string | null>(null);

  protected form = new FormGroup<EditControls>({});
  private initial: EditFormValue | null = null;

  protected readonly fields = computed(() => this.config().fields);
  protected readonly isEditing = computed(() => !!this.entity()?.id);
  protected readonly saveLabel = computed(
    () => `${this.isEditing() ? 'Save' : 'Add'} ${inSentence(this.config().entityLabel)}`,
  );
  /** A stored logo that can be removed (not after choosing a new file). */
  protected readonly canRemoveLogo = computed(
    () => !this.readOnly() && !!this.entity()?.hasLogo && !this.removeLogo() && !this.logoFile(),
  );

  ngOnInit(): void {
    const config = this.config();
    const entity = this.entity();
    const initial: EditFormValue = {
      ...this.service.emptyValue(config.fields),
      ...(entity?.value ?? {}),
    };
    this.initial = entity ? initial : null;
    const controls: EditControls = {};
    for (const field of config.fields) {
      if (field.type === 'image') {
        continue;
      }
      controls[field.key] = new FormControl<string | boolean>(initial[field.key] ?? '', {
        nonNullable: true,
        validators: this.validators(field),
      });
    }
    this.form = new FormGroup<EditControls>(
      controls,
      config.entityType === 'bins' ? { validators: binRangeValidator } : {},
    );
    if (this.readOnly()) {
      this.form.disable();
    }
    this.preview.set(entity?.logoUrl ?? '');
  }

  protected placeholderOf(field: EditFieldConfig): string {
    return field.placeholder || `Enter ${field.label.toLowerCase()}`;
  }

  protected async onLogoSelect(event: Event): Promise<void> {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) {
      return;
    }
    const file = target.files?.[0] ?? null;
    target.value = '';
    if (!file) {
      return;
    }
    const error = this.service.checkLogo(file, LOGO_TYPES, LOGO_MAX_BYTES);
    if (error) {
      this.logoError.set(error);
      return;
    }
    try {
      const url = await readAsDataUrl(file);
      this.logoError.set(null);
      this.logoFile.set(file);
      this.removeLogo.set(false);
      this.preview.set(url);
    } catch {
      this.logoError.set('Error reading the image file');
    }
  }

  protected onRemoveLogo(): void {
    this.removeLogo.set(true);
    this.logoFile.set(null);
    this.logoError.set(null);
    this.preview.set('');
  }

  /** Undo a chosen file or a removal: back to the stored logo. */
  protected onResetLogo(): void {
    this.removeLogo.set(false);
    this.logoFile.set(null);
    this.logoError.set(null);
    this.preview.set(this.entity()?.logoUrl ?? '');
  }

  /** A stored logo that fails to load is hidden (the upload button stays). */
  protected onPreviewError(): void {
    if (!this.logoFile()) {
      this.preview.set('');
    }
  }

  protected submit(): void {
    if (this.readOnly() || this.saving()) {
      return;
    }
    this.formError.set(null);
    if (this.form.invalid) {
      revealErrors(this.form);
      const missing = this.fields()
        .filter((field) => this.form.controls[field.key]?.hasError('required'))
        .map((field) => field.label);
      if (missing.length) {
        this.formError.set(`Please fill in the following required fields: ${missing.join(', ')}`);
      } else if (this.form.hasError('binRange')) {
        this.formError.set('BIN to must not be lower than BIN from');
      } else if (this.form.hasError('binLength')) {
        this.formError.set('BIN from and BIN to must have the same number of digits');
      }
      return;
    }
    const label = this.config().entityLabel;
    this.saving.set(true);
    this.busyChange.emit(true);
    this.service
      .save({
        config: this.config(),
        value: this.form.getRawValue(),
        initial: this.initial,
        logo: this.logoFile(),
        removeLogo: this.removeLogo(),
        id: this.entity()?.id ?? null,
        cardType: this.cardType(),
      })
      .pipe(
        finalize(() => {
          this.saving.set(false);
          this.busyChange.emit(false);
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (result) => {
          if (result.unchanged) {
            this.toaster.info('No changes to save');
            this.cancelled.emit();
            return;
          }
          if (result.logoError) {
            this.toaster.warning(
              `${label} saved, but the logo was not updated: ${result.logoError}`,
            );
          }
          this.saved.emit(`${label} ${this.isEditing() ? 'updated' : 'created'}`);
        },
        error: (error: unknown) => this.showError(error),
      });
  }

  protected cancel(): void {
    this.cancelled.emit();
  }

  /** 409 on its field, validation issues on their controls (logo under the upload), the rest above the buttons. */
  private showError(error: unknown): void {
    const conflict = this.service.conflictMessage(error);
    const control = conflict ? this.form.controls[conflict.field] : undefined;
    if (conflict && control) {
      control.setErrors({ ...(control.errors ?? {}), server: conflict.message });
      control.markAsTouched();
      return;
    }
    if (error instanceof ApiError && error.issues.length) {
      const logoIssue = error.issues.find((issue) => issue.path === LOGO_KEY);
      if (logoIssue) {
        this.logoError.set(logoIssue.message);
      }
      const unmatched = applyServerIssues(
        this.form,
        error.issues.filter((issue) => issue.path !== LOGO_KEY),
      );
      if (unmatched.length) {
        this.formError.set(unmatched.map((issue) => issue.message).join(' '));
      }
      return;
    }
    this.formError.set(
      apiErrorMessage(error, `Failed to save ${inSentence(this.config().entityLabel)}`),
    );
  }

  private validators(field: EditFieldConfig): ValidatorFn[] {
    const validators: ValidatorFn[] = [];
    if (field.required && field.type !== 'select' && field.type !== 'switch') {
      validators.push(Validators.required);
    }
    if (field.required && field.type === 'select' && field.key !== 'active') {
      validators.push(Validators.required);
    }
    if (field.validation?.minLength !== undefined) {
      validators.push(Validators.minLength(field.validation.minLength));
    }
    if (field.validation?.maxLength !== undefined) {
      validators.push(Validators.maxLength(field.validation.maxLength));
    }
    if (field.validation?.pattern) {
      validators.push(Validators.pattern(field.validation.pattern));
    }
    return validators;
  }
}

/** BIN From and BIN To: the same number of digits, and To not lower than From. */
export const binRangeValidator: ValidatorFn = (group: AbstractControl): ValidationErrors | null => {
  const from = group.get('binFrom')?.value;
  const to = group.get('binTo')?.value;
  if (
    typeof from !== 'string' ||
    typeof to !== 'string' ||
    !/^\d+$/.test(from) ||
    !/^\d+$/.test(to)
  ) {
    return null;
  }
  if (from.length !== to.length) {
    return { binLength: true };
  }
  return to < from ? { binRange: true } : null;
};

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}
