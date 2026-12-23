import { Component, inject, input, output } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';

import {
  PfButtonComponent,
  PfEmptyStateComponent,
  PfFieldGroupComponent,
  PfInputComponent,
  PfNotificationBannerComponent,
  PfSelectComponent,
  PfSpinnerComponent,
} from '../../../shared/components';
import { SelectOption } from '../../../shared/models';
import { DialogService } from '../../../shared/services';
import {
  AcquirerProfileForm,
  AcquirerStatusMappingGroup,
  createStatusMappingGroup,
  duplicateAqcodes,
} from '../edit-acquirer/acquirer-profile-form';

/**
 * "Status Coding Mapping" tab: maps each of the acquirer's status codes to a PayFlow status
 * code (`gateways/:code/status-mapping`). Picking an integration type in Basic Information
 * pre-fills the rows with the acquirer's own codes. Both codes are mandatory; the acquirer
 * code is unique. Rows the API refused show its message under the field.
 */
@Component({
  selector: 'app-status-coding-mapping',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfEmptyStateComponent,
    PfFieldGroupComponent,
    PfInputComponent,
    PfNotificationBannerComponent,
    PfSelectComponent,
    PfSpinnerComponent,
  ],
  templateUrl: './status-coding-mapping.component.html',
  styleUrls: ['./status-coding-mapping.component.scss'],
})
export class StatusCodingMappingComponent {
  private readonly dialog = inject(DialogService);

  readonly profile = input.required<AcquirerProfileForm>();
  readonly statusCodeOptions = input<SelectOption<string>[]>([]);
  readonly canWrite = input<boolean>(false);
  readonly loading = input<boolean>(false);
  /** Why the mapping, its status codes or the pre-fill could not be loaded. */
  readonly error = input<string | null>(null);
  /** Loads the tab's data again. */
  readonly retry = output<void>();

  protected readonly descMessages = { pattern: 'The characters { } [ ] are not allowed' };

  protected rows(): AcquirerStatusMappingGroup[] {
    return this.profile().controls.statusMapping.controls;
  }

  /** Rows can be added once the saved mapping was read (the array is enabled). */
  protected canAdd(): boolean {
    return this.canWrite() && !this.loading() && this.profile().controls.statusMapping.enabled;
  }

  protected addStatus(): void {
    const array = this.profile().controls.statusMapping;
    array.push(createStatusMappingGroup());
    array.markAsDirty();
  }

  protected async remove(index: number): Promise<void> {
    const confirmed = await this.dialog.confirm({
      title: 'Delete status code mapping',
      message:
        'Are you sure you want to delete this status code mapping? This action cannot be undone.',
      confirmLabel: 'Delete',
      cancelLabel: 'Cancel',
      tone: 'warning',
    });
    if (!confirmed) {
      return;
    }
    const array = this.profile().controls.statusMapping;
    array.removeAt(index);
    array.markAsDirty();
  }

  /** Message under the acquirer status code: the API's, mandatory, then unique. */
  protected aqcodeError(group: AcquirerStatusMappingGroup): string {
    const control = group.controls.aqcode;
    const server: unknown = control.errors?.['server'];
    if (typeof server === 'string') {
      return server;
    }
    if (!control.touched && !control.dirty) {
      return '';
    }
    const code = control.value.trim().toLowerCase();
    if (!code) {
      return 'Acquirer Status Code is mandatory';
    }
    const duplicates = duplicateAqcodes(this.profile().controls.statusMapping.getRawValue());
    return duplicates.has(code) ? 'Duplicate Acquirer Status Code. Each code must be unique.' : '';
  }
}
