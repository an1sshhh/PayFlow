import { Component, DestroyRef, effect, inject, input, model, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { finalize } from 'rxjs/operators';

import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfEmptyStateComponent,
  PfSpinnerComponent,
  PfValidationMessageComponent,
} from '../../../../shared/components';
import { ToasterService } from '../../../../shared/services';
import { MerchantConfigService } from '../../../merchant-config.service';
import { asArray, asRecord, plannedError, readString, validateImageFile } from '../../../merchant.utils';

/** A document the business category asks for. */
export interface RequiredDocument {
  id: string;
  name: string;
}

const DOCUMENT_MAX_BYTES = 5 * 1024 * 1024;
const DOCUMENT_TYPES: readonly string[] = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

/**
 * DOCUMENTS VERIFICATION: the documents of the chosen business category
 * (`merchant/merchant/documents_by_type`, planned). Files are kept here and uploaded once the
 * merchant exists.
 */
@Component({
  selector: 'app-merchant-documents',
  standalone: true,
  imports: [
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfEmptyStateComponent,
    PfSpinnerComponent,
    PfValidationMessageComponent,
  ],
  templateUrl: './merchant-documents.component.html',
  styleUrls: ['./merchant-documents.component.scss'],
})
export class MerchantDocumentsComponent {
  private readonly config = inject(MerchantConfigService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  /** Business category typed in PROFILE. */
  readonly category = input<string>('');
  /** Documents load only while this tab is shown. */
  readonly active = input<boolean>(false);
  /** Chosen files by document id. */
  readonly files = model<Partial<Record<string, File>>>({});

  protected readonly documents = signal<RequiredDocument[]>([]);
  protected readonly loading = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly errors = signal<Partial<Record<string, string>>>({});
  private loadedFor: string | null = null;

  constructor() {
    effect(() => {
      const category = this.category().trim();
      const active = this.active();
      untracked(() => {
        if (active && category && category !== this.loadedFor) {
          this.load(category);
        }
      });
    });
  }

  protected async onFile(document: RequiredDocument, event: Event): Promise<void> {
    const target = event.target as HTMLInputElement;
    const file = target.files?.[0] ?? null;
    target.value = '';
    if (!file) {
      return;
    }
    const error = await validateImageFile(file, DOCUMENT_MAX_BYTES, DOCUMENT_TYPES);
    this.errors.update((current) => ({ ...current, [document.id]: error ?? undefined }));
    if (!error) {
      this.files.update((current) => ({ ...current, [document.id]: file }));
    }
  }

  protected remove(document: RequiredDocument): void {
    this.files.update((current) => {
      const next = { ...current };
      delete next[document.id];
      return next;
    });
  }

  private load(category: string): void {
    this.loadedFor = category;
    this.loading.set(true);
    this.config
      .post<unknown>('merchant/merchant/documents_by_type', { cat_type: category })
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (response) => {
          this.apiPending.set(false);
          this.documents.set(
            asArray(asRecord(response.data)['document_data'])
              .map((item) => asRecord(item))
              .map((item) => ({
                id: readString(item, 'description', readString(item, '_id')),
                name: readString(item, 'documentname', 'Document'),
              }))
              .filter((item) => !!item.id),
          );
        },
        error: (error: unknown) => {
          this.documents.set([]);
          plannedError(error, this.apiPending, this.toaster);
        },
      });
  }
}
