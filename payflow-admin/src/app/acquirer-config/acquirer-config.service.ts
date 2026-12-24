import { Injectable, inject } from '@angular/core';
import { AbstractControl, ValidationErrors, ValidatorFn } from '@angular/forms';
import { Observable, catchError, forkJoin, map, of } from 'rxjs';

import { PfChartSeries } from '../shared/components';
import {
  ApiResponse,
  ApiValidationIssue,
  CURRENCY_OPTIONS,
  Currency,
  Gateway,
  GatewayDowntime,
  GatewayDowntimeListQuery,
  GatewayFee,
  GatewayHealthCheckResult,
  GatewayIntegration,
  GatewayMetrics,
  GatewayMetricsQuery,
  GatewayServiceMethod,
  GatewayServiceMethodInput,
  GatewayServicesResponse,
  PAYMENT_METHODS,
  GatewayStatusMapping,
  PaymentMethod,
  ReplaceGatewayStatusMappingRequest,
  SelectOption,
  StatusCodeOption,
  UpdateGatewayRequest,
  UpdateGatewayServicesRequest,
} from '../shared/models';
import { ApiService, toData } from '../shared/services';
import {
  apiErrorMessage,
  isApiPending,
  formatBps,
  formatDateTime,
  formatDisplayDateTime,
  formatMoney,
  fromMinorUnits,
  gatewayLabel,
  toMinorUnits,
} from '../shared/utils';
import {
  AcquirerCurrency,
  AcquirerFilterBody,
  AcquirerIntegrationInfo,
  AcquirerIntegrationItem,
  AcquirerIntegrationOption,
  AcquirerListBody,
  AcquirerListExtras,
  AcquirerMappingBundle,
  AcquirerMethodConfig,
  AcquirerModalMode,
  AcquirerPayType,
  AcquirerProfile,
  AcquirerProfileBundle,
  AcquirerProfileResponse,
  AcquirerProfileStatus,
  AcquirerSaveBody,
  AcquirerServiceConfig,
  AcquirerServices,
  AcquirerStatusMapping,
} from './acquirer-config.models';
import {
  AcquirerMethodGroup,
  AcquirerProfileForm,
  createMethodGroup,
  createStatusMappingGroup,
} from './components/edit-acquirer/acquirer-profile-form';

/**
 * Status of an acquirer as the list shows it: `enabled` true / false, and InActive when the
 * saved settings say so (reference panel: true / false / null).
 */
export type AcquirerStatus = 'ACTIVE' | 'SUSPENDED' | 'INACTIVE';

/** One row of the Acquirer Management list. */
export interface AcquirerRow {
  id: string;
  code: string;
  name: string;
  /** Supported currencies joined: "INR, USD". */
  baseCurrency: string;
  /** Pay-In unless the saved settings say Pay-Out. */
  payType: string;
  priority: number;
  status: AcquirerStatus;
}

/** Client-side filters of the list (the API returns every acquirer at once). */
export interface AcquirerFilters {
  status: AcquirerStatus | null;
  code: string;
  name: string;
}

/** Fee of one service as typed in the TDR tab. */
export interface AcquirerFeeFormValue {
  /** Percent with up to 2 decimals, e.g. "2.00". */
  percent: string;
  /** Major units, e.g. "3.00". */
  fixed: string;
}

/** Values of the Edit Acquirer form (amounts in major units as typed). */
export interface AcquirerFormValue {
  name: string;
  enabled: boolean;
  priority: number | null;
  services: Record<PaymentMethod, boolean>;
  currencies: Currency[];
  fees: Record<PaymentMethod, AcquirerFeeFormValue>;
  /** Major units. */
  minAmount: string;
  /** Major units. */
  maxAmount: string;
}

/** Chart data of the Performance tab. */
export interface AcquirerMetricsChart {
  categories: string[];
  volume: PfChartSeries[];
  latency: PfChartSeries[];
}

export const ACQUIRER_PAGE_SIZE = 10;

export const PAY_TYPE_PAY_IN = 'Pay-In';
export const PAY_TYPE_PAY_OUT = 'Pay-Out';

/** Where the API documents how a new acquirer is onboarded (in code, by the platform owner). */
export const ACQUIRER_ONBOARDING_DOC = 'docs/ACQUIRERS.md';

export const ACQUIRER_STATUS_OPTIONS: SelectOption<AcquirerStatus>[] = [
  { value: 'ACTIVE', label: 'Active' },
  { value: 'SUSPENDED', label: 'Suspended' },
  { value: 'INACTIVE', label: 'Inactive' },
];

/** Status select of the edit form: only Active sets `enabled`; InActive is kept in the profile. */
export const ACQUIRER_PROFILE_STATUS_OPTIONS: SelectOption<AcquirerProfileStatus>[] = [
  { value: 'active', label: 'Active' },
  { value: 'inactive', label: 'Inactive' },
  { value: 'suspended', label: 'Suspended' },
];

/** Reference model value of a status: Active true, Suspended false, InActive null. */
export function profileStatusToWire(status: AcquirerProfileStatus): boolean | null {
  return status === 'active' ? true : status === 'suspended' ? false : null;
}

/**
 * Status select value of an acquirer: `enabled` decides Active; a disabled acquirer is
 * InActive when its saved status is null, else Suspended.
 */
export function profileStatusOf(enabled: boolean, saved: boolean | null | undefined): AcquirerProfileStatus {
  if (enabled) {
    return 'active';
  }
  return saved === null ? 'inactive' : 'suspended';
}

/** The services an acquirer can offer, in the order the form lists them. */
export const ACQUIRER_SERVICES: readonly { method: PaymentMethod; label: string }[] = [
  { method: 'card', label: 'Cards' },
  { method: 'upi', label: 'UPI' },
  { method: 'wallet', label: 'Wallets' },
  { method: 'netbanking', label: 'Net banking' },
];

export const METRIC_WINDOW_OPTIONS: SelectOption<number>[] = [
  { value: 15, label: 'Last 15 minutes' },
  { value: 60, label: 'Last hour' },
  { value: 360, label: 'Last 6 hours' },
  { value: 1440, label: 'Last 24 hours' },
];

export const DEFAULT_METRIC_WINDOW = 60;

// ── Reference-panel settings (planned endpoints, see acquirer-config.models.ts) ──

const PROFILE_ENDPOINT = 'acquirer/acquirer/byid';
const INTEGRATION_ENDPOINT = 'base/acqinfo';
const LIST_ENDPOINT = 'base/list';
const SAVE_ENDPOINT = 'base/create';
const FILTER_ENDPOINT = 'base/filter';

/** Planned endpoints: the modal renders its own errors and the pending banner. */
const QUIET = { skipErrorToast: true } as const;

/** The Status Coding Mapping tab renders its own load errors; the modal maps save errors. */
const STATUS_CODE_OPTIONS_ENDPOINT = 'status-codes/options';
const INTEGRATIONS_ENDPOINT = 'gateways/integrations';
const statusMappingEndpoint = (code: string): string =>
  `gateways/${encodeURIComponent(code)}/status-mapping`;
const servicesEndpoint = (code: string): string =>
  `gateways/${encodeURIComponent(code)}/services`;

/** Form control of each field of a bank / wallet row (API issue paths -> form paths). */
const SERVICE_ROW_CONTROLS: Record<string, string> = {
  acquirerCode: 'mopCode',
  description: 'mopDesc',
};

/**
 * Form control of each field of a mapping row that the tab renders (API issue paths -> form
 * paths). `transactionCode` has no field in the tab, so its issues go to the modal's banner.
 */
const MAPPING_ROW_CONTROLS: Record<string, string> = {
  acquirerCode: 'aqcode',
  statusCode: 'code',
  description: 'desc',
};

export const PAY_TYPE_OPTIONS: SelectOption<AcquirerPayType>[] = [
  { value: 'pay_in', label: 'Pay-In' },
  { value: 'pay_out', label: 'Pay-Out' },
];

/** Used while `base/acqinfo` lists no integration types. */
export const PAYIN_INTEGRATION_FALLBACK: SelectOption<string>[] = [
  { value: 'api', label: 'API' },
  { value: 'redirect', label: 'Redirect' },
  { value: 'web_service', label: 'Web service' },
];

export const PAYOUT_INTEGRATION_FALLBACK: SelectOption<string>[] = [
  { value: 'api', label: 'API' },
  { value: 'sftp', label: 'SFTP' },
  { value: 'web_service', label: 'Web service' },
];

/** Raw value of the profile form. */
export type AcquirerProfileValue = ReturnType<AcquirerProfileForm['getRawValue']>;

type Result<T> = { ok: true; value: T } | { ok: false; error: unknown };

function settle<T>(source: Observable<T>): Observable<Result<T>> {
  return source.pipe(
    map((value): Result<T> => ({ ok: true, value })),
    catchError((error: unknown) => of<Result<T>>({ ok: false, error })),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toWire(value: string): number {
  return toMinorUnits(value || '0') ?? 0;
}

const METHOD_LABELS: Record<PaymentMethod, string> = {
  card: 'Card',
  upi: 'UPI',
  netbanking: 'Net banking',
  wallet: 'Wallet',
};

export function methodLabel(method: PaymentMethod | string): string {
  return METHOD_LABELS[method as PaymentMethod] ?? method;
}

/** Label of a service in the Basic Information and TDR tabs ("Cards", "Net banking"). */
export function serviceLabel(method: PaymentMethod): string {
  return ACQUIRER_SERVICES.find((service) => service.method === method)?.label ?? method;
}

/**
 * Acquirers (the API's gateways, CONTRACT 13.6): the list, the edit form, health, circuit
 * breaker and metrics. Acquirers are platform-wide; staff read them and only a super admin
 * changes them. New acquirers are onboarded in the API's code, never from the panel.
 */
@Injectable({ providedIn: 'root' })
export class AcquirerConfigService {
  private readonly api = inject(ApiService);

  /** `quiet` = the page renders the error itself. */
  list(quiet = false): Observable<Gateway[]> {
    return this.api.get<Gateway[]>('gateways', null, { skipErrorToast: quiet }).pipe(toData());
  }

  integrations(): Observable<GatewayIntegration[]> {
    return this.api.get<GatewayIntegration[]>(INTEGRATIONS_ENDPOINT, null, QUIET).pipe(toData());
  }

  get(code: string): Observable<Gateway> {
    return this.api.get<Gateway>(`gateways/${code}`).pipe(toData());
  }

  /** Quiet: the edit modal shows the API message and puts validation issues on the fields. */
  update(code: string, body: UpdateGatewayRequest): Observable<ApiResponse<Gateway>> {
    return this.api.patch<Gateway>(`gateways/${code}`, body, { skipErrorToast: true });
  }

  healthCheck(code: string): Observable<ApiResponse<GatewayHealthCheckResult>> {
    return this.api.post<GatewayHealthCheckResult>(`gateways/${code}/health-check`);
  }

  resetCircuit(code: string): Observable<ApiResponse<Gateway>> {
    return this.api.post<Gateway>(`gateways/${code}/circuit/reset`);
  }

  metrics(code: string, query: GatewayMetricsQuery, quiet = false): Observable<GatewayMetrics> {
    return this.api
      .get<GatewayMetrics>(`gateways/${code}/metrics`, query, { skipErrorToast: quiet })
      .pipe(toData());
  }

  downtimes(
    code: string,
    query: GatewayDowntimeListQuery,
  ): Observable<ApiResponse<GatewayDowntime[]>> {
    return this.api.get<GatewayDowntime[]>(`gateways/${code}/downtimes`, query);
  }

  /** Display name of an acquirer code when the row is not at hand. */
  label(code: string): string {
    return gatewayLabel(code);
  }

  // ── List ────────────────────────────────────────────────────────────────

  /**
   * Rows of the Acquirer Management table, by priority then code. `extras` (planned
   * `base/filter`) adds the pay type and the InActive status of the saved settings.
   */
  toRows(
    gateways: readonly Gateway[],
    extras: Readonly<Record<string, AcquirerListExtras>> = {},
  ): AcquirerRow[] {
    return [...gateways]
      .sort((a, b) => a.priority - b.priority || a.code.localeCompare(b.code))
      .map((gateway) => {
        const extra = extras[gateway.code];
        const status = profileStatusOf(gateway.enabled, extra?.status);
        return {
          id: gateway.id,
          code: gateway.code,
          name: gateway.name,
          baseCurrency: gateway.supportedCurrencies.length
            ? gateway.supportedCurrencies.join(', ')
            : '-',
          payType: extra?.payType === 'pay_out' ? PAY_TYPE_PAY_OUT : PAY_TYPE_PAY_IN,
          priority: gateway.priority,
          status: status === 'active' ? 'ACTIVE' : status === 'inactive' ? 'INACTIVE' : 'SUSPENDED',
        };
      });
  }

  /** Status, "Search by CODE" and "Search by Name" (case-insensitive contains). */
  filterRows(rows: readonly AcquirerRow[], filters: AcquirerFilters): AcquirerRow[] {
    const code = filters.code.trim().toLowerCase();
    const name = filters.name.trim().toLowerCase();
    return rows.filter(
      (row) =>
        (!filters.status || row.status === filters.status) &&
        (!code || row.code.toLowerCase().includes(code)) &&
        (!name || row.name.toLowerCase().includes(name)),
    );
  }

  // ── Display ─────────────────────────────────────────────────────────────

  /** "2.00% + ₹3.00", "0.50%", "Not offered". */
  feeText(fee: GatewayFee | null | undefined, currency = 'INR'): string {
    if (!fee) {
      return 'Not offered';
    }
    const percent = formatBps(fee.percentBps);
    return fee.fixed > 0 ? `${percent} + ${formatMoney(fee.fixed, currency)}` : percent;
  }

  /** The selected services in form order. */
  selectedServices(services: Partial<Record<PaymentMethod, boolean>>): PaymentMethod[] {
    return ACQUIRER_SERVICES.filter((service) => services[service.method] === true).map(
      (service) => service.method,
    );
  }

  /** Attempts per bucket by outcome and the average latency, for pf-chart. */
  metricsChart(metrics: GatewayMetrics | null): AcquirerMetricsChart {
    const series = metrics?.series ?? [];
    const sameDay = metrics ? metrics.windowMinutes <= 1440 : true;
    // Axis labels in the app's display format: "15:00" within a day, else "31 Jan 2026, 15:00".
    const categories = series.map((point) =>
      sameDay ? formatDateTime(point.bucketStart, 'HH:mm') : formatDisplayDateTime(point.bucketStart),
    );
    return {
      categories,
      volume: [
        {
          name: 'Successful',
          data: series.map((point) => point.success),
          stack: 'attempts',
          color: '--chart_color_2',
        },
        {
          name: 'Declined',
          data: series.map((point) => point.declined),
          stack: 'attempts',
          color: '--chart_color_4',
        },
        {
          name: 'Errors and timeouts',
          data: series.map((point) => point.gatewayErrors + point.timeouts),
          stack: 'attempts',
          color: '--chart_color_3',
        },
        {
          // Still waiting for the acquirer (a hosted checkout not paid yet). The buckets carry
          // no pending count, so it is what the other outcomes leave over.
          name: 'Pending',
          data: series.map((point) =>
            Math.max(
              0,
              point.attempts -
                point.success -
                point.declined -
                point.gatewayErrors -
                point.timeouts,
            ),
          ),
          stack: 'attempts',
          color: '--color_neutral',
        },
      ],
      latency: [{ name: 'Average latency', data: series.map((point) => point.avgLatencyMs) }],
    };
  }

  // ── Edit form ───────────────────────────────────────────────────────────

  toForm(gateway: Gateway): AcquirerFormValue {
    const services = {} as Record<PaymentMethod, boolean>;
    const fees = {} as Record<PaymentMethod, AcquirerFeeFormValue>;
    for (const method of PAYMENT_METHODS) {
      const fee = gateway.fees?.[method] ?? null;
      services[method] = !!fee && gateway.supportedMethods.includes(method);
      fees[method] = {
        percent: fee ? fromMinorUnits(fee.percentBps) : '',
        fixed: fee ? fromMinorUnits(fee.fixed) : '0.00',
      };
    }
    return {
      name: gateway.name,
      enabled: gateway.enabled,
      priority: gateway.priority,
      services,
      currencies: [...gateway.supportedCurrencies],
      fees,
      minAmount: fromMinorUnits(gateway.limits?.minAmount),
      maxAmount: fromMinorUnits(gateway.limits?.maxAmount),
    };
  }

  /**
   * The API's validation issue paths (`limits.minAmount`, `fees.card.percentBps`,
   * `supportedCurrencies`) translated to the form's control paths. Paths without a control
   * (`supportedMethods`) are kept and end up in the modal's banner.
   */
  toFormIssues(issues: readonly ApiValidationIssue[]): ApiValidationIssue[] {
    return issues.map((issue) => {
      const path = issue.path
        .replace(/^limits\.(minAmount|maxAmount)$/, '$1')
        .replace(/^limits$/, 'maxAmount')
        .replace(/^supportedCurrencies(\.\d+)?$/, 'currencies')
        .replace(/^fees\.(\w+)\.percentBps$/, 'fees.$1.percent');
      return { ...issue, path };
    });
  }

  /**
   * Body of `PATCH /gateways/:code`. A service that is not selected sends its fee as null;
   * percentages are converted on the decimal string (2.5 -> 250 bps), amounts likewise to minor
   * units, so no floating point maths is involved.
   */
  buildUpdate(value: AcquirerFormValue): UpdateGatewayRequest {
    const fees: Partial<Record<PaymentMethod, GatewayFee | null>> = {};
    const supportedMethods = this.selectedServices(value.services);
    for (const method of PAYMENT_METHODS) {
      const fee = value.fees[method];
      fees[method] = supportedMethods.includes(method)
        ? {
            percentBps: toMinorUnits(fee.percent) ?? 0,
            fixed: toMinorUnits(fee.fixed || '0') ?? 0,
          }
        : null;
    }
    return {
      name: value.name.trim(),
      enabled: value.enabled,
      priority: Number(value.priority ?? 1),
      supportedMethods,
      supportedCurrencies: [...value.currencies],
      fees,
      limits: {
        minAmount: toMinorUnits(value.minAmount) ?? 0,
        maxAmount: toMinorUnits(value.maxAmount) ?? 0,
      },
    };
  }

  // ── Reference-panel settings (planned endpoints) ────────────────────────

  /**
   * Saved settings (`gatewayId`) or new-acquirer defaults (null), the integration types and the
   * currencies, in one go. Each call fails on its own; a missing endpoint sets `pending`.
   */
  loadProfileBundle(gatewayId: string | null): Observable<AcquirerProfileBundle> {
    const profileUrl = gatewayId ? `${PROFILE_ENDPOINT}/${gatewayId}` : PROFILE_ENDPOINT;
    const currencyBody: AcquirerListBody = { model: 'currencies', fields: ['code', 'name'] };
    return forkJoin({
      profile: settle(
        this.api.get<AcquirerProfileResponse | null>(profileUrl, null, QUIET).pipe(toData()),
      ),
      info: settle(
        this.api
          .get<AcquirerIntegrationInfo | null>(INTEGRATION_ENDPOINT, null, QUIET)
          .pipe(toData()),
      ),
      currencies: settle(
        this.api.post<unknown>(LIST_ENDPOINT, currencyBody, QUIET).pipe(toData()),
      ),
    }).pipe(
      map(({ profile, info, currencies }) => {
        const failures = [profile, info, currencies].filter((result) => !result.ok);
        const errors = failures.map((result) => (result.ok ? null : result.error));
        const pending = errors.some((error) => isApiPending(error));
        const other = errors.find((error) => !isApiPending(error));
        const integrations = info.ok ? info.value : null;
        return {
          profile: profile.ok && isRecord(profile.value) ? profile.value : null,
          payin: this.integrationOptions(integrations?.payin),
          payout: this.integrationOptions(integrations?.payout),
          currencies: currencies.ok ? this.toCurrencies(currencies.value) : [],
          pending,
          error: other === undefined ? null : apiErrorMessage(other),
        };
      }),
    );
  }

  /**
   * Integration type, pay type and saved status per acquirer code, for the list's Type, Pay
   * Type and Status columns (the reference list reads them from `base/filter`, model
   * `acquirer`). Quiet: the list renders its own banner.
   */
  listExtras(): Observable<Record<string, AcquirerListExtras>> {
    const body: AcquirerFilterBody = {
      model: 'acquirer',
      filters: {},
      sortby: 'updatedAt',
      page: 0,
      pagesize: 1000,
      sortdirection: -1,
      search: '',
      fields: ['_id', 'code', 'type', 'pay_type', 'status'],
    };
    return this.api.post<unknown>(FILTER_ENDPOINT, body, QUIET).pipe(
      toData(),
      map((data) => {
        const items: unknown = isRecord(data) ? data['items'] : data;
        const extras: Record<string, AcquirerListExtras> = {};
        if (Array.isArray(items)) {
          for (const item of items.filter(isRecord)) {
            const code = item['code'];
            if (typeof code !== 'string' || !code) {
              continue;
            }
            const type = item['type'];
            const payType = item['pay_type'];
            const status = item['status'];
            extras[code] = {
              ...(typeof type === 'string' && type ? { type } : {}),
              ...(payType === 'pay_in' || payType === 'pay_out' ? { payType } : {}),
              ...(typeof status === 'boolean' || status === null ? { status } : {}),
            };
          }
        }
        return extras;
      }),
    );
  }

  /** `{ items: [{ code, name }] }` or a plain array -> currencies. */
  toCurrencies(data: unknown): AcquirerCurrency[] {
    const items: unknown = isRecord(data) ? data['items'] : data;
    if (!Array.isArray(items)) {
      return [];
    }
    return items
      .filter(isRecord)
      .map((item) => ({ code: String(item['code'] ?? ''), name: String(item['name'] ?? '') }))
      .filter((item) => item.code !== '');
  }

  /** Base Currency options: "Name (CODE)" from the API, else the PayFlow currencies. */
  currencySelectOptions(currencies: readonly AcquirerCurrency[]): SelectOption<string>[] {
    if (!currencies.length) {
      return CURRENCY_OPTIONS;
    }
    return currencies.map((currency) => ({
      value: currency.code,
      label: currency.name ? `${currency.name} (${currency.code})` : currency.code,
    }));
  }

  /** Create (no `_id`) and update (with `_id`) use the same endpoint. */
  saveProfile(data: AcquirerProfile): Observable<ApiResponse<unknown>> {
    const body: AcquirerSaveBody = { model: 'acquirer', data };
    return this.api.post<unknown>(SAVE_ENDPOINT, body, QUIET);
  }

  /** Integration types sorted by title. */
  integrationOptions(
    record: Record<string, AcquirerIntegrationItem> | null | undefined,
  ): AcquirerIntegrationOption[] {
    if (!isRecord(record)) {
      return [];
    }
    return Object.entries(record)
      .map(([key, item]: [string, unknown]) => {
        const title = isRecord(item) ? item['title'] : undefined;
        return { key, title: typeof title === 'string' && title ? title : key };
      })
      .sort((a, b) => a.title.localeCompare(b.title));
  }

  /** Select options of the integration types, or the static ones while none are listed. */
  integrationSelectOptions(
    options: readonly AcquirerIntegrationOption[],
    payType: AcquirerPayType,
  ): SelectOption<string>[] {
    if (!options.length) {
      return payType === 'pay_out' ? PAYOUT_INTEGRATION_FALLBACK : PAYIN_INTEGRATION_FALLBACK;
    }
    return options.map((option) => ({ value: option.key, label: option.title }));
  }

  // ── Status Coding Mapping (served: CONTRACT 13.6, 13.19) ────────────────

  /**
   * The saved mapping (existing acquirer only), the Status Code options and the acquirer
   * status codes per gateway, in one go. Independent of the planned profile endpoints: each
   * call fails on its own, and only a failed mapping GET blocks saving the mapping.
   */
  loadMappingBundle(gatewayCode: string | null): Observable<AcquirerMappingBundle> {
    const mapping: Observable<Result<GatewayStatusMapping | null>> = gatewayCode
      ? settle(this.statusMapping(gatewayCode))
      : of({ ok: true, value: null });
    return forkJoin({
      mapping,
      statusCodes: settle(
        this.api.get<StatusCodeOption[]>(STATUS_CODE_OPTIONS_ENDPOINT, null, QUIET).pipe(toData()),
      ),
      integrations: settle(
        this.api.get<GatewayIntegration[]>(INTEGRATIONS_ENDPOINT, null, QUIET).pipe(toData()),
      ),
    }).pipe(
      map(({ mapping, statusCodes, integrations }) => {
        const failed = [mapping, statusCodes, integrations].find((result) => !result.ok);
        return {
          mapping: mapping.ok ? mapping.value : null,
          mappingLoaded: mapping.ok,
          statusCodes: statusCodes.ok ? (statusCodes.value ?? []) : [],
          integrations: integrations.ok ? (integrations.value ?? []) : [],
          error:
            failed && !failed.ok
              ? apiErrorMessage(failed.error, 'Failed to load the status code mapping.')
              : null,
        };
      }),
    );
  }

  /** Quiet: the Status Coding Mapping tab shows the error. */
  statusMapping(gatewayCode: string): Observable<GatewayStatusMapping> {
    return this.api
      .get<GatewayStatusMapping>(statusMappingEndpoint(gatewayCode), null, QUIET)
      .pipe(toData());
  }

  /** Replaces the whole mapping (super admin). Quiet: the modal puts the issues on the rows. */
  saveStatusMapping(
    gatewayCode: string,
    body: ReplaceGatewayStatusMappingRequest,
  ): Observable<GatewayStatusMapping> {
    return this.api
      .put<GatewayStatusMapping>(statusMappingEndpoint(gatewayCode), body, QUIET)
      .pipe(toData());
  }

  /** API rows -> rows of the tab's form. */
  mappingRows(mapping: GatewayStatusMapping | null): AcquirerStatusMapping[] {
    return (mapping?.mappings ?? []).map((row) => ({
      code: row.statusCode,
      aqcode: row.acquirerCode,
      trncode: row.transactionCode ?? '',
      desc: row.description ?? '',
    }));
  }

  /**
   * Body of `PUT gateways/:code/status-mapping`: one entry per form row, in order, so issue
   * paths (`mappings.<i>.…`) point back at the same row.
   */
  toMappingRequest(rows: AcquirerProfileValue['statusMapping']): ReplaceGatewayStatusMappingRequest {
    return {
      mappings: rows.map((row) => ({
        acquirerCode: row.aqcode.trim(),
        transactionCode: row.trncode.trim(),
        statusCode: (row.code ?? '').trim().toUpperCase(),
        description: row.desc.trim(),
      })),
    };
  }

  /** True when the rows would save something other than `saved` (order counts). */
  mappingChanged(
    rows: AcquirerProfileValue['statusMapping'],
    saved: ReplaceGatewayStatusMappingRequest,
  ): boolean {
    return JSON.stringify(this.toMappingRequest(rows)) !== JSON.stringify(saved);
  }

  /**
   * PUT issue paths (`mappings.3.acquirerCode`) -> the tab's controls
   * (`statusMapping.3.aqcode`). Other paths are kept and end up in the modal's banner.
   */
  toMappingIssues(issues: readonly ApiValidationIssue[]): ApiValidationIssue[] {
    return issues.map((issue) => {
      const match = /^mappings\.(\d+)\.(\w+)$/.exec(issue.path);
      const control = match ? MAPPING_ROW_CONTROLS[match[2]] : undefined;
      return match && control
        ? { ...issue, path: `statusMapping.${match[1]}.${control}` }
        : issue;
    });
  }

  /**
   * Status Code select options ("CODE - Description"). A code a row already uses but the API no
   * longer lists (suspended or renamed) stays selectable, marked, so the row does not look
   * empty; saving it is refused by the API under that row.
   */
  statusCodeSelectOptions(
    codes: readonly StatusCodeOption[],
    used: readonly (string | null)[] = [],
  ): SelectOption<string>[] {
    const options = codes.map((code) => ({
      value: code.code,
      label: code.description ? `${code.code} - ${code.description}` : code.code,
    }));
    const known = new Set(codes.map((code) => code.code));
    const missing = [...new Set(used.filter((code): code is string => !!code))].filter(
      (code) => !known.has(code),
    );
    return [
      ...options,
      ...missing.map((code) => ({ value: code, label: `${code} (not active)` })),
    ];
  }

  /** The acquirer status codes the API declares for a gateway code (case-insensitive). */
  integrationFor(
    integrations: readonly GatewayIntegration[],
    gatewayCode: string,
  ): GatewayIntegration | undefined {
    const code = gatewayCode.trim().toLowerCase();
    return code ? integrations.find((item) => item.code.toLowerCase() === code) : undefined;
  }

  /**
   * Rows pre-filled from the acquirer's status codes. A row already typed for the same
   * acquirer code keeps its status code, transaction code and description.
   */
  statusMappingFor(
    integration: GatewayIntegration | undefined,
    current: AcquirerProfileValue['statusMapping'] = [],
  ): AcquirerStatusMapping[] {
    const existing = new Map(current.map((row) => [row.aqcode.trim().toLowerCase(), row]));
    return (integration?.statusCodes ?? []).map((code) => {
      const row = existing.get(code.code.toLowerCase());
      return {
        code: row?.code ?? '',
        aqcode: code.code,
        trncode: row?.trncode ?? '',
        desc: row?.desc || code.description,
      };
    });
  }

  /** A gateway to start the Create Acquirer form from. */
  blankGateway(): Gateway {
    const now = new Date().toISOString();
    return {
      id: '',
      code: '',
      name: '',
      description: '',
      enabled: true,
      priority: 1,
      supportedMethods: [],
      supportedCurrencies: ['INR'],
      fees: { card: null, upi: null, netbanking: null, wallet: null },
      limits: { minAmount: 100, maxAmount: 10_000_000 },
      configuration: null,
      health: {
        status: 'UP',
        lastCheckedAt: null,
        lastUpAt: null,
        lastDownAt: null,
        consecutiveFailures: 0,
        consecutiveSuccesses: 0,
        lastLatencyMs: null,
        lastError: null,
      },
      circuit: {
        state: 'CLOSED',
        consecutiveFailures: 0,
        openedAt: null,
        nextProbeAt: null,
        lastTransitionAt: null,
        reason: null,
      },
      createdAt: now,
      updatedAt: now,
    };
  }

  /**
   * Fills the profile form from the saved settings (or defaults). For a new acquirer wallets and
   * banks become one method group each, every one unselected. An existing acquirer's wallets and
   * banks come from `gateways/:code/services` (fillServiceRows) and are left as they are.
   */
  fillProfile(
    form: AcquirerProfileForm,
    response: AcquirerProfileResponse | null,
    gateway: Gateway,
    mode: AcquirerModalMode,
  ): void {
    const isDefaults = !!response && 'config' in response;
    const saved: Partial<AcquirerProfile> = response && !('config' in response) ? response : {};
    const services: AcquirerServices =
      response && 'config' in response ? response.config : (saved.services ?? {});
    const statusMapping =
      (response && 'config' in response ? response.status_mapping : saved.status_mapping) ?? [];
    const payType =
      (response && 'config' in response ? response.pay_type : saved.pay_type) ?? 'pay_in';
    const savedStatus =
      response && 'config' in response ? response.status : 'status' in saved ? saved.status : undefined;

    if (mode === 'create') {
      form.controls.wallets.clear({ emitEvent: false });
      form.controls.banks.clear({ emitEvent: false });
      for (const group of this.methodGroups(services.wallets, isDefaults || mode === 'create')) {
        form.controls.wallets.push(group, { emitEvent: false });
      }
      for (const group of this.methodGroups(services.banks, isDefaults || mode === 'create')) {
        form.controls.banks.push(group, { emitEvent: false });
      }
      // An existing acquirer's mapping comes from its own endpoint (loadMappingBundle) and may
      // already be in the form; only a new acquirer starts from the defaults' rows.
      form.controls.statusMapping.clear({ emitEvent: false });
      for (const row of statusMapping) {
        form.controls.statusMapping.push(
          createStatusMappingGroup(row.code, row.aqcode ?? '', row.desc ?? '', row.trncode ?? ''),
          { emitEvent: false },
        );
      }
    }
    form.reset({
      code: saved.code || gateway.code,
      status: profileStatusOf(gateway.enabled, savedStatus),
      payType,
      integrationType: saved.type || null,
      baseCurrency: saved.basecurrency || gateway.supportedCurrencies[0] || 'INR',
      maxDowntimeCount: saved.maxDowntimeCount ?? 5,
      wallets: form.controls.wallets.getRawValue(),
      banks: form.controls.banks.getRawValue(),
      statusMapping: form.controls.statusMapping.getRawValue(),
    });
  }

  private methodGroups(
    service: AcquirerServiceConfig | undefined,
    unselect: boolean,
  ): AcquirerMethodGroup[] {
    const methods = service?.methods;
    if (!isRecord(methods)) {
      return [];
    }
    return Object.entries(methods).map(([key, method]) => {
      const group = createMethodGroup(key, method?.name || key);
      group.reset({
        key,
        name: method?.name || key,
        active: true,
        selected: unselect ? false : method?.selected === true,
        mopCode: method?.mopcode ?? '',
        mopDesc: method?.mopdesc ?? '',
      });
      return group;
    });
  }

  /**
   * Body of `base/create` (model `acquirer`): the reference settings plus the PayFlow fields
   * of the same acquirer. PayFlow `card` fills both card services of the reference model.
   *
   * A new acquirer carries everything (services, banks, wallets, MOP codes, its status mapping).
   * An existing acquirer's services, banks, wallets and MOP codes are saved with
   * `PUT gateways/:code/services`, so here every saved service is kept as it was loaded
   * (selection, banks, wallets, MOP codes and any key the panel does not edit) and only its fee
   * (percentage and fixed) is overlaid: saving the profile can never wipe what another tab or
   * endpoint owns.
   */
  buildProfile(
    value: AcquirerFormValue,
    profile: AcquirerProfileValue,
    gateway: Gateway,
    mode: AcquirerModalMode,
    loaded: AcquirerProfileResponse | null,
  ): AcquirerProfile {
    const saved: Partial<AcquirerProfile> = loaded && !('config' in loaded) ? loaded : {};
    const create = mode === 'create';
    const payOut = profile.payType === 'pay_out';
    const selected = (method: PaymentMethod): boolean => value.services[method] === true;
    const fee = (method: PaymentMethod) => ({
      percentfees: toWire(value.fees[method].percent),
      fixedfees: toWire(value.fees[method].fixed),
    });
    /** A new acquirer's banks / wallets; an existing one keeps its saved methods untouched. */
    const methods = (rows: AcquirerProfileValue['wallets']) =>
      create
        ? {
            methods: Object.fromEntries(
              rows.map((row): [string, AcquirerMethodConfig] => [
                row.key,
                {
                  name: row.name,
                  selected: row.selected,
                  mopcode: row.mopCode.trim(),
                  mopdesc: row.mopDesc.trim(),
                },
              ]),
            ),
          }
        : {};
    const savedServices: AcquirerServices = create ? {} : (saved.services ?? {});
    const pick = (on: boolean) => (create ? { selected: on } : {});
    const services: AcquirerServices = {
      ...savedServices,
      creditcards: { ...savedServices.creditcards, ...pick(!payOut && selected('card')), ...fee('card') },
      debitcards: { ...savedServices.debitcards, ...pick(!payOut && selected('card')), ...fee('card') },
      upis: { ...savedServices.upis, ...pick(selected('upi')), ...fee('upi') },
      wallets: {
        ...savedServices.wallets,
        ...pick(!payOut && selected('wallet')),
        ...fee('wallet'),
        ...methods(profile.wallets),
      },
      banks: {
        ...savedServices.banks,
        ...pick(selected('netbanking')),
        ...fee('netbanking'),
        ...methods(profile.banks),
      },
    };
    return {
      ...(create ? {} : { _id: gateway.id }),
      code: create ? profile.code.trim() : gateway.code,
      name: value.name.trim(),
      type: profile.integrationType ?? '',
      basecurrency: profile.baseCurrency,
      allowedcurrency: [...value.currencies],
      maxDowntimeCount: Number(profile.maxDowntimeCount ?? 5),
      services,
      // An existing acquirer saves its mapping with PUT gateways/:code/status-mapping.
      ...(create
        ? {
            status_mapping: profile.statusMapping.map((row) => ({
              code: row.code ?? '',
              aqcode: row.aqcode.trim(),
              trncode: row.trncode,
              desc: row.desc.trim(),
            })),
          }
        : {}),
      status: profileStatusToWire(profile.status),
      pay_type: profile.payType,
    };
  }

  /** Labels of the selected services for the pay type (a Pay-Out acquirer offers UPI only). */
  selectedServiceLabels(
    services: Partial<Record<PaymentMethod, boolean>>,
    payType: AcquirerPayType,
  ): string[] {
    if (payType === 'pay_out') {
      return services.upi ? [serviceLabel('upi')] : [];
    }
    return this.selectedServices(services).map(serviceLabel);
  }

  // ── Services (served: CONTRACT 13.6, gateways/:code/services) ──────────────

  /** Quiet: the Services Mapping and MOP Settings tabs show the error with a Retry. */
  loadServices(gatewayCode: string): Observable<GatewayServicesResponse> {
    return this.api
      .get<GatewayServicesResponse>(servicesEndpoint(gatewayCode), null, QUIET)
      .pipe(toData());
  }

  /** Partial per service (super admin). Quiet: the modal puts the issues on the rows. */
  saveServices(
    gatewayCode: string,
    body: UpdateGatewayServicesRequest,
  ): Observable<GatewayServicesResponse> {
    return this.api
      .put<GatewayServicesResponse>(servicesEndpoint(gatewayCode), body, QUIET)
      .pipe(toData());
  }

  /** The Basic Information switches of a services response. */
  serviceSwitches(response: GatewayServicesResponse): Record<PaymentMethod, boolean> {
    const services = response.services;
    return {
      card: services.card.enabled === true,
      upi: services.upi.enabled === true,
      netbanking: services.netbanking.enabled === true,
      wallet: services.wallet.enabled === true,
    };
  }

  /**
   * Replaces the bank and wallet rows with the services response (one group per master, in
   * the API's order, so PUT issue paths point back at the same row).
   */
  fillServiceRows(form: AcquirerProfileForm, response: GatewayServicesResponse): void {
    const fill = (array: AcquirerProfileForm['controls']['wallets'], rows: GatewayServiceMethod[]) => {
      array.clear({ emitEvent: false });
      for (const row of rows) {
        const group = createMethodGroup(row.code, row.name || row.code, row.active);
        group.patchValue(
          {
            selected: row.selected === true,
            mopCode: row.acquirerCode ?? '',
            mopDesc: row.description ?? '',
          },
          { emitEvent: false },
        );
        array.push(group, { emitEvent: false });
      }
    };
    fill(form.controls.wallets, response.services.wallet.wallets ?? []);
    fill(form.controls.banks, response.services.netbanking.banks ?? []);
  }

  /**
   * Body of `PUT gateways/:code/services` with only what changed since `loaded`: a switch that
   * changed sends its `enabled`, a bank / wallet list that changed is sent whole (every row, in
   * form order, inactive masters included so they are kept). null when nothing changed.
   */
  buildServicesUpdate(
    switches: Record<PaymentMethod, boolean>,
    banks: AcquirerProfileValue['banks'],
    wallets: AcquirerProfileValue['wallets'],
    loaded: GatewayServicesResponse,
  ): UpdateGatewayServicesRequest | null {
    const before = this.serviceSwitches(loaded);
    const changed = (method: PaymentMethod): boolean => switches[method] !== before[method];
    const bankRows = this.toServiceRows(banks);
    const walletRows = this.toServiceRows(wallets);
    const banksChanged = !sameRows(bankRows, this.loadedServiceRows(loaded.services.netbanking.banks));
    const walletsChanged = !sameRows(
      walletRows,
      this.loadedServiceRows(loaded.services.wallet.wallets),
    );
    const services: UpdateGatewayServicesRequest['services'] = {};
    if (changed('card')) {
      services.card = { enabled: switches.card };
    }
    if (changed('upi')) {
      services.upi = { enabled: switches.upi };
    }
    if (changed('netbanking') || banksChanged) {
      services.netbanking = {
        ...(changed('netbanking') ? { enabled: switches.netbanking } : {}),
        ...(banksChanged ? { banks: bankRows } : {}),
      };
    }
    if (changed('wallet') || walletsChanged) {
      services.wallet = {
        ...(changed('wallet') ? { enabled: switches.wallet } : {}),
        ...(walletsChanged ? { wallets: walletRows } : {}),
      };
    }
    return Object.keys(services).length ? { services } : null;
  }

  /**
   * PUT issue paths (`services.netbanking.banks.3.acquirerCode`) -> the rows' controls
   * (`banks.3.mopCode`). Other paths (a row's `code`, a whole list) are kept and end up in the
   * modal's banner.
   */
  toServicesIssues(issues: readonly ApiValidationIssue[]): ApiValidationIssue[] {
    return issues.map((issue) => {
      const match = /^services\.(?:netbanking\.(banks)|wallet\.(wallets))\.(\d+)\.(\w+)$/.exec(
        issue.path,
      );
      const control = match ? SERVICE_ROW_CONTROLS[match[4]] : undefined;
      return match && control
        ? { ...issue, path: `${match[1] ?? match[2]}.${match[3]}.${control}` }
        : issue;
    });
  }

  private toServiceRows(rows: AcquirerProfileValue['banks']): GatewayServiceMethodInput[] {
    return rows.map((row) => ({
      code: row.key,
      selected: row.selected,
      acquirerCode: row.mopCode.trim(),
      description: row.mopDesc.trim(),
    }));
  }

  private loadedServiceRows(rows: readonly GatewayServiceMethod[] | undefined): GatewayServiceMethodInput[] {
    return (rows ?? []).map((row) => ({
      code: row.code,
      selected: row.selected === true,
      acquirerCode: (row.acquirerCode ?? '').trim(),
      description: (row.description ?? '').trim(),
    }));
  }
}

function sameRows(a: readonly GatewayServiceMethodInput[], b: readonly GatewayServiceMethodInput[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Whole number (priority). */
export const integerValidator: ValidatorFn = (
  control: AbstractControl,
): ValidationErrors | null => {
  const value: unknown = control.value;
  if (value === null || value === undefined || value === '') {
    return null;
  }
  return Number.isInteger(Number(value)) ? null : { integer: 'Enter a whole number.' };
};
