import { ChangeDetectionStrategy, Component, booleanAttribute, input, output } from '@angular/core';
import { PfButtonComponent } from '../button/button.component';
import { PfIconName } from '../icon/icon-paths';
import { PfIconComponent } from '../icon/icon.component';

/** `warning` is for something that went wrong; the others only tell neighbouring cards apart. */
export type PfAttentionTone = 'warning' | 'light' | 'strong' | 'neutral';

/**
 * One thing to look at: a coloured strip, a figure, a plain sentence and one action. Use it inside
 * `pf-attention-row`. Without an `action` there is no button.
 *
 *   <pf-attention-card tone="warning" icon="warning" title="Top failure" value="52 payments"
 *     sentence="Insufficient funds. That is 31% of all failures." action="See payments" (act)="open()" />
 */
@Component({
  selector: 'pf-attention-card',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PfButtonComponent, PfIconComponent],
  template: `
    <h3 class="strip"><pf-icon [name]="icon()" [size]="16" />{{ title() }}</h3>
    @if (loading()) {
      <div class="body"><span class="bone bone--value"></span><span class="bone"></span><span class="bone"></span></div>
    } @else {
      <div class="body">
        <p class="value">{{ value() }}</p>
        <p class="sentence">{{ sentence() }}</p>
      </div>
      @if (action()) {
        <pf-button class="action" type="secondary" size="small" [label]="action()" [aria-label]="action() + ': ' + title()" (onClick)="act.emit()">
          <pf-icon slot="right" name="chevron-right" [size]="14" />
        </pf-button>
      }
    }
  `,
  styleUrl: './attention-card.component.scss',
  host: { role: 'listitem', '[attr.data-tone]': 'tone()', '[attr.aria-busy]': 'loading() || null', '[attr.title]': 'null' },
})
export class PfAttentionCardComponent {
  readonly tone = input<PfAttentionTone>('neutral');
  readonly icon = input<PfIconName | (string & {})>('info');
  readonly title = input.required<string>();
  /** The figure with its noun: "52 payments". */
  readonly value = input<string>('');
  readonly sentence = input<string>('');
  readonly action = input<string>('');
  readonly loading = input(false, { transform: booleanAttribute });
  readonly act = output<void>();
}
