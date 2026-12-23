import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/**
 * Loading indicator.
 *
 *   <pf-spinner></pf-spinner>                                   inline, 20px
 *   <pf-spinner size="lg" label="Loading payments"></pf-spinner>  with a visible label
 *   <pf-spinner [overlay]="true"></pf-spinner>                  covers its positioned parent
 */
@Component({
  selector: 'pf-spinner',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-spinner.component.html',
  styleUrls: ['./pf-spinner.component.scss'],
  host: {
    '[class.pf-spinner-host--overlay]': 'overlay()',
    '[class.pf-spinner-host--block]': 'block()',
  },
})
export class PfSpinnerComponent {
  readonly size = input<'sm' | 'md' | 'lg'>('md');
  /** Visible text next to the spinner; also the accessible name. */
  readonly label = input<string>('');
  /** Covers the nearest positioned ancestor with a translucent layer. */
  readonly overlay = input<boolean>(false);
  /** Centers the spinner in a padded block (page / card loading). */
  readonly block = input<boolean>(false);
  readonly inverse = input<boolean>(false);

  protected readonly pixels = computed(() => ({ sm: 14, md: 20, lg: 32 })[this.size()]);
}
