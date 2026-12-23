import {
  DestroyRef,
  Directive,
  OnInit,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControlStatus, FormGroup } from '@angular/forms';
import { Observable, of } from 'rxjs';
import { catchError, finalize, map } from 'rxjs/operators';

import { Merchant } from '../../../shared/models';
import { ToasterService } from '../../../shared/services';
import { revealErrors } from '../../../shared/utils';
import { ConfigField, ConfigFormGroup, syncConfigVisibility } from '../../merchant-config.models';
import { MerchantConfigService } from '../../merchant-config.service';
import { MerchantTabSave } from '../../merchant.models';
import { plannedError } from '../../merchant.utils';

/**
 * Base of the merchant tabs whose document is saved by the edit page's footer through a
 * planned endpoint: loads on init, disables the form when read-only, and implements
 * MerchantTabSave (save never errors; it resolves null, the merchant itself is unchanged).
 */
@Directive()
export abstract class ConfigTabBase implements OnInit, MerchantTabSave {
  protected readonly config = inject(MerchantConfigService);
  protected readonly toaster = inject(ToasterService);
  protected readonly destroyRef = inject(DestroyRef);

  readonly merchant = input.required<Merchant>();
  readonly readOnly = input<boolean>(false);

  protected readonly loading = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly formStatus = signal<FormControlStatus>('VALID');
  readonly invalid = computed(() => this.formStatus() === 'INVALID');

  protected abstract readonly form: FormGroup;
  protected abstract readonly savedMessage: string;
  protected abstract loadDoc(id: string): Observable<Record<string, unknown>>;
  protected abstract applyDoc(doc: Record<string, unknown>): void;
  protected abstract saveDoc(id: string): Observable<unknown>;

  /** Extra checks before saving: an error message, or null. */
  protected validate(): string | null {
    return null;
  }

  /** The config group whose conditional fields are enabled only while shown. */
  protected configGroup(): ConfigFormGroup | null {
    return null;
  }

  protected configFields(): readonly ConfigField[] {
    return [];
  }

  /** Re-applies enabled / disabled state (read-only, conditional fields). */
  protected syncState(): void {
    if (this.readOnly()) {
      this.form.disable({ emitEvent: false });
    } else {
      this.form.enable({ emitEvent: false });
    }
    const group = this.configGroup();
    if (group) {
      syncConfigVisibility(group, this.configFields(), this.readOnly());
    }
    this.form.updateValueAndValidity({ emitEvent: false });
  }

  constructor() {
    effect(() => {
      this.readOnly();
      untracked(() => {
        this.syncState();
        this.formStatus.set(this.form.status);
      });
    });
  }

  ngOnInit(): void {
    this.form.statusChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((status) => this.formStatus.set(status));
    this.form.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      if (this.configGroup()) {
        this.syncState();
        this.formStatus.set(this.form.status);
      }
    });
    this.reload();
  }

  protected reload(): void {
    this.loading.set(true);
    this.loadDoc(this.merchant().id)
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (doc) => {
          this.apiPending.set(false);
          this.applyDoc(doc);
          this.syncState();
          this.formStatus.set(this.form.status);
        },
        error: (error: unknown) => plannedError(error, this.apiPending, this.toaster),
      });
  }

  save(): Observable<Merchant | null> {
    if (this.readOnly()) {
      return of(null);
    }
    const problem = this.validate();
    if (problem || this.form.invalid) {
      revealErrors(this.form);
      this.toaster.error(problem ?? 'Please fill in all required fields correctly.');
      return of(null);
    }
    return this.saveDoc(this.merchant().id).pipe(
      map(() => {
        this.apiPending.set(false);
        this.toaster.success(this.savedMessage);
        return null;
      }),
      catchError((error: unknown) => {
        plannedError(error, this.apiPending, this.toaster);
        return of(null);
      }),
    );
  }
}
