import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import {
  BadgeTone,
  PfBadgeComponent,
  PfChipComponent,
  PfEmptyStateComponent,
  PfIconComponent,
  PfListItem,
  PfListViewComponent,
  PfProgressBarComponent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
} from '../../../shared/components';
import { Currency } from '../../../shared/models';
import { MoneyPipe } from '../../../shared/pipes';
import { formatBps, formatPercent } from '../../../shared/utils';
import {
  CandidateOutcome,
  RoutingCandidateRow,
  RoutingView,
  candidateOutcomeLabel,
} from '../../transactions.service';

/**
 * The routing decision of one payment: the rule or the merchant's acquirer priority that decided
 * it, why the selected gateway won, every ranked candidate (score, success rate, cost, priority,
 * health, outcome) and the gateways that were rejected.
 */
@Component({
  selector: 'app-routing-decision',
  standalone: true,
  imports: [
    MoneyPipe,
    PfBadgeComponent,
    PfChipComponent,
    PfEmptyStateComponent,
    PfIconComponent,
    PfListViewComponent,
    PfProgressBarComponent,
    PfTableCellDirective,
    PfTableComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './routing-decision.component.html',
  styleUrls: ['./routing-decision.component.scss'],
})
export class RoutingDecisionComponent {
  readonly view = input<RoutingView | null>(null);
  readonly currency = input<Currency>('INR');
  readonly loading = input<boolean>(false);

  protected readonly candidates = computed<RoutingCandidateRow[]>(
    () => this.view()?.candidates ?? [],
  );

  protected readonly summary = computed<PfListItem[]>(() => {
    const view = this.view();
    if (!view) {
      return [];
    }
    const items: PfListItem[] = [
      { label: 'Routing', value: view.strategyLabel },
      { label: 'Decided by', value: view.sourceLabel },
      { label: 'Selected acquirer', value: view.selectedName },
      { label: 'Decided at', value: view.decidedAt, type: 'date' },
    ];
    if (view.ruleName || view.ruleId) {
      items.splice(2, 0, {
        label: 'Applied rule',
        value: view.ruleName ?? view.ruleId,
        hint: view.ruleId,
        link: view.ruleId ? ['/routing-rules'] : null,
      });
    }
    if (view.evaluationMs !== null) {
      items.push({ label: 'Evaluation time', value: `${view.evaluationMs} ms` });
    }
    return items;
  });

  protected readonly columns: PfTableColumn<RoutingCandidateRow>[] = [
    { key: 'rank', label: '#', width: '48px', align: 'center' },
    { key: 'gatewayName', label: 'Acquirer' },
    { key: 'score', label: 'Score', width: '160px' },
    {
      key: 'successRate',
      label: 'Success rate',
      align: 'right',
      format: (row) => formatPercent(row.successRate),
    },
    { key: 'estimatedFee', label: 'Est. fee', align: 'right' },
    {
      key: 'priority',
      label: 'Priority',
      align: 'center',
      format: (row) => (row.priority === null ? '-' : String(row.priority)),
      hideOn: 'mobile',
    },
    {
      key: 'healthStatus',
      label: 'Health',
      type: 'badge',
      badgeDomain: 'gateway-health',
      hideOn: 'mobile',
    },
    { key: 'outcome', label: 'Outcome' },
  ];

  protected costLabel(row: RoutingCandidateRow): string {
    return row.costBps === null ? '' : formatBps(row.costBps);
  }

  protected outcomeLabel(outcome: CandidateOutcome): string {
    return candidateOutcomeLabel(outcome);
  }

  protected outcomeTone(outcome: CandidateOutcome): BadgeTone | null {
    return outcome === 'NOT_TRIED' ? 'neutral' : null;
  }

  protected scorePercent(row: RoutingCandidateRow): number {
    return Math.round(Math.min(1, Math.max(0, row.score)) * 1000) / 10;
  }
}
