import { ChangeDetectionStrategy, Component, computed, input, isDevMode } from '@angular/core';
import { PfIconName, pfIconPaths } from './icon-paths';

/**
 * Inline icon that takes the colour of the text around it.
 *
 *   <pf-icon name="search" />
 *   <pf-icon name="warning" [size]="16" label="Needs attention" />
 *
 * Without a label it is decorative and hidden from assistive technology.
 */
@Component({
  selector: 'pf-icon',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg
      viewBox="0 0 24 24"
      focusable="false"
      [attr.role]="label() ? 'img' : null"
      [attr.aria-label]="label() || null"
      [attr.aria-hidden]="label() ? null : 'true'"
    >
      @for (d of paths(); track $index) {
        <path [attr.d]="d" />
      }
    </svg>
  `,
  styles: `
    :host {
      display: inline-flex;
      flex: none;
      vertical-align: middle;
      line-height: 0;
    }

    svg {
      width: 100%;
      height: 100%;
      overflow: visible;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.5px;
      stroke-linecap: round;
      stroke-linejoin: round;
    }

    path {
      vector-effect: non-scaling-stroke;
    }
  `,
  host: { '[style.width]': 'length()', '[style.height]': 'length()' },
})
export class PfIconComponent {
  /** An icon name. Old .svg names and paths also work while pages are converted. */
  readonly name = input<PfIconName | (string & {})>('');
  /** Pixels, or any CSS length. */
  readonly size = input<number | string>(20);
  /** Set only when the icon carries meaning that no nearby text gives. */
  readonly label = input<string>('');

  protected readonly length = computed(() => {
    const size = this.size();
    return typeof size === 'number' || /^\d+(\.\d+)?$/.test(size) ? `${size}px` : size;
  });

  protected readonly paths = computed(() => {
    const name = this.name();
    const paths = name ? pfIconPaths(name) : null;
    if (name && !paths && isDevMode()) console.warn(`pf-icon: unknown icon "${name}"`);
    return paths ?? [];
  });
}
