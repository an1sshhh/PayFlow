import { Component, DestroyRef, OnInit, computed, effect, inject, input, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormArray, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { finalize } from 'rxjs';

import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfCheckboxComponent,
  PfEmptyStateComponent,
  PfInputComponent,
  PfSelectComponent,
  PfSpinnerComponent,
  PfTextAreaComponent,
} from '../../shared/components';
import { ToasterService } from '../../shared/services/toaster.service';
import { apiErrorMessage, isApiPending, revealErrors } from '../../shared/utils';
import { BusinessType, KycDocument } from '../kyc-configuration.models';
import {
  KYC_DOCUMENT_TYPE_OPTIONS,
  KYC_MESSAGES,
  KycConfigurationService,
  KycDocumentForm,
  NO_BRACES_MESSAGE,
  buildSaveBody,
  businessTypeOptions,
  createDocumentForm,
  kycFormProblem,
} from '../kyc-configuration.service';

/** Id of the rule form, so the modal footer's Save button can submit it. */
export const KYC_RULE_FORM_ID = 'kyc-rule-form';

/**
 * Add / edit one KYC rule: a business type and its documents. "Add New" appends a document
 * row (type, name, description, mandatory). Read-only without the Edit access. The Cancel / Save
 * buttons live in the parent modal's footer; it reads `loading` and `saving` from here.
 */
@Component({
  selector: 'app-add-kyc-config',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfCheckboxComponent,
    PfEmptyStateComponent,
    PfInputComponent,
    PfSelectComponent,
    PfSpinnerComponent,
    PfTextAreaComponent,
  ],
  templateUrl: './add-kyc-config.component.html',
  styleUrls: ['./add-kyc-config.component.scss'],
})
export class AddKycConfigComponent implements OnInit {
  private readonly service = inject(KycConfigurationService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  /** The rule to edit; null adds a new one. */
  readonly ruleId = input<string | null>(null);
  readonly canEdit = input<boolean>(false);
  readonly businessTypes = input<BusinessType[]>([]);
  readonly businessTypesLoading = input<boolean>(false);

  /** Emits the success message once the rule is saved. */
  readonly saved = output<string>();
  readonly cancelled = output<void>();

  protected readonly documentTypeOptions = KYC_DOCUMENT_TYPE_OPTIONS;
  protected readonly nameErrors = { pattern: NO_BRACES_MESSAGE };

  protected readonly formId = KYC_RULE_FORM_ID;
  readonly loading = signal(false);
  readonly saving = signal(false);
  protected readonly apiPending = signal(false);
  private readonly loadedBusinessType = signal('');

  protected readonly typeOptions = computed(() =>
    businessTypeOptions(this.businessTypes(), this.loadedBusinessType()),
  );

  protected readonly form = new FormGroup({
    businessType: new FormControl<string | null>(null, Validators.required),
    documents: new FormArray<KycDocumentForm>([]),
  });

  protected get documents(): FormArray<KycDocumentForm> {
    return this.form.controls.documents;
  }

  constructor() {
    effect(() => {
      const locked = !this.canEdit() || this.loading() || this.saving();
      if (locked) {
        this.form.disable({ emitEvent: false });
      } else {
        this.form.enable({ emitEvent: false });
      }
    });
  }

  ngOnInit(): void {
    const id = this.ruleId();
    if (id) {
      this.load(id);
    }
  }

  protected addDocument(): void {
    const row = createDocumentForm();
    if (!this.canEdit()) {
      row.disable({ emitEvent: false });
    }
    this.documents.push(row);
  }

  protected removeDocument(index: number): void {
    this.documents.removeAt(index);
  }

  protected save(): void {
    if (!this.canEdit() || this.saving()) {
      return;
    }
    const value = this.form.getRawValue();
    const documents: KycDocument[] = value.documents.map((doc) => ({
      documenttype: doc.documenttype ?? '',
      selection_type: doc.selection_type,
      documentname: doc.documentname,
      description: doc.description,
      mandatory: doc.mandatory,
    }));
    const problem = kycFormProblem(value.businessType, documents);
    if (problem) {
      revealErrors(this.form);
      this.toaster.error(problem);
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    const id = this.ruleId();
    this.saving.set(true);
    this.service
      .save(buildSaveBody(id, value.businessType ?? '', documents))
      .pipe(
        finalize(() => this.saving.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => this.saved.emit(id ? KYC_MESSAGES.updated : KYC_MESSAGES.created),
        error: (error: unknown) => this.handleError(error, KYC_MESSAGES.saveFailed),
      });
  }

  private load(id: string): void {
    this.loading.set(true);
    this.service
      .getRule(id)
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (detail) => {
          this.apiPending.set(false);
          this.loadedBusinessType.set(detail.businessTypeId);
          this.documents.clear({ emitEvent: false });
          for (const document of detail.documents) {
            this.documents.push(createDocumentForm(document), { emitEvent: false });
          }
          this.form.controls.businessType.setValue(detail.businessTypeId || null);
          if (!this.canEdit()) {
            this.form.disable({ emitEvent: false });
          }
        },
        error: (error: unknown) => this.handleError(error),
      });
  }

  private handleError(error: unknown, fallback?: string): void {
    if (isApiPending(error)) {
      this.apiPending.set(true);
      return;
    }
    this.toaster.error(apiErrorMessage(error, fallback));
  }
}
