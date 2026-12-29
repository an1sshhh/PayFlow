import { ChangeDetectionStrategy, Component, input } from '@angular/core';

export interface ShareBar {
  label: string;
  /** The main figure, ready to show. */
  value: string;
  /** How full the bar is, 0 to 100. */
  share: number;
  /** A quieter figure beside it, such as an amount. */
  note?: string;
}

/** A ranked list with one bar per row, for a breakdown inside a report. */
@Component({
  selector: 'app-share-bars',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ul class="bars" [class.bars--failure]="tone() === 'failure'">
      @for (bar of bars(); track $index) {
        <li class="bar">
          <span class="label">{{ bar.label }}</span>
          <span class="track" aria-hidden="true"><i [style.width.%]="bar.share"></i></span>
          <span class="value">{{ bar.value }}</span>
          @if (bar.note) {
            <span class="note">{{ bar.note }}</span>
          }
        </li>
      }
    </ul>
  `,
  styleUrl: './share-bars.component.scss',
})
export class ShareBarsComponent {
  readonly bars = input<ShareBar[]>([]);
  readonly tone = input<'default' | 'failure'>('default');
}
