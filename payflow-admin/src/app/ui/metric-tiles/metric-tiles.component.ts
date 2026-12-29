import { ChangeDetectionStrategy, Component, ElementRef, booleanAttribute, computed, inject, input, model } from '@angular/core';
import { PfChangeComponent } from '../change/change.component';

export interface PfMetricTile {
  id: string;
  label: string;
  /** Ready to show, for example "1,182" or "INR 4,20,118.50". */
  value: string;
  /** The exact figure, as a tooltip, when `value` is rounded. */
  title?: string;
  /** Against the previous period. A number is a percentage; leave out when there is nothing to compare. */
  change?: number | string | null;
  /** The favourable direction; `up` unless set. */
  good?: 'up' | 'down' | 'none';
  /** One quiet line under the value. */
  note?: string;
  /** False for a figure without a series behind it: it is shown, but cannot be chosen. */
  selectable?: boolean;
}

/**
 * A row of key figures. With `selectable`, choosing one is a radio choice that the page answers by
 * switching the chart below; the page starts it off by setting `selected`.
 *
 *   <pf-metric-tiles label="Key figures" [tiles]="tiles" selectable [(selected)]="metric" />
 */
@Component({
  selector: 'pf-metric-tiles',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PfChangeComponent],
  templateUrl: './metric-tiles.component.html',
  styleUrl: './metric-tiles.component.scss',
})
export class PfMetricTilesComponent {
  readonly tiles = input<PfMetricTile[]>([]);
  /** Names the group for screen readers. */
  readonly label = input<string>('Key figures');
  readonly selectable = input(false, { transform: booleanAttribute });
  readonly selected = model<string | null>(null);
  readonly loading = input<boolean>(false);

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly choices = computed(() => (this.selectable() ? this.tiles().filter(t => t.selectable !== false) : []));

  protected readonly hasChoice = computed(() => this.choices().length > 0);
  /** The one tile Tab stops at: the chosen one, or the first that can be. */
  protected readonly tabStop = computed(() => (this.choices().find(t => t.id === this.selected()) ?? this.choices()[0])?.id);

  protected canChoose(tile: PfMetricTile): boolean {
    return this.selectable() && tile.selectable !== false;
  }

  protected onKey(event: KeyboardEvent, tile: PfMetricTile): void {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const choices = this.choices();
    const next = choices.at((choices.indexOf(tile) + step) % choices.length)!;
    this.selected.set(next.id);
    this.host.querySelectorAll<HTMLElement>('[role=radio]')[choices.indexOf(next)].focus();
  }
}
