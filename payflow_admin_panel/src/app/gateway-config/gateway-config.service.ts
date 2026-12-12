import { Injectable, inject } from '@angular/core';
import { AbstractControl, ValidationErrors, ValidatorFn } from '@angular/forms';
import { Observable, forkJoin, of } from 'rxjs';
import { catchError, map, switchMap } from 'rxjs/operators';

import { PfChartSeries } from '../shared/components';
import {
  ApiResponse,
  CircuitState,
  Gateway,
  GatewayDowntime,
  GatewayDowntimeListQuery,
  GatewayConfiguration,
  GatewayFee,
  GatewayHealthCheckResult,
  GatewayMetrics,
  GatewayMetricsQuery,
  GatewayOption,
  HealthStatus,
  PAYMENT_METHODS,
  PaymentMethod,
  SelectOption,
  UpdateGatewayRequest,
} from '../shared/models';
import { ApiService, toData } from '../shared/services';
import {
  formatBps,
  formatMoney,
  fromMinorUnits,
  gatewayLabel,
  toMinorUnits,
} from '../shared/utils';

/** A gateway with the routing-window metrics shown on its card. */
export interface GatewayOverview {
  gateway: Gateway;
  metrics: GatewayMetrics | null;
}

/** Chart data of the metrics drawer. */
export interface GatewayMetricsChart {
  categories: string[];
  volume: PfChartSeries[];
  latency: PfChartSeries[];
}

export const METRIC_WINDOW_OPTIONS: SelectOption<number>[] = [
  { value: 15, label: 'Last 15 minutes' },
  { value: 60, label: 'Last hour' },
  { value: 360, label: 'Last 6 hours' },
  { value: 1440, label: 'Last 24 hours' },
];

export const DEFAULT_METRIC_WINDOW = 60;

/** Where the API documents how a new acquirer is onboarded (in code, by the platform owner). */
export const ACQUIRER_ONBOARDING_DOC = 'docs/ACQUIRERS.md';

/** Badge key of an acquirer's credential state (`acquirer` badge domain). */
export type AcquirerConfigKey = 'CONFIGURED' | 'NOT_CONFIGURED' | 'REFUSED';

/** The configuration state as the panel shows it; never contains a secret. */
export interface AcquirerConfigView {
  key: AcquirerConfigKey;
  /** "Configured", "Not configured", "Refused". */
  label: string;
  configured: boolean;
  /** "Test mode", "Live mode", "-". */
  modeLabel: string;
  isTestMode: boolean;
  /** "Set" / "Not set": whether the webhook signing secret is present. */
  webhookSecretLabel: string;
  webhookSecretSet: boolean;
  /** The API's explanation when not configured (no secret in it), else null. */
  reason: string | null;
  /** One sentence for cards and banners. */
  summary: string;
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

/**
 * Gateway (acquirer) registry, configuration state, health and metrics (CONTRACT 13.6).
 * Gateways are platform-wide: every role reads them, only admins change them.
 */
@Injectable({ providedIn: 'root' })
export class GatewayConfigService {
  private readonly api = inject(ApiService);

  /** `quiet` = background refresh: the page renders the error itself. */
  list(quiet = false): Observable<Gateway[]> {
    return this.api.get<Gateway[]>('gateways', null, { skipErrorToast: quiet }).pipe(toData());
  }

  /** Gateway names for pickers and labels; allowed for every role (merchant users included). */
  listGatewayOptions(): Observable<GatewayOption[]> {
    return this.api
      .get<GatewayOption[]>('gateways/options', null, { skipErrorToast: true })
      .pipe(toData());
  }

  get(code: string): Observable<Gateway> {
    return this.api.get<Gateway>(`gateways/${code}`).pipe(toData());
  }

  /** Gateways plus their metrics for the window; a failing metrics call leaves `metrics` null. */
  listWithMetrics(
    windowMinutes = DEFAULT_METRIC_WINDOW,
    quiet = false,
  ): Observable<GatewayOverview[]> {
    return this.list(quiet).pipe(
      switchMap((gateways) => {
        if (!gateways.length) {
          return of<GatewayOverview[]>([]);
        }
        const sorted = [...gateways].sort((a, b) => a.priority - b.priority);
        return forkJoin(
          sorted.map((gateway) =>
            this.metrics(gateway.code, { windowMinutes }, true).pipe(
              map((metrics): GatewayOverview => ({ gateway, metrics })),
              catchError(() => of<GatewayOverview>({ gateway, metrics: null })),
            ),
          ),
        );
      }),
    );
  }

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

  /** Options of gateway pickers (routing rules, routing simulator, settings, test payment). */
  gatewayOptions(gateways: readonly Gateway[]): SelectOption[] {
    return [...gateways]
      .sort((a, b) => a.priority - b.priority)
      .map((gateway) => ({
        value: gateway.code,
        label: gateway.enabled ? gateway.name : `${gateway.name} (disabled)`,
      }));
  }

  /** Picker options from `listGatewayOptions()`, in the order the API returns them. */
  optionSelectItems(options: readonly GatewayOption[]): SelectOption[] {
    return options.map((option) => ({
      value: option.code,
      label: option.enabled ? option.name : `${option.name} (disabled)`,
    }));
  }

  /** "2.00% + ₹3.00, "0.50%", "Not offered". */
  feeText(fee: GatewayFee | null | undefined, currency = 'INR'): string {
    if (!fee) {
      return 'Not offered';
    }
    const percent = formatBps(fee.percentBps);
    return fee.fixed > 0 ? `${percent} + ${formatMoney(fee.fixed, currency)}` : percent;
  }

  /** One line per offered method: `[{ method: 'Card', fee: '2.00%' }]`. */
  feeRows(gateway: Gateway): { method: string; fee: string; offered: boolean }[] {
    return PAYMENT_METHODS.map((method) => ({
      method: methodLabel(method),
      fee: this.feeText(gateway.fees?.[method]),
      offered: !!gateway.fees?.[method] && gateway.supportedMethods.includes(method),
    }));
  }

  /**
   * Credential state of an acquirer as the API reports it (`gateway.configuration`). Only flags
   * and the API's reason are read; the panel never sees or shows a key or secret.
   */
  configurationView(gateway: Pick<Gateway, 'configuration'>): AcquirerConfigView {
    const config: GatewayConfiguration | null = gateway.configuration ?? null;
    const status = (config?.status ?? '').toLowerCase();
    const configured = config?.configured === true;
    const key: AcquirerConfigKey = configured
      ? 'CONFIGURED'
      : status.startsWith('refused')
        ? 'REFUSED'
        : 'NOT_CONFIGURED';
    const mode = (config?.mode ?? '').toLowerCase();
    const modeLabel = mode ? `${mode.charAt(0).toUpperCase()}${mode.slice(1)} mode` : '-';
    const webhookSecretSet = config?.webhookSecretSet === true;
    let reason: string | null = null;
    if (!configured) {
      reason = config ? config.reason : 'The API reports no client for this gateway code.';
    }
    const summary = configured
      ? `Credentials configured (${modeLabel.toLowerCase()}); payments can be routed here.`
      : key === 'REFUSED'
        ? 'Credentials refused by the API; routing skips this gateway.'
        : 'Credentials not configured; routing skips this gateway and test payments are refused.';
    return {
      key,
      label: key === 'CONFIGURED' ? 'Configured' : key === 'REFUSED' ? 'Refused' : 'Not configured',
      configured,
      modeLabel,
      isTestMode: mode === 'test',
      webhookSecretLabel: webhookSecretSet ? 'Set' : 'Not set',
      webhookSecretSet,
      reason,
      summary,
    };
  }

  /** Attempts / successes / failures per bucket and the average latency, for pf-chart. */
  metricsChart(metrics: GatewayMetrics | null): GatewayMetricsChart {
    const series = metrics?.series ?? [];
    const sameDay = metrics ? metrics.windowMinutes <= 1440 : true;
    const categories = series.map((point) => {
      const date = new Date(point.bucketStart);
      const time = date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
      return sameDay ? time : `${date.toLocaleDateString('en-GB')} ${time}`;
    });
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
          // Still waiting for the acquirer (e.g. a hosted checkout not paid yet). The API's
          // buckets carry no pending count, so it is what the other outcomes leave over.
          name: 'Pending',
          data: series.map((point) =>
            Math.max(
              0,
              point.attempts - point.success - point.declined - point.gatewayErrors - point.timeouts,
            ),
          ),
          stack: 'attempts',
          color: '--color_neutral',
        },
      ],
      latency: [{ name: 'Average latency', data: series.map((point) => point.avgLatencyMs) }],
    };
  }

  label(code: string): string {
    return gatewayLabel(code);
  }

  /** Rows of the comparison table. */
  comparisonRows(overviews: readonly GatewayOverview[]): GatewayComparisonRow[] {
    return overviews.map(({ gateway, metrics }) => ({
      id: gateway.id,
      code: gateway.code,
      name: gateway.name,
      enabled: gateway.enabled,
      configuration: this.configurationView(gateway).key,
      health: gateway.health?.status ?? 'UP',
      circuit: gateway.circuit?.state ?? 'CLOSED',
      attempts: metrics?.totals.attempts ?? 0,
      successRate: metrics ? metrics.totals.smoothedSuccessRate : null,
      avgLatencyMs: metrics && metrics.totals.attempts > 0 ? metrics.totals.avgLatencyMs : null,
      priority: gateway.priority,
      cardFee: this.feeText(gateway.fees?.card),
      upiFee: this.feeText(gateway.fees?.upi),
    }));
  }

  // ── Configuration form (fees, limits, priority) ─────────────────────────

  toSettingsForm(gateway: Gateway): GatewaySettingsFormValue {
    const fees = {} as Record<PaymentMethod, FeeFormValue>;
    for (const method of PAYMENT_METHODS) {
      const fee = gateway.fees?.[method] ?? null;
      fees[method] = {
        offered: !!fee && gateway.supportedMethods.includes(method),
        percent: fee ? fromMinorUnits(fee.percentBps) : '',
        fixed: fee ? fromMinorUnits(fee.fixed) : '0.00',
      };
    }
    return {
      priority: gateway.priority,
      fees,
      minAmount: fromMinorUnits(gateway.limits?.minAmount),
      maxAmount: fromMinorUnits(gateway.limits?.maxAmount),
    };
  }

  /**
   * Request body of `PATCH /gateways/:code`. Percentages are typed with at most 2 decimals and
   * converted on the decimal string (2.5 -> 250 bps), amounts likewise to minor units.
   */
  buildGatewayUpdate(value: GatewaySettingsFormValue): UpdateGatewayRequest {
    const fees: Partial<Record<PaymentMethod, GatewayFee | null>> = {};
    const supportedMethods: PaymentMethod[] = [];
    for (const method of PAYMENT_METHODS) {
      const fee = value.fees[method];
      if (fee.offered) {
        supportedMethods.push(method);
        fees[method] = {
          percentBps: toMinorUnits(fee.percent) ?? 0,
          fixed: toMinorUnits(fee.fixed || '0') ?? 0,
        };
      } else {
        fees[method] = null;
      }
    }
    return {
      priority: value.priority ?? 1,
      supportedMethods,
      fees,
      limits: {
        minAmount: toMinorUnits(value.minAmount) ?? 0,
        maxAmount: toMinorUnits(value.maxAmount) ?? 0,
      },
    };
  }
}

export interface GatewayComparisonRow {
  id: string;
  code: string;
  name: string;
  enabled: boolean;
  configuration: AcquirerConfigKey;
  health: HealthStatus;
  circuit: CircuitState;
  attempts: number;
  /** Smoothed success rate of the window (0-1), null when metrics are unavailable. */
  successRate: number | null;
  avgLatencyMs: number | null;
  priority: number;
  cardFee: string;
  upiFee: string;
}

export interface FeeFormValue {
  offered: boolean;
  /** Percent with up to 2 decimals, e.g. "2.00". */
  percent: string;
  /** Major units, e.g. "3.00". */
  fixed: string;
}

export interface GatewaySettingsFormValue {
  priority: number | null;
  fees: Record<PaymentMethod, FeeFormValue>;
  /** Major units. */
  minAmount: string;
  /** Major units. */
  maxAmount: string;
}

/**
 * Amount typed in major units ("5000", "5,000.50"): valid when it converts to minor units.
 * Empty values pass (combine with Validators.required).
 */
export const amountValidator: ValidatorFn = (control: AbstractControl): ValidationErrors | null => {
  const value: unknown = control.value;
  if (value === null || value === undefined || value === '') {
    return null;
  }
  return toMinorUnits(String(value)) === null ? { amount: true } : null;
};

/** Percentage with at most 2 decimals between 0 and 100 (stored as basis points). */
export const percentValidator: ValidatorFn = (
  control: AbstractControl,
): ValidationErrors | null => {
  const value: unknown = control.value;
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const bps = toMinorUnits(String(value));
  return bps === null || bps > 10000
    ? { percent: 'Enter a percentage between 0 and 100 with at most 2 decimals.' }
    : null;
};

/** Whole number (priority, latency). */
export const integerValidator: ValidatorFn = (
  control: AbstractControl,
): ValidationErrors | null => {
  const value: unknown = control.value;
  if (value === null || value === undefined || value === '') {
    return null;
  }
  return Number.isInteger(Number(value)) ? null : { integer: 'Enter a whole number.' };
};
