import { InjectionToken } from '@angular/core';
import { Place } from '../../places';
import type { OtherSettingsComponent } from './other-settings.component';

/** How a group reaches the one Other settings component: its record, options, errors and handlers. */
export const OTHER_SETTINGS = new InjectionToken<OtherSettingsComponent>('Other settings');

const FIELDS: Record<Place, string[]> = {
  'business/emails': ['email_trigger', 'allow_acq_mail'],
  'payments/checkout': [
    'prefix', 'template', 'is_random_customer', 'enable_seamless', 'session_timeout', 'dummyCardNo', 'showHeaders', 'request_headers',
    'response_headers', 'save_card_html', 'card_token_payment_html',
  ],
  'fees/refunds': [
    'allow_refund', 'allow_merchant_refund', 'merchant_hash', 'refund_fees', 'chargeback_fees', 'min_bank_transfer_amt', 'is_surcharge_on',
    'surcharge_percentfees', 'surcharge_fixedfees',
  ],
  'fees/settlement': ['settlement_cycle', 'setupcost', 'maintenance_cost', 'rolling_reserve', 'rolling_reserve_days'],
  'safety/lists': ['use_new_bin_config'],
  'developers/keys': [
    'payflow_public_rsa', 'payflow_private_rsa', 'client_public_rsa', 'client_private_rsa', 'aes_salt', 'hash_payload', 'hash_payload_prefix',
    'custom_report_hash_payload', 'custom_report_hash_payload_prefix', 'hash_secret', 'enable_hash_validation', 'enable_custom_report_hash',
    'hash_tokenization', 'hash_passkey', 'hash_direct', 'hash_card_tokenization_direct', 'enable_file_encryption', 'encryption_password',
  ],
  'developers/status': ['mask_status_response'],
  'developers/saved-cards': [
    'VacUrl', 'VacMerchId', 'VacKeyId', 'VacPrivateKey', 'VacPublicKey', 'APPLE_PAY_MERCHANT_ID', 'saveCardDetailsMinutes',
  ],
};

const PLACES = new Map(Object.entries(FIELDS).flatMap(([place, fields]) => fields.map(field => [field, place] as const)));

/** Where a setting is shown. Move a field to another group? Then move its name here as well. */
export const placeOfSetting = (path: string): Place => PLACES.get(path.replace(/^customer\./, '').split('.')[0]) ?? 'payments/checkout';
