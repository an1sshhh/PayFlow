import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { PfIconComponent, IconName } from '../pf-icon/pf-icon.component';
import { BadgeDomain, BadgeTone, badgeLabel, resolveBadgeStyle } from './pf-badge.mapping';

/**
 * Status pill: a 6px dot in the tone colour before the label. The colour comes from the status
 * and its domain (see pf-badge.mapping.ts); every state also carries a text label, so colour is
 * never the only cue. An explicit `icon` replaces the dot (for non-status labels such as
 * "Global" or "Fallback"); the icons in the mapping are not drawn.
 *
 *   <pf-badge [status]="payment.status" domain="payment"></pf-badge>
 *   <pf-badge [status]="gateway.circuit.state" domain="circuit"></pf-badge>
 *   <pf-badge label="Fallback" tone="info" icon="routing"></pf-badge>
 */
@Component({
  selector: 'pf-badge',
  standalone: true,
  imports: [PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-badge.component.html',
  styleUrls: ['./pf-badge.component.scss'],
})
export class PfBadgeComponent {
  readonly status = input<string | boolean | null>(null);
  readonly domain = input<BadgeDomain | null>(null);
  /** Text override; defaults to the humanized status. */
  readonly label = input<string>('');
  /** Tone override. */
  readonly tone = input<BadgeTone | null>(null);
  /** Icon drawn instead of the dot; `showIcon=false` hides it. */
  readonly icon = input<IconName | null>(null);
  readonly showIcon = input<boolean>(true);
  readonly size = input<'sm' | 'md'>('md');

  private readonly style = computed(() => resolveBadgeStyle(this.status(), this.domain()));
  protected readonly resolvedTone = computed<BadgeTone>(() => this.tone() ?? this.style().tone);
  protected readonly resolvedIcon = computed<IconName | null>(() =>
    this.showIcon() ? this.icon() : null,
  );
  protected readonly text = computed(() => this.label() || badgeLabel(this.status()));
}
