import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { IconName, PF_ICONS } from './pf-icon.registry';

export type { IconName } from './pf-icon.registry';
export { PF_ICON_NAMES } from './pf-icon.registry';

/**
 * Inline SVG icon from the PayFlow set (24x24 grid, drawn with strokes, coloured with
 * `currentColor`). Decorative by default; pass `label` when the icon carries meaning on its own.
 *
 *   <pf-icon name="refresh" [size]="16"></pf-icon>
 */
@Component({
  selector: 'pf-icon',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-icon.component.html',
  styleUrls: ['./pf-icon.component.scss'],
  host: {
    '[style.width.px]': 'size()',
    '[style.height.px]': 'size()',
    '[class.pf-icon--spin]': 'spin()',
  },
})
export class PfIconComponent {
  readonly name = input.required<IconName>();
  /** Pixel size of the square icon box. */
  readonly size = input<number>(18);
  readonly strokeWidth = input<number>(1.8);
  /** Accessible name. Leave empty for decorative icons (hidden from assistive technology). */
  readonly label = input<string>('');
  readonly spin = input<boolean>(false);

  protected readonly paths = computed<readonly string[]>(
    () => PF_ICONS[this.name()] ?? PF_ICONS['circle'],
  );
}
