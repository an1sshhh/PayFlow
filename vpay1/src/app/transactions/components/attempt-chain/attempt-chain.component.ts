import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import {
  PfBadgeComponent,
  PfChipComponent,
  PfEmptyStateComponent,
  PfIconComponent,
} from '../../../shared/components';
import { DatePipe } from '../../../shared/pipes';
import { formatDuration, humanize } from '../../../shared/utils';
import { AttemptStep } from '../../transactions.service';

/**
 * The attempt / fallback chain of a payment: one step per gateway call, in order, with the
 * outcome, latency, error and what PayFlow did next.
 */
@Component({
  selector: 'app-attempt-chain',
  standalone: true,
  imports: [DatePipe, PfBadgeComponent, PfChipComponent, PfEmptyStateComponent, PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './attempt-chain.component.html',
  styleUrls: ['./attempt-chain.component.scss'],
})
export class AttemptChainComponent {
  readonly steps = input<readonly AttemptStep[]>([]);
  readonly loading = input<boolean>(false);

  protected latency(step: AttemptStep): string {
    return step.latencyMs === null ? 'no answer' : formatDuration(step.latencyMs);
  }

  protected errorLabel(step: AttemptStep): string {
    return step.errorCode ? humanize(step.errorCode) : '';
  }

  protected resolutionLabel(step: AttemptStep): string {
    return step.resolution ? `Resolved later: ${humanize(step.resolution).toLowerCase()}` : '';
  }
}
