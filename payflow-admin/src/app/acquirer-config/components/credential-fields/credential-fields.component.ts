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
    key: new FormControl(
      { value: field?.key ?? '', disabled: field?.key === 'apiBaseUrl' },
      {
        nonNullable: true,
        validators: [Validators.pattern(/^[A-Za-z][A-Za-z0-9_]{0,39}$/)],
      },
    ),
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
  protected readonly builtIn = signal<GatewayCredentialField[]>([]);
  protected readonly fields = new FormArray<ReturnType<typeof fieldGroup>>([]);

  ngOnInit(): void {
    this.load();
  }

  protected load(): void {
    this.loading.set(true);
    this.error.set('');
    this.service
      .integrations()
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (items) => {
          const fields = items.find((item) => item.code === this.code())?.credentialFields ?? [];
          this.builtIn.set(fields.filter((field) => !field.custom));
          this.fields.clear();
          for (const field of fields.filter((field) => field.custom))
            this.fields.push(fieldGroup(field));
          if (!this.builtIn().length)
            this.error.set('This integration does not support merchant credentials.');
        },
        error: (error: unknown) => this.error.set(apiErrorMessage(error)),
      });
  }

  protected hasBaseUrl(): boolean {
    return this.fields.controls.some((group) => group.controls.key.disabled);
  }

  protected add(baseUrl = false): void {
    this.fields.push(
      fieldGroup(
        baseUrl
          ? {
              key: 'apiBaseUrl',
              label: 'Payment API endpoint',
              required: false,
              secret: false,
              help: 'Choose an approved API endpoint or leave blank to use the server default.',
            }
          : undefined,
      ),
    );
    this.error.set('');
  }

  protected save(): void {
    if (this.saving() || this.loading() || !this.builtIn().length) return;
    this.fields.markAllAsTouched();
    if (
      this.fields.controls.some(
        (group) =>
          group.controls.key.enabled && group.controls.key.value.toLowerCase() === 'apibaseurl',
      )
    ) {
      this.error.set(
        'Leave the key blank to generate it. apiBaseUrl is reserved for the payment endpoint.',
      );
      return;
    }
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
        ...this.builtIn().map((field) => field.key),
        ...values.map((field) => field.key),
      ].map((key) => key.toLowerCase()),
    );
    const extraCredentialFields = values.map((field) => ({
      ...field,
      key: field.key || generateKey(field.label, used),
      label: field.label.trim(),
      help: field.help.trim(),
    }));
    const keys = [...this.builtIn(), ...extraCredentialFields].map((field) =>
      field.key.toLowerCase(),
    );
    if (new Set(keys).size !== keys.length) {
      this.error.set('Each field needs a unique key, including the built-in fields.');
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
