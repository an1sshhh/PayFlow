import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/**
 * A row of `pf-attention-card`s. On phones it becomes a strip that is swiped, card by card.
 *
 *   <pf-attention-row label="Needs attention"> <pf-attention-card ... /> <pf-attention-card ... /> </pf-attention-row>
 */
@Component({
  selector: 'pf-attention-row',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '<ng-content />',
  styleUrl: './attention-row.component.scss',
  host: { role: 'list', '[attr.aria-label]': 'label()' },
})
export class PfAttentionRowComponent {
  readonly label = input<string>('Needs attention');
}
