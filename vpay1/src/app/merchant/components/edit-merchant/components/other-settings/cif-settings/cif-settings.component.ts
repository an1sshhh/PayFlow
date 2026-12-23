import { Component, computed, effect, input, signal, untracked } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';

import {
  PfButtonComponent,
  PfCardComponent,
  PfCheckboxComponent,
  PfInputComponent,
  PfSearchBarComponent,
  PfSelectComponent,
  PfSwitchComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
  PfTextAreaComponent,
} from '../../../../../../shared/components';
import { asRecord, parseJsonObject, readBool, readString, splitList } from '../../../../../merchant.utils';
import {
  CIF_ACCESS_OPTIONS,
  CIF_APIS,
  CIF_PATTERN,
  CifAccessMode,
  CifApiKey,
  CifCustomer,
} from './cif-settings.models';

interface CifRow extends CifCustomer {
  id: string;
}

type ApiGroup = FormGroup<{
  url: FormControl<string>;
  org_id: FormControl<string>;
  src_app: FormControl<string>;
  channel: FormControl<string>;
}>;

function apiGroup(): ApiGroup {
  return new FormGroup({
    url: new FormControl('', { nonNullable: true }),
    org_id: new FormControl('', { nonNullable: true }),
    src_app: new FormControl('', { nonNullable: true }),
    channel: new FormControl('', { nonNullable: true }),
  });
}

/**
 * CIF tab: which customers (CIFs) get the loyalty-funded CIF checkout, card scan, and the loyalty
 * API, key and merchant settings it uses (`cif_loyalty_config`). Saved with the other settings.
 */
@Component({
  selector: 'app-cif-settings',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfCardComponent,
    PfCheckboxComponent,
    PfInputComponent,
    PfSearchBarComponent,
    PfSelectComponent,
    PfSwitchComponent,
    PfTableCellDirective,
    PfTableComponent,
    PfTextAreaComponent,
  ],
  templateUrl: './cif-settings.component.html',
  styleUrls: ['./cif-settings.component.scss'],
})
export class CifSettingsComponent {
  readonly readOnly = input<boolean>(false);

  protected readonly accessOptions = CIF_ACCESS_OPTIONS;
  protected readonly apis = CIF_APIS;

  protected readonly form = new FormGroup({
    access: new FormControl<CifAccessMode>('off', { nonNullable: true }),
    cardScan: new FormControl(false, { nonNullable: true }),
    apis: new FormGroup({
      balance_inquiry: apiGroup(),
      customer_reward_inquiry: apiGroup(),
      points_redemption: apiGroup(),
      redemption_void: apiGroup(),
    }),
    publicKey: new FormControl('', { nonNullable: true }),
    privateKey: new FormControl('', { nonNullable: true }),
    merchantId: new FormControl('', { nonNullable: true }),
    terminalId: new FormControl('', { nonNullable: true }),
    advanced: new FormControl('', { nonNullable: true }),
  });

  protected readonly newCifs = new FormControl('', { nonNullable: true });
  protected readonly search = new FormControl('', { nonNullable: true });
  protected readonly query = signal('');
  protected readonly notice = signal('');
  protected readonly customers = signal<CifCustomer[]>([]);
  /** A private key is saved: it is not shown again, only replaced. */
  protected readonly privateKeySaved = signal(false);
  protected readonly replacingKey = signal(false);
  protected readonly advancedError = signal('');

  /** Keys of the stored config the form does not cover (kept on save). */
  private extra: Record<string, unknown> = {};

  protected readonly rows = computed<CifRow[]>(() => {
    const query = this.query().trim().toLowerCase();
    return this.customers()
      .filter((entry) => !query || entry.cif.toLowerCase().includes(query))
      .map((entry) => ({ ...entry, id: entry.cif }));
  });
  protected readonly scanOnCount = computed(() => this.customers().filter((entry) => entry.card_scan).length);
  protected readonly columns: PfTableColumn<CifRow>[] = [
    { key: 'cif', label: 'CIF', mono: true, copyable: true },
    { key: 'card_scan', label: 'Card scan' },
    { key: 'actions', label: '', type: 'action', align: 'right' },
  ];
  protected readonly actions = computed<PfTableAction<CifRow>[]>(() =>
    this.readOnly() ? [] : [{ id: 'remove', label: 'Remove', icon: 'trash', tone: 'warning' }],
  );

  constructor() {
    effect(() => {
      const readOnly = this.readOnly();
      untracked(() => {
        for (const control of [this.form, this.newCifs]) {
          if (readOnly) {
            control.disable({ emitEvent: false });
          } else {
            control.enable({ emitEvent: false });
          }
        }
      });
    });
  }

  /** Fills the form from the merchant document. */
  apply(doc: Record<string, unknown>): void {
    const config = asRecord(doc['cif_loyalty_config']);
    const keys = asRecord(config['keys']);
    const apis = asRecord(config);
    this.extra = { ...config };
    for (const key of [...CIF_APIS.map((api) => api.key), 'keys', 'merchant_id', 'terminal_id']) {
      delete this.extra[key];
    }
    const apiValues = {} as Record<CifApiKey, { url: string; org_id: string; src_app: string; channel: string }>;
    for (const api of CIF_APIS) {
      const entry = asRecord(apis[api.key]);
      const headers = asRecord(entry['headers']);
      apiValues[api.key] = {
        url: readString(entry, 'url'),
        org_id: readString(headers, 'org_id'),
        src_app: readString(headers, 'src_app'),
        channel: readString(headers, 'channel'),
      };
    }
    const privateKey = readString(keys, 'merchant_private_key');
    this.privateKeySaved.set(!!privateKey);
    this.replacingKey.set(false);
    this.form.reset({
      access: readBool(doc, 'allow_cif_for_all') ? 'all' : readBool(doc, 'allow_cif_for_cust') ? 'selected' : 'off',
      cardScan: readBool(doc, 'enable_cif_card_scan'),
      apis: apiValues,
      publicKey: readString(keys, 'provider_public_key'),
      privateKey: '',
      merchantId: readString(config, 'merchant_id'),
      terminalId: readString(config, 'terminal_id'),
      advanced: Object.keys(this.extra).length ? JSON.stringify(this.extra, null, 2) : '',
    });
    this.storedPrivateKey = privateKey;
    const list = Array.isArray(doc['cif_customers']) ? doc['cif_customers'] : [];
    const seen = new Set<string>();
    this.customers.set(
      list
        .map((item) => asRecord(item))
        .map((item) => ({ cif: readString(item, 'cif').trim(), card_scan: readBool(item, 'card_scan') }))
        .filter((item) => item.cif && !seen.has(item.cif) && !!seen.add(item.cif)),
    );
  }

  private storedPrivateKey = '';

  /** An error message, or null when the CIF settings can be saved. */
  validate(): string | null {
    const value = this.form.getRawValue();
    if (value.access === 'selected' && !this.customers().length) {
      return 'Add at least one CIF, or choose another access option.';
    }
    if (value.advanced.trim() && !parseJsonObject(value.advanced)) {
      return 'Advanced settings must be a valid JSON object.';
    }
    for (const api of CIF_APIS) {
      const entry = value.apis[api.key];
      if (entry.url.trim() && !/^https:\/\/\S+$/i.test(entry.url.trim())) {
        return `${api.label}: the URL must start with https://.`;
      }
      if (entry.url.trim() && (!entry.org_id.trim() || !entry.src_app.trim())) {
        return `${api.label}: Org ID and source app are required.`;
      }
    }
    return null;
  }

  /** The keys of the merchant document the CIF tab saves. */
  values(): Record<string, unknown> {
    const value = this.form.getRawValue();
    const config: Record<string, unknown> = { ...(parseJsonObject(value.advanced) ?? {}) };
    for (const api of CIF_APIS) {
      const entry = value.apis[api.key];
      if (entry.url.trim() || entry.org_id.trim() || entry.src_app.trim() || entry.channel.trim()) {
        config[api.key] = {
          url: entry.url.trim(),
          headers: { org_id: entry.org_id.trim(), src_app: entry.src_app.trim(), channel: entry.channel.trim() },
        };
      }
    }
    const privateKey = this.replacingKey() || !this.privateKeySaved() ? value.privateKey.trim() : this.storedPrivateKey;
    if (value.publicKey.trim() || privateKey) {
      config['keys'] = { provider_public_key: value.publicKey.trim(), merchant_private_key: privateKey };
    }
    if (value.merchantId.trim()) {
      config['merchant_id'] = value.merchantId.trim();
    }
    if (value.terminalId.trim()) {
      config['terminal_id'] = value.terminalId.trim();
    }
    return {
      allow_cif_for_all: value.access === 'all',
      allow_cif_for_cust: value.access === 'selected',
      enable_cif_card_scan: value.cardScan,
      cif_customers: this.customers(),
      cif_loyalty_config: Object.keys(config).length ? config : null,
    };
  }

  protected statusLine(): string {
    const count = this.customers().length;
    switch (this.form.controls.access.value) {
      case 'all':
        return 'On for every customer of this merchant';
      case 'selected':
        return count
          ? `On for ${count} selected customer${count > 1 ? 's' : ''}`
          : 'On for selected customers, but the list is empty';
      default:
        return 'Off. Every customer uses the standard checkout';
    }
  }

  protected addCifs(): void {
    const entries = splitList(this.newCifs.value);
    const invalid = entries.filter((cif) => !CIF_PATTERN.test(cif));
    const existing = new Set(this.customers().map((entry) => entry.cif));
    const added = entries.filter((cif) => CIF_PATTERN.test(cif) && !existing.has(cif));
    this.customers.set([...this.customers(), ...added.map((cif) => ({ cif, card_scan: false }))]);
    this.newCifs.reset('');
    const skipped = entries.length - added.length - invalid.length;
    this.notice.set(
      [
        `${added.length} CIF(s) added.`,
        skipped ? `${skipped} already in the list.` : '',
        invalid.length ? `${invalid.length} not valid (letters, digits and "-", up to 32).` : '',
      ]
        .filter(Boolean)
        .join(' '),
    );
  }

  protected toggleScan(cif: string, on: boolean): void {
    this.customers.set(this.customers().map((entry) => (entry.cif === cif ? { ...entry, card_scan: on } : entry)));
  }

  protected onAction(event: PfTableActionEvent<CifRow>): void {
    if (event.action === 'remove') {
      this.customers.set(this.customers().filter((entry) => entry.cif !== event.row.cif));
    }
  }

  protected clearAll(): void {
    this.customers.set([]);
    this.notice.set('The list is empty. Save to keep the change.');
  }

  protected copyHeadersToAll(): void {
    const source = this.form.controls.apis.controls.balance_inquiry.getRawValue();
    for (const api of CIF_APIS.slice(1)) {
      this.form.controls.apis.controls[api.key].patchValue({
        org_id: source.org_id,
        src_app: source.src_app,
        channel: source.channel,
      });
    }
  }

  protected replaceKey(): void {
    this.replacingKey.set(true);
    this.form.controls.privateKey.setValue('');
  }

  protected checkAdvanced(): void {
    const text = this.form.controls.advanced.value;
    this.advancedError.set(text.trim() && !parseJsonObject(text) ? 'Enter a valid JSON object.' : '');
  }
}
