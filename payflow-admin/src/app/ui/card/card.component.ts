import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { PfSpinnerComponent } from '../spinner/spinner.component';

/**
 * A titled area with an edge. Put buttons in the actions slot.
 *
 *   <pf-card title="Basic details" subtitle="Shown on receipts">
 *     ...
 *     <pf-button slot="actions" label="Save" size="medium" />
 *   </pf-card>
 */
@Component({
  selector: 'pf-card',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PfSpinnerComponent],
  templateUrl: './card.component.html',
  styleUrl: './card.component.scss',
  // `title` is an input here. Left on the element it would also be a hover tooltip for the whole card.
  host: { '[attr.title]': 'null' },
})
export class PfCardComponent {
  readonly title = input<string>('');
  readonly subtitle = input<string>('');
  readonly image = input<string>('');
  /** Accepted for old pages. Cards sit on the page, so they have an edge and no shadow. */
  readonly elevation = input<'none' | 'small' | 'medium' | 'large'>('small');
  readonly variant = input<'default' | 'outlined' | 'elevated'>('default');
  readonly clickable = input<boolean>(false);
  readonly loading = input<boolean>(false);
  readonly disabled = input<boolean>(false);

  readonly cardClick = output<void>();

  protected readonly active = computed(() => this.clickable() && !this.disabled() && !this.loading());

  onCardClick(): void {
    if (this.active()) this.cardClick.emit();
  }

  protected onKey(event: Event): void {
    // Keys pressed in a field or button inside the card are not meant for the card.
    if (!this.active() || event.target !== event.currentTarget) return;
    event.preventDefault();
    this.cardClick.emit();
  }
}
