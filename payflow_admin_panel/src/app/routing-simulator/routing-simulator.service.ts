import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';

import { PfChartSeries } from '../shared/components';
import {
  ApiResponse,
  CARD_NETWORK_OPTIONS,
  CardNetwork,
  Currency,
  PAYMENT_METHOD_OPTIONS,
  PaymentMethod,
  ROUTING_REJECTION_LABELS,
  ROUTING_STRATEGY_LABELS,
  RoutingCandidate,
  RoutingDecision,
  RoutingRejection,
  RoutingSimulationRequest,
  RoutingStrategy,
  RoutingWeights,
} from '../shared/models';
import { ApiService } from '../shared/services';
import { formatMoney, gatewayLabel, toMinorUnits } from '../shared/utils';

export type ScoreFactorKey = keyof RoutingWeights;

/** One component of a candidate's score, recomputed from the candidate's figures. */
export interface ScoreFactor {
  key: ScoreFactorKey;
  label: string;
  /** 0-1, higher is better. */
  score: number;
  /** WEIGHTED only: the weight used and the part of the final score it contributes. */
  weight: number | null;
  contribution: number | null;
  /** The factor that decides the order for this strategy. */
  decisive: boolean;
  /** What the raw value was: "94.1% success", "₹100.00 fee". */
  detail: string;
}

export interface CandidateView {
  candidate: RoutingCandidate;
  name: string;
  selected: boolean;
  degraded: boolean;
  /** Circuit not closed: tried after every healthy gateway. */
  probe: boolean;
  factors: ScoreFactor[];
}

export interface RejectionView {
  rejection: RoutingRejection;
  name: string;
  label: string;
}

export interface DecisionStep {
  title: string;
  description: string;
  icon: 'routing' | 'filter' | 'sliders' | 'trending-up';
}

/** Everything the simulator page renders for one decision. */
export interface DecisionView {
  decision: RoutingDecision;
  currency: Currency;
  summary: string;
  strategyLabel: string;
  sourceLabel: string;
  steps: DecisionStep[];
  candidates: CandidateView[];
  rejected: RejectionView[];
  fallbackChain: string[];
  chartCategories: string[];
  chartSeries: PfChartSeries[];
  chartStacked: boolean;
  /** Gateways ruled out only because their credentials are not configured on the API server. */
  notConfigured: string[];
  /** What a real payment would answer when no gateway is eligible ('' when one is). */
  noCandidateOutcome: string;
}

/** Simulator form values (amount in major units as typed). */
export interface SimulationFormValue {
  amount: string;
  currency: Currency;
  method: PaymentMethod;
  cardNetwork: CardNetwork | null;
  strategy: RoutingStrategy | null;
  preferredGateway: string | null;
  excludeGateways: string[];
}

export interface SimulationPreset {
  id: string;
  label: string;
  value: Partial<SimulationFormValue>;
}

const FACTOR_LABELS: Record<ScoreFactorKey, string> = {
  successRate: 'Success rate',
  cost: 'Cost',
  latency: 'Latency',
  priority: 'Priority',
};

const FACTOR_COLORS: Record<ScoreFactorKey, string> = {
  successRate: '--chart_color_1',
  cost: '--chart_color_2',
  latency: '--chart_color_3',
  priority: '--chart_color_4',
};

const DECISIVE_FACTOR: Record<RoutingStrategy, ScoreFactorKey | null> = {
  SUCCESS_RATE: 'successRate',
  LOWEST_COST: 'cost',
  PRIORITY: 'priority',
  WEIGHTED: null,
};

const STRATEGY_EXPLANATIONS: Record<RoutingStrategy, string> = {
  SUCCESS_RATE:
    'Score = the smoothed success rate of each gateway for this method over the routing window. Ties go to the lower fee, then the higher priority.',
  LOWEST_COST:
    'Score = 1 for the cheapest eligible gateway and 0 for the most expensive one, from the fee for this exact amount and method. Ties go to the higher success rate.',
  PRIORITY: 'Score follows the priority order (rule preference first, then the gateway priority).',
  WEIGHTED:
    'Score = weighted average of the success, cost, latency and priority scores using the weights below.',
};

const FACTOR_KEYS: readonly ScoreFactorKey[] = ['successRate', 'cost', 'latency', 'priority'];

export const SIMULATION_PRESETS: readonly SimulationPreset[] = [
  {
    id: 'small-upi',
    label: '₹500 UPI',
    value: { amount: '500', currency: 'INR', method: 'upi', cardNetwork: null },
  },
  {
    id: 'card-visa',
    label: '₹25,000 Visa card',
    value: { amount: '25000', currency: 'INR', method: 'card', cardNetwork: 'visa' },
  },
  {
    id: 'large-netbanking',
    label: '₹2,00,000 net banking',
    value: { amount: '200000', currency: 'INR', method: 'netbanking', cardNetwork: null },
  },
  {
    id: 'usd-card',
    label: '$120 card (USD)',
    value: { amount: '120', currency: 'USD', method: 'card', cardNetwork: 'mastercard' },
  },
];

/** Dry-run routing decisions (CONTRACT 13.7 `POST /routing/simulate`, 9.2, 12.2). */
@Injectable({ providedIn: 'root' })
export class RoutingSimulatorService {
  private readonly api = inject(ApiService);

  simulate(body: RoutingSimulationRequest): Observable<ApiResponse<RoutingDecision>> {
    return this.api.post<RoutingDecision>('routing/simulate', body, { skipErrorToast: true });
  }

  buildRequest(value: SimulationFormValue): RoutingSimulationRequest {
    const request: RoutingSimulationRequest = {
      amount: toMinorUnits(value.amount) ?? 0,
      currency: value.currency,
      method: value.method,
    };
    if (value.method === 'card' && value.cardNetwork) {
      request.cardNetwork = value.cardNetwork;
    }
    if (value.strategy) {
      request.strategy = value.strategy;
    }
    if (value.preferredGateway) {
      request.preferredGateway = value.preferredGateway;
    }
    if (value.excludeGateways.length) {
      request.excludeGateways = [...value.excludeGateways];
    }
    return request;
  }

  /** Turns the API decision into the explanation the page shows. */
  explain(decision: RoutingDecision, request: RoutingSimulationRequest): DecisionView {
    const currency = request.currency ?? 'INR';
    const strategyLabel = ROUTING_STRATEGY_LABELS[decision.strategy] ?? decision.strategy;
    const candidates = this.candidateViews(decision, currency);
    const rejected = decision.rejected.map((rejection) => ({
      rejection,
      name: gatewayLabel(rejection.gatewayCode),
      label: ROUTING_REJECTION_LABELS[rejection.reason] ?? rejection.reason,
    }));
    const weighted = decision.strategy === 'WEIGHTED';
    const ranked = candidates.map((view) => view.name);
    const notConfigured = rejected
      .filter((item) => item.rejection.reason === 'GATEWAY_NOT_CONFIGURED')
      .map((item) => item.name);

    return {
      decision,
      currency,
      summary: this.paymentSummary(request),
      strategyLabel,
      sourceLabel: this.sourceLabel(decision),
      steps: this.steps(decision, candidates, rejected, strategyLabel),
      notConfigured,
      noCandidateOutcome: candidates.length ? '' : this.noCandidateOutcome(rejected),
      candidates,
      rejected,
      fallbackChain: ranked,
      // Horizontal bars are drawn bottom-up: reverse so that rank 1 is on top.
      chartCategories: [...ranked].reverse(),
      chartStacked: weighted,
      chartSeries: FACTOR_KEYS.map((key) => ({
        name: FACTOR_LABELS[key],
        color: FACTOR_COLORS[key],
        stack: weighted ? 'score' : undefined,
        data: [...candidates].reverse().map((view) => {
          const factor = view.factors.find((item) => item.key === key);
          const value = weighted ? (factor?.contribution ?? 0) : (factor?.score ?? 0);
          return Math.round(value * 10000) / 10000;
        }),
      })),
    };
  }

  /**
   * Recomputes the four component scores over the eligible set with the engine's formulas
   * (CONTRACT 12.2), so the page can show why each gateway got its score.
   */
  private candidateViews(decision: RoutingDecision, currency: string): CandidateView[] {
    const list = decision.candidates;
    const fees = list.map((candidate) => candidate.estimatedFee);
    const latencies = list.map((candidate) => candidate.avgLatencyMs ?? 0);
    const byPriority = [...list].sort(
      (a, b) =>
        (a.priority ?? 100) - (b.priority ?? 100) || a.gatewayCode.localeCompare(b.gatewayCode),
    );
    const weights = decision.strategy === 'WEIGHTED' ? (decision.weights ?? null) : null;
    const weightSum = weights
      ? FACTOR_KEYS.reduce((total, key) => total + (weights[key] ?? 0), 0)
      : 0;
    const decisive = DECISIVE_FACTOR[decision.strategy] ?? null;

    return list.map((candidate) => {
      const position = byPriority.indexOf(candidate) + 1;
      const scores: Record<ScoreFactorKey, number> = {
        successRate: candidate.successRate,
        cost: lowIsGood(candidate.estimatedFee, fees),
        latency: lowIsGood(candidate.avgLatencyMs ?? 0, latencies),
        priority: list.length <= 1 ? 1 : 1 - (position - 1) / (list.length - 1),
      };
      const details: Record<ScoreFactorKey, string> = {
        successRate: `${(candidate.successRate * 100).toFixed(1)}% over ${candidate.sampleSize ?? 0} attempts`,
        cost: `${formatMoney(candidate.estimatedFee, currency)} fee${candidate.costBps !== undefined ? ` (${candidate.costBps} bps)` : ''}`,
        latency: `${candidate.avgLatencyMs ?? '-'} ms average`,
        priority: `Priority ${candidate.priority ?? '-'} (position ${position} of ${list.length})`,
      };
      const factors = FACTOR_KEYS.map((key): ScoreFactor => ({
        key,
        label: FACTOR_LABELS[key],
        score: round4(scores[key]),
        weight: weights ? (weights[key] ?? 0) : null,
        contribution:
          weights && weightSum > 0 ? round4(((weights[key] ?? 0) * scores[key]) / weightSum) : null,
        decisive: weights ? (weights[key] ?? 0) > 0 : decisive === key,
        detail: details[key],
      }));
      return {
        candidate,
        name: gatewayLabel(candidate.gatewayCode),
        selected: candidate.gatewayCode === decision.selected,
        degraded: candidate.healthStatus === 'DEGRADED',
        probe: !!candidate.circuitState && candidate.circuitState !== 'CLOSED',
        factors,
      };
    });
  }

  private steps(
    decision: RoutingDecision,
    candidates: CandidateView[],
    rejected: RejectionView[],
    strategyLabel: string,
  ): DecisionStep[] {
    const total = candidates.length + rejected.length;
    const selected = candidates[0];
    const fallback = candidates.slice(1).map((view) => view.name);
    return [
      {
        title: `Strategy: ${strategyLabel}`,
        description: this.sourceSentence(decision, strategyLabel),
        icon: 'routing',
      },
      {
        title: `${candidates.length} of ${total} gateway${total === 1 ? '' : 's'} eligible`,
        description: rejected.length
          ? `Ruled out: ${rejected.map((item) => `${item.name} (${item.label.toLowerCase()})`).join(', ')}.`
          : `${total === 1 ? 'The gateway passed' : 'Every gateway passed'} the eligibility checks (enabled, credentials configured, method, currency, amount limits, health and circuit breaker).`,
        icon: 'filter',
      },
      {
        title: 'Scoring',
        description: STRATEGY_EXPLANATIONS[decision.strategy] ?? '',
        icon: 'sliders',
      },
      {
        title: selected ? `${selected.name} is tried first` : 'No gateway can process this payment',
        description: selected
          ? fallback.length
            ? `If it fails with a retryable error, PayFlow falls back to ${fallback.join(', then ')}.`
            : 'There is no fallback gateway for this payment.'
          : this.noCandidateOutcome(rejected),
        icon: 'trending-up',
      },
    ];
  }

  /**
   * What a real payment answers when nothing is eligible: refused with GATEWAY_NOT_CONFIGURED when
   * every gateway lacks credentials, otherwise failed with NO_GATEWAY_AVAILABLE.
   */
  private noCandidateOutcome(rejected: readonly RejectionView[]): string {
    const allUnconfigured =
      rejected.length > 0 &&
      rejected.every((item) => item.rejection.reason === 'GATEWAY_NOT_CONFIGURED');
    return allUnconfigured
      ? 'A real payment would be refused with GATEWAY_NOT_CONFIGURED: no acquirer has credentials on the API server yet.'
      : 'A real payment with these details would fail with NO_GATEWAY_AVAILABLE.';
  }

  private sourceLabel(decision: RoutingDecision): string {
    switch (decision.source) {
      case 'REQUEST_OVERRIDE':
        return 'Chosen in the request';
      case 'RULE':
        return `Rule: ${decision.ruleName ?? decision.ruleId ?? ''}`;
      case 'MERCHANT_DEFAULT':
        return 'Merchant default';
      default:
        return 'Platform default';
    }
  }

  private sourceSentence(decision: RoutingDecision, strategyLabel: string): string {
    switch (decision.source) {
      case 'REQUEST_OVERRIDE':
        return decision.ruleName
          ? `The strategy was chosen in the request, which overrides the strategy of rule "${decision.ruleName}". The rule's gateway constraints (only / preferred / blocked) still apply.`
          : `The strategy was chosen in the request, which overrides routing rules and defaults.`;
      case 'RULE':
        return `Routing rule "${decision.ruleName ?? decision.ruleId}" matched first, so its strategy (${strategyLabel}) and gateway constraints apply.`;
      case 'MERCHANT_DEFAULT':
        return `No routing rule matched, so the merchant's default strategy from Settings applies.`;
      default:
        return `No routing rule matched and the merchant has no default, so the platform default applies.`;
    }
  }

  private paymentSummary(request: RoutingSimulationRequest): string {
    const method =
      PAYMENT_METHOD_OPTIONS.find((option) => option.value === request.method)?.label ??
      request.method;
    const network = request.cardNetwork
      ? ` (${CARD_NETWORK_OPTIONS.find((option) => option.value === request.cardNetwork)?.label ?? request.cardNetwork})`
      : '';
    return `${formatMoney(request.amount, request.currency ?? 'INR')} via ${method}${network}`;
  }
}

function lowIsGood(value: number, values: readonly number[]): number {
  const min = Math.min(...values);
  const max = Math.max(...values);
  return max === min ? 1 : 1 - (value - min) / (max - min);
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}
