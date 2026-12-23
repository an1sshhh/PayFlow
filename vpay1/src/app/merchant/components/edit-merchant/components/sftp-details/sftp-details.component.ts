import { Component, signal } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { Observable, map } from 'rxjs';

import {
  PfApiPendingBannerComponent,
  PfCardComponent,
  PfSpinnerComponent,
} from '../../../../../shared/components';
import {
  ConfigField,
  ConfigFormGroup,
  allFields,
  buildConfigGroup,
  configValues,
  patchConfigGroup,
} from '../../../../merchant-config.models';
import { asArray, asRecord, readString } from '../../../../merchant.utils';
import { ConfigFieldsComponent } from '../../../config-fields/config-fields.component';
import { ConfigTabBase } from '../../../config-fields/config-tab.base';
import { EmailListComponent } from '../../../email-list/email-list.component';
import { SFTP_SECTIONS } from './sftp-details.models';

/** SFTP DETAILS tab: where and how the merchant's reports are delivered. */
@Component({
  selector: 'app-sftp-details',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    ConfigFieldsComponent,
    EmailListComponent,
    PfApiPendingBannerComponent,
    PfCardComponent,
    PfSpinnerComponent,
  ],
  templateUrl: './sftp-details.component.html',
  styleUrls: ['./sftp-details.component.scss'],
})
export class SftpDetailsComponent extends ConfigTabBase {
  protected readonly sections = SFTP_SECTIONS;
  private readonly fields = allFields(SFTP_SECTIONS);
  protected readonly form: ConfigFormGroup = buildConfigGroup(this.fields);
  protected readonly savedMessage = 'SFTP details saved successfully.';
  protected readonly refundRecipients = signal<string[]>([]);

  protected override configGroup(): ConfigFormGroup {
    return this.form;
  }

  protected override configFields(): readonly ConfigField[] {
    return this.fields;
  }

  protected loadDoc(id: string): Observable<Record<string, unknown>> {
    return this.config
      .findMerchantFields(id, ['sftp_config'])
      .pipe(map((doc) => asRecord(doc['sftp_config'])));
  }

  protected applyDoc(doc: Record<string, unknown>): void {
    patchConfigGroup(this.form, this.fields, doc);
    this.refundRecipients.set(
      asArray(doc['refund_report_recipients'])
        .map((item) => readString(asRecord(item), 'email'))
        .filter((email) => !!email),
    );
  }

  protected override validate(): string | null {
    const value = this.form.getRawValue();
    for (const prefix of ['sftp_primary', 'sftp_secondary']) {
      if (value[`${prefix}__enabled`] === true) {
        const missing = ['host', 'username', 'remote_path'].some(
          (key) => !String(value[`${prefix}__${key}`] ?? '').trim(),
        );
        if (missing) {
          return `Host, username and remote path are required for the ${prefix === 'sftp_primary' ? 'primary' : 'secondary'} SFTP.`;
        }
      }
    }
    if (value['pgp_encryption__enabled'] === true && !String(value['pgp_encryption__public_key']).trim()) {
      return 'The PGP public key is required when PGP encryption is on.';
    }
    return null;
  }

  protected saveDoc(id: string): Observable<unknown> {
    const sftpConfig = configValues(this.form, this.fields);
    sftpConfig['refund_report_recipients'] = this.refundRecipients().map((email, index) => ({
      id: index + 1,
      email,
    }));
    return this.config.saveMerchant(id, { sftp_config: sftpConfig });
  }
}
