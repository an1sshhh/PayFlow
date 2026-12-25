import { Component, DestroyRef, OnInit, inject, input, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormArray, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { finalize } from 'rxjs/operators';
import {
  PfButtonComponent,
  PfCheckboxComponent,
  PfInputComponent,
  PfModalComponent,
  PfNotificationBannerComponent,
  PfSpinnerComponent,
} from '../../../shared/components';
import { GatewayCredentialField } from '../../../shared/models';
import { ToasterService } from '../../../shared/services';
import { apiErrorMessage } from '../../../shared/utils';
import { AcquirerConfigService } from '../../acquirer-config.service';

function generateKey(label: string, used: Set<string>): string {
  const words = label.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const stem = words.map((word, i) => (i ? word[0].toUpperCase() + word.slice(1) : word)).join('');
  const base = (/^[a-z]/.test(stem) ? stem : 'field' + stem).slice(0, 38);
  let key = base;
  for (let i = 2; used.has(key.toLowerCase()); i++) key = base + i;
  used.add(key.toLowerCase());
  return key;
}

function fieldGroup(field?: GatewayCredentialField) {
  return new FormGroup({
    key: new FormControl(field?.key ?? '', {
      nonNullable: true,
      validators: [Validators.pattern(/^[A-Za-z][A-Za-z0-9_]{0,39}$/)],
    }),
    label: new FormControl(field?.label ?? '', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(/\S/), Validators.maxLength(60)],
    }),
    help: new FormControl(field?.help ?? '', {
      nonNullable: true,
      validators: [Validators.maxLength(200)],
    }),
    secret: new FormControl(field?.secret ?? true, { nonNullable: true }),
    required: new FormControl(field?.required ?? false, { nonNullable: true }),
  });
}

@Component({
  selector: 'app-credential-fields',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfCheckboxComponent,
    PfInputComponent,
    PfModalComponent,
    PfNotificationBannerComponent,
    PfSpinnerComponent,
  ],
  templateUrl: './credential-fields.component.html',
  styleUrls: ['./credential-fields.component.scss'],
})
export class CredentialFieldsComponent implements OnInit {
  readonly code = input.required<string>();
  readonly name = input.required<string>();
  readonly closed = output<void>();
  readonly saved = output<void>();
  private readonly service = inject(AcquirerConfigService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly loading = signal(false);
  protected readonly saving = signal(false);
  protected readonly error = signal('');
  protected readonly supported = signal(false);
  protected readonly fields = new FormArray<ReturnType<typeof fieldGroup>>([]);

  ngOnInit(): void {
    this.load();
  }

  protected load(): void {
    this.loading.set(true);
    this.supported.set(false);
    this.error.set('');
    this.service
      .integrations()
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (items) => {
          const integration = items.find((item) => item.code === this.code());
          this.fields.clear();
          if (!integration?.usesMerchantCredentials) {
            this.error.set('This integration does not support merchant credentials.');
            return;
          }
          this.supported.set(true);
          for (const field of integration.credentialFields) this.fields.push(fieldGroup(field));
        },
        error: (error: unknown) => this.error.set(apiErrorMessage(error)),
      });
  }

  protected add(): void {
    this.fields.push(fieldGroup());
    this.error.set('');
  }

  protected save(): void {
    if (this.saving() || this.loading() || !this.supported()) return;
    this.fields.markAllAsTouched();
    if (this.fields.invalid) {
      this.error.set('Check the label and key of each field.');
      return;
    }
    const values = this.fields.getRawValue();
    const used = new Set(
      [
        ...Object.getOwnPropertyNames(Object.prototype),
        'prototype',
        'then',
        'toJSON',
        'apiBaseUrl',
        ...values.map((field) => field.key),
      ].map((key) => key.toLowerCase()),
    );
    const extraCredentialFields = values.map((field) => ({
      ...field,
      key: field.key || generateKey(field.label, used),
      label: field.label.trim(),
      help: field.help.trim(),
    }));
    if (extraCredentialFields.some((field) => field.key === 'apiBaseUrl' && field.secret)) {
      this.error.set('Clear Secret for the approved payment endpoint.');
      return;
    }
    const keys = extraCredentialFields.map((field) => field.key.toLowerCase());
    if (new Set(keys).size !== keys.length) {
      this.error.set('Each field needs a unique key.');
      return;
    }
    this.saving.set(true);
    this.error.set('');
    this.service
      .update(this.code(), { extraCredentialFields })
      .pipe(
        finalize(() => this.saving.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.toaster.success('Credential fields saved.');
          this.saved.emit();
          this.closed.emit();
        },
        error: (error: unknown) => this.error.set(apiErrorMessage(error)),
      });
  }
}
