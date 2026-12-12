import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import { DatePipe } from '../../../pipes/date.pipe';
import { BadgeTone } from '../../ui-components/pf-badge/pf-badge.mapping';
import { PfEmptyStateComponent } from '../../ui-components/pf-empty-state/pf-empty-state.component';
import { PfIconComponent, IconName } from '../../ui-components/pf-icon/pf-icon.component';

export interface PfTimelineItem {
  id?: string;
  title: string;
  description?: string | null;
  /** ISO-8601 */
  timestamp?: string | null;
  tone?: BadgeTone;
  icon?: IconName;
  /** Small secondary line (actor, gateway, attempt id). */
  meta?: string | null;
  tags?: readonly string[];
}

/**
 * Vertical event history (payment timeline, webhook delivery attempts, activity).
 *
 *   <pf-timeline [items]="timelineItems()" [loading]="loading()"></pf-timeline>
 *
 * Map API records to PfTimelineItem in the page's service (tone = success / navy / warning ...).
 */
@Component({
  selector: 'pf-timeline',
  standalone: true,
  imports: [DatePipe, PfEmptyStateComponent, PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-timeline.component.html',
  styleUrls: ['./pf-timeline.component.scss'],
})
export class PfTimelineComponent {
  readonly items = input<readonly PfTimelineItem[]>([]);
  readonly loading = input<boolean>(false);
  readonly emptyMessage = input<string>('No events yet');
  /** Any pfDate format; default `precise` (seconds matter in payment flows). */
  readonly dateFormat = input<string>('precise');
}
