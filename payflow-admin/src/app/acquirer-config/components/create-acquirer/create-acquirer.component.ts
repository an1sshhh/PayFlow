import { Component, DestroyRef, inject, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { finalize } from 'rxjs/operators';
import {
  PfButtonComponent,
  PfInputComponent,
  PfModalComponent,
  PfNotificationBannerComponent,
} from '../../../shared/components';
import { Gateway } from '../../../shared/models';
import { ApiService, ToasterService } from '../../../shared/services';
import { applyServerIssues } from '../../../shared/utils';
import { AcquirerConfigService } from '../../acquirer-config.service';

/** The API's gateway code rule; capitals are accepted here and sent in lower case. */
const CODE_PATTERN = /^[A-Za-z][A-Za-z0-9_]{1,39}$/;

/**
 * Create acquirer: a credentials-only acquirer (`POST /gateways`). It gets a code, a name and an
 * optional description; its credential fields are added afterwards in Credential fields. It stores
 * merchants' credentials and cannot process payments until its integration is written in the API.
 */
@Component({
  selector: 'app-create-acquirer',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfInputComponent,
    PfModalComponent,
    PfNotificationBannerComponent,
  ],
  templateUrl: './create-acquirer.component.html',
  styleUrls: ['./create-acquirer.component.scss'],
})
export class CreateAcquirerComponent {
  readonly closed = output<void>();
  readonly created = output<Gateway>();
  private readonly service = inject(AcquirerConfigService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly saving = signal(false);
  protected readonly error = signal('');
  protected readonly form = new FormGroup({
    code: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(CODE_PATTERN)],
    }),
    name: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(/\S/), Validators.maxLength(80)],
    }),
    description: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(300)],
    }),
  });

  protected save(): void {
    if (this.saving()) return;
    // Surrounding blanks are not part of the code: validate what is sent.
    this.form.controls.code.setValue(this.form.controls.code.value.trim());
    this.form.markAllAsTouched();
    if (this.form.invalid) return;
    const value = this.form.getRawValue();
    this.saving.set(true);
    this.error.set('');
    this.service
      .create(this.service.buildCreate(value))
      .pipe(
        finalize(() => this.saving.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (response) => {
          this.toaster.success('Acquirer created. Add its credential fields.');
          this.created.emit(response.data);
        },
        error: (error: unknown) => {
          const apiError = ApiService.toApiError(error);
          const unmatched = applyServerIssues(this.form, apiError.issues);
          // Issues placed on their fields need no banner; anything else (409, 403 ...) does.
          const onFields = (apiError.issues?.length ?? 0) > 0 && unmatched.length === 0;
          this.error.set(onFields ? '' : apiError.message);
        },
      });
  }
}
