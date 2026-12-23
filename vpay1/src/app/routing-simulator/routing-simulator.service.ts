import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';

import {
  ApiResponse,
  CARD_NETWORK_OPTIONS,
  CardNetwork,
  Currency,
  PAYMENT_METHOD_OPTIONS,
  PaymentMethod,
  ROUTING_REJECTION_LABELS,
  RoutingCandidate,
  RoutingDecision,
  RoutingRejection,
  RoutingSimulationRequest,
  SelectOption,
  routingSourceLabel,
  routingStrategyLabel,
} from '../shared/models';
import { ApiService, GatewayOptionsService } from '../shared/services';
import { formatMoney, gatewayLabel, toMinorUnits } from '../shared/utils';

/** The engine's reason that marks the acquirer the request asked for. */
const REQUEST_PREFERRED_REASON = 'Preferred by the request';

export interface CandidateView {
  candidate: RoutingCandidate;
  name: string;
  selected: boolean;
  degraded: boolean;
  /** Circuit not closed: tried after every healthy gateway. */
  probe: boolean;
  /** Moved to rank 1 because the request named it as the preferred acquirer. */
  preferredByRequest: boolean;
  /** Why the acquirer sits where it does ("Priority 2 (merchant acquirer ...)"). */
  orderReason: string;
  /** The candidate's figures, for information only (they never change the order). */
  successRateText: string;
  feeText: string;
  latencyText: string;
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
  /** A routing rule matched: its preferred acquirers come before the merchant's priority. */
  ruleMatched: boolean;
  steps: DecisionStep[];
  candidates: CandidateView[];
  rejected: RejectionView[];
  fallbackChain: string[];
  /** Gateways ruled out only because their credentials are not configured on the API server. */
  notConfigured: string[];
  /**
   * Gateways ruled out because the merchant has no active acquirer entry with verified
   * credentials for them (or PAY-IN is off for the merchant).
   */
  noMerchantAcquirer: string[];
  /** What a real payment would answer when no gateway is eligible ('' when one is). */
  noCandidateOutcome: string;
}

/** Simulator form values (amount in major units as typed). */
export interface SimulationFormValue {
  amount: string;
  currency: Currency;
  method: PaymentMethod;
  cardNetwork: CardNetwork | null;
  preferredGateway: string | null;
  excludeGateways: string[];
}

export interface SimulationPreset {
  id: string;
  label: string;
  value: Partial<SimulationFormValue>;
}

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

/**
 * Dry-run routing decisions (CONTRACT 13.7 `POST /routing/simulate`, 9.2, 12.2). Routing is
 * manual: the matched rule's preferred acquirers first, then the merchant's acquirer priority.
 */
@Injectable({ providedIn: 'root' })
export class RoutingSimulatorService {
  private readonly api = inject(ApiService);
  private readonly gatewayDirectory = inject(GatewayOptionsService);

  /** Acquirer pickers (preferred / excluded); empty when the list cannot be loaded. */
  acquirerOptions(): Observable<SelectOption[]> {
    return this.gatewayDirectory.loadSelectOptions();
  }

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
    const ruleMatched = decision.source === 'RULE';
    const candidates = decision.candidates.map((candidate) =>
      this.candidateView(candidate, decision, currency),
    );
    const rejected = decision.rejected.map((rejection) => ({
      rejection,
      name: gatewayLabel(rejection.gatewayCode),
      label: ROUTING_REJECTION_LABELS[rejection.reason] ?? rejection.reason,
    }));
    const notConfigured = rejected
      .filter((item) => item.rejection.reason === 'GATEWAY_NOT_CONFIGURED')
      .map((item) => item.name);
    const noMerchantAcquirer = rejected
      .filter((item) => item.rejection.reason === 'NO_MERCHANT_ACQUIRER')
      .map((item) => item.name);

    return {
      decision,
      currency,
      summary: this.paymentSummary(request),
      strategyLabel: routingStrategyLabel(decision.strategy),
      sourceLabel: ruleMatched
        ? `Rule: ${decision.ruleName ?? decision.ruleId ?? ''}`
        : routingSourceLabel(decision.source),
      ruleMatched,
      steps: this.steps(decision, candidates, rejected),
      notConfigured,
      noMerchantAcquirer,
      noCandidateOutcome: candidates.length ? '' : this.noCandidateOutcome(rejected),
      candidates,
      rejected,
      fallbackChain: candidates.map((view) => view.name),
    };
  }

  private candidateView(
    candidate: RoutingCandidate,
    decision: RoutingDecision,
    currency: string,
  ): CandidateView {
    const reasons = candidate.reasons ?? [];
    const samples = candidate.sampleSize ?? 0;
    return {
      candidate,
      name: gatewayLabel(candidate.gatewayCode),
      selected: candidate.gatewayCode === decision.selected,
      degraded: candidate.healthStatus === 'DEGRADED',
      probe: !!candidate.circuitState && candidate.circuitState !== 'CLOSED',
      preferredByRequest: reasons.some((reason) => reason.startsWith(REQUEST_PREFERRED_REASON)),
      orderReason:
        reasons.find((reason) => reason.startsWith('Priority ')) ??
        (candidate.priority !== undefined ? `Priority ${candidate.priority}` : ''),
      successRateText: `${(candidate.successRate * 100).toFixed(1)}% over ${samples} attempt${samples === 1 ? '' : 's'}`,
      feeText: `${formatMoney(candidate.estimatedFee, currency)}${candidate.costBps !== undefined ? ` (${candidate.costBps} bps)` : ''}`,
      latencyText: candidate.avgLatencyMs !== undefined ? `${candidate.avgLatencyMs} ms` : '-',
    };
  }

  private steps(
    decision: RoutingDecision,
    candidates: CandidateView[],
    rejected: RejectionView[],
  ): DecisionStep[] {
    const total = candidates.length + rejected.length;
    const selected = candidates[0];
    const fallback = candidates.slice(1).map((view) => view.name);
    return [
      {
        title:
          decision.source === 'RULE'
            ? `Rule matched: ${decision.ruleName ?? decision.ruleId ?? ''}`
            : decision.source === 'MERCHANT_PRIORITY'
              ? 'No rule matched'
              : routingSourceLabel(decision.source),
        description: this.sourceSentence(decision),
        icon: 'routing',
      },
      {
        title: `${candidates.length} of ${total} acquirer${total === 1 ? '' : 's'} eligible`,
        description: rejected.length
          ? `Ruled out: ${rejected.map((item) => `${item.name} (${item.label.toLowerCase()})`).join(', ')}.`
          : `${total === 1 ? 'The acquirer passed' : 'Every acquirer passed'} the eligibility checks (enabled and configured, an active acquirer entry with verified credentials for this merchant, method, currency, amount limits, health and circuit breaker).`,
        icon: 'filter',
      },
      {
        title: 'Order',
        description: this.orderSentence(decision, candidates),
        icon: 'sliders',
      },
      {
        title: selected
          ? `${selected.name} is tried first`
          : 'No acquirer can process this payment',
        description: selected
          ? fallback.length
            ? `If it fails with a retryable error, PayFlow falls back to ${fallback.join(', then ')}.`
            : 'There is no fallback acquirer for this payment.'
          : this.noCandidateOutcome(rejected),
        icon: 'trending-up',
      },
    ];
  }

  private sourceSentence(decision: RoutingDecision): string {
    switch (decision.source) {
      case 'RULE':
        return `Routing rule "${decision.ruleName ?? decision.ruleId}" matched first, so its acquirer constraints (only / preferred / blocked) apply.`;
      case 'MERCHANT_PRIORITY':
        return "No routing rule matched: the merchant's acquirer priority decides the order.";
      default:
        return `Decided before routing became manual (${routingStrategyLabel(decision.strategy)}).`;
    }
  }

  private orderSentence(decision: RoutingDecision, candidates: readonly CandidateView[]): string {
    const base =
      decision.source === 'RULE'
        ? "The rule's preferred acquirers come first, in the rule's order, then the merchant's acquirer priority (Merchant management > Acquirers)."
        : "Acquirers follow the merchant's acquirer priority (Merchant management > Acquirers).";
    const extras = [
      'Success rate, fee and latency are shown for information and never change the order.',
    ];
    if (candidates.some((view) => view.probe)) {
      extras.push('Acquirers with a recovering circuit are tried after the healthy ones.');
    }
    if (candidates.some((view) => view.preferredByRequest)) {
      extras.push('The preferred acquirer in the request goes first.');
    }
    return [base, ...extras].join(' ');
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
      ? 'A real payment would be refused with GATEWAY_NOT_CONFIGURED: no acquirer is configured on the API server.'
      : 'A real payment with these details would fail with NO_GATEWAY_AVAILABLE.';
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
