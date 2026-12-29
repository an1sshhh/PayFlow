import { NgClass, NgStyle } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { PfIconComponent } from '../icon/icon.component';
import { PF_FIELD_WIDTH, PfFieldRef } from './field-ref';

/** Label above, error below, width around. Internal to the form controls. */
@Component({
  selector: 'pf-field-shell',
  standalone: true,
  imports: [NgClass, NgStyle, PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './field-shell.component.html',
  styleUrl: './field-shell.component.scss',
  host: { '[style.width]': 'shownWidth()', '[class.default-width]': 'defaultWidth()' },
})
export class PfFieldShellComponent {
  readonly field = input.required<PfFieldRef>();
  readonly label = input('');
  readonly required = input(false);
  /** False when the control is not a native input, which a `for` cannot point at. */
  readonly labelFor = input(true);
  readonly labelClass = input('');
  readonly labelStyles = input<Record<string, string>>({});
  readonly tooltip = input('');
  readonly width = input(PF_FIELD_WIDTH);

  protected readonly defaultWidth = computed(() => this.width() === PF_FIELD_WIDTH);
  protected readonly shownWidth = computed(() => (this.defaultWidth() && this.field().inGroup ? '100%' : this.width()));
}
