import { Component } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { Observable } from 'rxjs';

import {
  PfApiPendingBannerComponent,
  PfCardComponent,
  PfSpinnerComponent,
} from '../../../../../shared/components';
import {
  ConfigFormGroup,
  allFields,
  buildConfigGroup,
  configValues,
  patchConfigGroup,
} from '../../../../merchant-config.models';
import { ConfigFieldsComponent } from '../../../config-fields/config-fields.component';
import { ConfigTabBase } from '../../../config-fields/config-tab.base';
import { PGP_SECTIONS } from './pgp-decryption.models';

const MESSAGES: Record<string, string> = {
  sourceSftp: 'All Source SFTP fields are required',
  destinationSftp: 'All Destination SFTP fields are required',
  pgpDecryption: 'PGP private key is required',
};

/** PGP DECRYPTION tab: SFTP source and destination and the private key used to decrypt. */
@Component({
  selector: 'app-pgp-decryption',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    ConfigFieldsComponent,
    PfApiPendingBannerComponent,
    PfCardComponent,
    PfSpinnerComponent,
  ],
  templateUrl: './pgp-decryption.component.html',
  styleUrls: ['./pgp-decryption.component.scss'],
})
export class PgpDecryptionComponent extends ConfigTabBase {
  protected readonly sections = PGP_SECTIONS;
  private readonly fields = allFields(PGP_SECTIONS);
  protected readonly form: ConfigFormGroup = buildConfigGroup(this.fields);
  protected readonly savedMessage = 'PGP configuration saved successfully.';

  private endpoint(id: string): string {
    return `merchant/${encodeURIComponent(id)}/pgp-configuration`;
  }

  protected loadDoc(id: string): Observable<Record<string, unknown>> {
    return this.config.getDoc(this.endpoint(id));
  }

  protected applyDoc(doc: Record<string, unknown>): void {
    patchConfigGroup(this.form, this.fields, doc);
  }

  /** The first incomplete section, with the reference panel's message. */
  protected override validate(): string | null {
    for (const field of this.fields) {
      if (field.required && this.form.controls[field.key].invalid) {
        return MESSAGES[field.key.split('__')[0]] ?? 'Please fill in all required fields correctly.';
      }
    }
    return null;
  }

  protected saveDoc(id: string): Observable<unknown> {
    return this.config.put(this.endpoint(id), configValues(this.form, this.fields));
  }
}
