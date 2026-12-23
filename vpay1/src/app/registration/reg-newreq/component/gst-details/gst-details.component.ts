import { Component, effect, input } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';

import { PfInputComponent } from '../../../../shared/components';
import { RegistrationDetail } from '../../reg-newreq.models';

export const GST_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const PAN_PATTERN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

/** GST Details tab: tax registration and PAN of the registration (read-only). */
@Component({
  selector: 'app-gst-details',
  standalone: true,
  imports: [ReactiveFormsModule, PfInputComponent],
  templateUrl: './gst-details.component.html',
  styleUrls: ['./gst-details.component.scss'],
})
export class GstDetailsComponent {
  readonly registrationData = input<RegistrationDetail | null>(null);

  protected readonly gstMessages = { pattern: 'Please enter a valid GST number (e.g., 22AAAAA0000A1Z5)' };
  protected readonly panMessages = { pattern: 'Please enter a valid PAN card number (e.g., AAAAA0000A)' };

  protected readonly form = new FormGroup({
    gst_number: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(GST_PATTERN)],
    }),
    pan_card_holder: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    pan_card: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(PAN_PATTERN)],
    }),
  });

  constructor() {
    effect(() => {
      const data = this.registrationData();
      this.form.reset({
        gst_number: data?.gst_number ?? '',
        pan_card_holder: data?.pan_card_holder ?? '',
        pan_card: data?.pan_card ?? '',
      });
    });
  }

  /** Upper case, letters and digits only, at most `maxLength` characters. */
  protected normalize(control: 'gst_number' | 'pan_card', value: unknown, maxLength: number): void {
    const raw = typeof value === 'string' ? value : '';
    const formatted = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, maxLength);
    if (formatted !== raw) {
      this.form.controls[control].setValue(formatted, { emitEvent: false });
    }
  }
}
