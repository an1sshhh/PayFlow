import { GatewayIntegration, GatewayStatusMapping, StatusCodeOption } from '../shared/models';

/**
 * Reference-panel acquirer settings that PayFlow's gateway model does not carry yet: pay type,
 * integration type and base currency, downtime count, and (for a new acquirer) its services and
 * status mapping. PayFlow's own fields (name, status, priority, services,
 * currencies, fees, limits) stay on `PATCH gateways/:code`; these ride on the planned endpoints
 * below and the edit modal shows `<pf-api-pending-banner />` while the API does not serve them.
 *
 * The services of an existing acquirer (Basic Information switches, Services Mapping, MOP
 * Settings) are served by the API (CONTRACT 13.6) and are no longer part of the planned body:
 *
 *   GET  gateways/:code/services   switches, banks and wallets (active masters merged in)
 *   PUT  gateways/:code/services   partial per service (super admin)
 *
 *   GET  acquirer/acquirer/byid/:id   saved settings of one acquirer (id = gateway id)
 *   GET  acquirer/acquirer/byid       defaults for a new acquirer ({ config: services, ... })
 *   POST base/filter                  { model: 'acquirer', fields: ['code', 'type', 'pay_type', 'status'] } (list)
 *   GET  base/acqinfo                 integration types: { payin: { key: item }, payout: { ... } }
 *   POST base/list                    { model: 'currencies', fields: ['code', 'name'] } (Base Currency)
 *   POST base/create                  { model: 'acquirer', data: AcquirerProfile }
 *
 * The Status Coding Mapping tab is served by the API (CONTRACT 13.6, 13.19), on its own:
 *
 *   GET  gateways/:code/status-mapping   the saved mapping of an existing acquirer
 *   PUT  gateways/:code/status-mapping   replaces it (super admin)
 *   GET  status-codes/options            the Status Code select (active codes)
 *   GET  gateways/integrations           acquirer status codes per gateway (the pre-fill)
 *
 * Wire field names follow the reference API. Amounts are integer minor units; percentages are
 * basis points.
 */

export type AcquirerPayType = 'pay_in' | 'pay_out';

/**
 * Status of an acquirer as the reference panel stores it: Active (true), Suspended (false) or
 * InActive (null). Only Active routes payments (PayFlow `enabled`).
 */
export type AcquirerProfileStatus = 'active' | 'inactive' | 'suspended';

/**
 * Service keys of the reference model. PayFlow `card` maps to credit and debit cards; PayFlow
 * has no pay-out services (NEFT, IMPS, RTGS).
 */
export type AcquirerServiceKey = 'creditcards' | 'debitcards' | 'upis' | 'wallets' | 'banks';

/**
 * One wallet or bank of an acquirer. Only sent for a new acquirer: an existing one keeps them in
 * `gateways/:code/services`.
 */
export interface AcquirerMethodConfig {
  name?: string;
  selected?: boolean;
  mopcode?: string;
  mopdesc?: string;
}

/** `selected` is only sent for a new acquirer (see AcquirerMethodConfig). */
export interface AcquirerServiceConfig {
  selected?: boolean;
  methods?: Record<string, AcquirerMethodConfig>;
  /** Basis points. */
  percentfees?: number;
  /** Minor units. */
  fixedfees?: number;
}

export type AcquirerServices = Partial<Record<AcquirerServiceKey, AcquirerServiceConfig>>;

/** One row of the Status Coding Mapping tab, as the planned create body carries it. */
export interface AcquirerStatusMapping {
  /** PayFlow status code (from the Status Codes master). */
  code: string;
  /** The acquirer's own status code (required, unique per acquirer). */
  aqcode: string;
  trncode: string;
  desc: string;
}

/** Settings of one acquirer as the planned endpoint stores them. */
export interface AcquirerProfile {
  _id?: string;
  code: string;
  name: string;
  /** Integration type key (from `base/acqinfo`). */
  type: string;
  basecurrency: string;
  allowedcurrency: string[];
  maxDowntimeCount: number;
  services: AcquirerServices;
  /**
   * Only in the create body: an existing acquirer's mapping is saved with
   * `PUT gateways/:code/status-mapping`.
   */
  status_mapping?: AcquirerStatusMapping[];
  /** true = Active, false = Suspended, null = Inactive. */
  status: boolean | null;
  pay_type: AcquirerPayType;
}

/** `GET acquirer/acquirer/byid` without a saved record: the default services of a new acquirer. */
export interface AcquirerProfileDefaults {
  config: AcquirerServices;
  status?: boolean | null;
  pay_type?: AcquirerPayType;
  status_mapping?: AcquirerStatusMapping[];
}

export type AcquirerProfileResponse = Partial<AcquirerProfile> | AcquirerProfileDefaults;

/** One integration type of `base/acqinfo`. */
export interface AcquirerIntegrationItem {
  title?: string;
}

export interface AcquirerIntegrationInfo {
  payin: Record<string, AcquirerIntegrationItem>;
  payout: Record<string, AcquirerIntegrationItem>;
}

/** An integration type as the Basic Information select lists it. */
export interface AcquirerIntegrationOption {
  key: string;
  title: string;
}

export interface AcquirerListBody {
  model: 'currencies';
  fields: string[];
}

/** One currency of the Base Currency select (`base/list`, model `currencies`). */
export interface AcquirerCurrency {
  code: string;
  name: string;
}

/** What the list reads per acquirer code from `base/filter` (model `acquirer`). */
export interface AcquirerListExtras {
  type?: string;
  payType?: AcquirerPayType;
  /** true = Active, false = Suspended, null = InActive. */
  status?: boolean | null;
}

/** `POST base/filter` body of the reference list (Type column). */
export interface AcquirerFilterBody {
  model: 'acquirer';
  filters: Record<string, string | boolean | null>;
  sortby: string;
  page: number;
  pagesize: number;
  sortdirection: 1 | -1;
  search: string;
  fields: string[];
}

export interface AcquirerSaveBody {
  model: 'acquirer';
  data: AcquirerProfile;
}

/** Everything the extended tabs need, loaded together when the modal opens. */
export interface AcquirerProfileBundle {
  /** Saved settings (edit) or defaults (create); null when the API did not answer. */
  profile: AcquirerProfileResponse | null;
  payin: AcquirerIntegrationOption[];
  payout: AcquirerIntegrationOption[];
  /** Base Currency options; empty while the API lists none (the static list is used). */
  currencies: AcquirerCurrency[];
  /** True when one of the planned endpoints is not served yet. */
  pending: boolean;
  /** First other error, already safe to show. */
  error: string | null;
}

/**
 * What the Status Coding Mapping tab needs, loaded on its own (independent of the planned
 * profile endpoints). Each call fails on its own.
 */
export interface AcquirerMappingBundle {
  /** The saved mapping; null for a new acquirer or when the GET failed. */
  mapping: GatewayStatusMapping | null;
  /** True when the GET succeeded (or there is nothing to load), so the mapping may be saved. */
  mappingLoaded: boolean;
  /** Active platform status codes for the select. */
  statusCodes: StatusCodeOption[];
  /** Acquirer status codes per gateway, for the pre-fill. */
  integrations: GatewayIntegration[];
  /** First error, already safe to show. */
  error: string | null;
}

/** Mode of the Create / Edit / View Acquirer modal. */
export type AcquirerModalMode = 'create' | 'edit' | 'view';
