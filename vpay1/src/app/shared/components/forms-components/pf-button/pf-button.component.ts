import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { PfIconComponent, IconName } from '../../ui-components/pf-icon/pf-icon.component';

export type PfButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'warning' | 'link';
export type PfButtonSize = 'sm' | 'md' | 'lg';

/**
 * The only button of the panel.
 *
 *   <pf-button label="Create payment" icon="plus" (clicked)="openCreate()"></pf-button>
 *   <pf-button label="Save" type="submit" [loading]="saving()"></pf-button>
 *   <pf-button icon="refresh" variant="ghost" ariaLabel="Refresh" (clicked)="reload()"></pf-button>
 *   <pf-button label="Save" type="submit" form="rule-form"></pf-button>   (outside the <form id="rule-form">)
 *
 * Variants: primary (blue), outline (blue on white), secondary (neutral), ghost, warning (amber, for destructive
 * actions), link. While `loading` the button is disabled and shows a spinner.
 */
@Component({
  selector: 'pf-button',
  standalone: true,
  imports: [PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-button.component.html',
  styleUrls: ['./pf-button.component.scss'],
  host: {
    '[class.pf-button-host--full]': 'fullWidth()',
  },
})
export class PfButtonComponent {
  readonly label = input<string>('');
  readonly variant = input<PfButtonVariant>('primary');
  readonly size = input<PfButtonSize>('md');
  readonly type = input<'button' | 'submit' | 'reset'>('button');
  readonly icon = input<IconName | null>(null);
  readonly iconPosition = input<'start' | 'end'>('start');
  readonly loading = input<boolean>(false);
  readonly disabled = input<boolean>(false);
  readonly fullWidth = input<boolean>(false);
  /** Required for icon-only buttons. */
  readonly ariaLabel = input<string>('');
  /** Native tooltip text. */
  readonly title = input<string>('');
  /** Id of the form this button submits when it sits outside it (drawer footers). */
  readonly form = input<string | null>(null);
  /** For toggle buttons. */
  readonly pressed = input<boolean | null>(null);

  readonly clicked = output<MouseEvent>();

  protected readonly iconOnly = computed(() => !this.label() && !!this.icon());
  protected readonly iconSize = computed(() =>
    this.size() === 'sm' ? 14 : this.size() === 'lg' ? 18 : 16,
  );
  protected readonly isDisabled = computed(() => this.disabled() || this.loading());

  protected onClick(event: MouseEvent): void {
    if (this.isDisabled()) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    this.clicked.emit(event);
  }
}
