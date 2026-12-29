import { ChangeDetectionStrategy, Component, booleanAttribute, input } from '@angular/core';

export type PfFigureTone = 'neutral' | 'good' | 'bad';

/**
 * One question answered: a big figure, what it is, an optional change and one small chart.
 *
 *   <pf-figure-cell value="1,182" label="Payments started" change="5 fewer than yesterday">
 *     <pf-flow-chart ... />
 *   </pf-figure-cell>
 *
 * The page writes the change and says whether it is good, because fewer failures are good and fewer
 * payments are not.
 */
@Component({
  selector: 'pf-figure-cell',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h3 class="head">
      @if (loading()) {
        <span class="bone"></span>
      } @else {
        <span class="value" [attr.title]="exact() || null">{{ value() }}</span>
      }
      <span class="label">&ngsp;{{ label() }}</span>
    </h3>
    @if (change() && !loading()) {
      <p class="change" [attr.data-tone]="changeTone()">{{ change() }}</p>
    }
    <div class="chart"><ng-content /></div>
  `,
  styleUrl: './figure-cell.component.scss',
  host: { '[attr.aria-busy]': 'loading() || null' },
})
export class PfFigureCellComponent {
  /** Ready to show: "1,182", "75.4%". */
  readonly value = input<string>('');
  /** The full figure, as a tooltip, when `value` is rounded. */
  readonly exact = input<string>('');
  readonly label = input.required<string>();
  /** In words: "0.7 points up". */
  readonly change = input<string>('');
  readonly changeTone = input<PfFigureTone>('neutral');
  readonly loading = input(false, { transform: booleanAttribute });
}
