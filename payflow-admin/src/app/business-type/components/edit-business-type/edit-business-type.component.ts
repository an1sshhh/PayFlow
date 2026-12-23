import {
  Component,
  DestroyRef,
  ElementRef,
  OnInit,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ReactiveFormsModule } from '@angular/forms';
import { finalize } from 'rxjs';

import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfInputComponent,
  PfSelectComponent,
  PfValidationMessageComponent,
} from '../../../shared/components';
import { ToasterService } from '../../../shared/services/toaster.service';
import { apiErrorMessage, isApiPending, revealErrors } from '../../../shared/utils';
import { BusinessTypeRow } from '../../business-type.models';
import {
  BUSINESS_TYPE_MESSAGES,
  BusinessTypeService,
  CODE_MAX_LENGTH,
  IMAGE_ACCEPT,
  IMAGE_HINT,
  NAME_MAX_LENGTH,
  NO_BRACES_MESSAGE,
  STATUS_OPTIONS,
  businessTypeFormValue,
} from '../../business-type.service';

/**
 * Add / edit one business type: code, name, image and status. A new image is uploaded with
 * the record; without one the stored image stays. Read-only without the Edit access.
 */
@Component({
  selector: 'app-edit-business-type',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfInputComponent,
    PfSelectComponent,
    PfValidationMessageComponent,
  ],
  templateUrl: './edit-business-type.component.html',
  styleUrls: ['./edit-business-type.component.scss'],
})
export class EditBusinessTypeComponent implements OnInit {
  private readonly service = inject(BusinessTypeService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  /** The row to edit; null adds a new business type. */
  readonly record = input<BusinessTypeRow | null>(null);
  readonly canEdit = input<boolean>(false);

  /** Emits the success message once saved. */
  readonly saved = output<string>();
  readonly cancelled = output<void>();
  /** True while the save request runs (the host modal stays open meanwhile). */
  readonly savingChange = output<boolean>();

  protected readonly form = this.service.form();
  protected readonly statusOptions = STATUS_OPTIONS;
  protected readonly codeMaxLength = CODE_MAX_LENGTH;
  protected readonly nameMaxLength = NAME_MAX_LENGTH;
  protected readonly textErrors = { pattern: NO_BRACES_MESSAGE };
  protected readonly imageAccept = IMAGE_ACCEPT;
  protected readonly imageHint = IMAGE_HINT;

  protected readonly saving = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly imageFile = signal<File | null>(null);
  protected readonly imagePreview = signal<string | null>(null);
  protected readonly imageError = signal<string | null>(null);
  private readonly storedImageBroken = signal(false);

  /** New image preview first, otherwise the stored image of the record. */
  protected readonly imageSrc = computed(() => {
    const preview = this.imagePreview();
    if (preview) {
      return preview;
    }
    const stored = this.record()?.imageUrl ?? null;
    return stored && !this.storedImageBroken() ? stored : null;
  });

  private readonly fileInput = viewChild<ElementRef<HTMLInputElement>>('fileInput');

  constructor() {
    effect(() => {
      if (!this.canEdit() || this.saving()) {
        this.form.disable({ emitEvent: false });
      } else {
        this.form.enable({ emitEvent: false });
      }
    });
  }

  ngOnInit(): void {
    const row = this.record();
    this.form.reset(
      businessTypeFormValue(
        row ? { _id: row._id, code: row.code, name: row.name, status: row.status } : null,
      ),
    );
  }

  protected chooseImage(): void {
    this.fileInput()?.nativeElement.click();
  }

  protected async onImageChange(event: Event): Promise<void> {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) {
      return;
    }
    const file = target.files?.[0] ?? null;
    target.value = '';
    if (!file) {
      return;
    }
    const error = this.service.validateImage(file);
    if (error) {
      this.imageError.set(error);
      return;
    }
    try {
      this.imagePreview.set(await this.service.preview(file));
      this.imageFile.set(file);
      this.imageError.set(null);
    } catch {
      this.imageError.set(BUSINESS_TYPE_MESSAGES.imageRead);
    }
  }

  protected onStoredImageError(): void {
    if (!this.imagePreview()) {
      this.storedImageBroken.set(true);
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
    this.saving.set(true);
    this.savingChange.emit(true);
    this.service
      .save(this.form.getRawValue(), this.imageFile(), this.record()?._id ?? null)
      .pipe(
        finalize(() => this.saving.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (response) => {
          this.savingChange.emit(false);
          this.saved.emit(response.message || BUSINESS_TYPE_MESSAGES.saved);
        },
        error: (error: unknown) => {
          this.savingChange.emit(false);
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.toaster.error(apiErrorMessage(error, BUSINESS_TYPE_MESSAGES.saveFailed));
        },
      });
  }

  protected cancel(): void {
    this.cancelled.emit();
  }
}
