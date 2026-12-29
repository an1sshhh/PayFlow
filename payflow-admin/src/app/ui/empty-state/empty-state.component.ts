import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { PfButtonComponent } from '../button/button.component';
import { PfIconComponent } from '../icon/icon.component';
import { PfIconName } from '../icon/icon-paths';

/**
 * Says why there is nothing here and what to do about it.
 *
 *   <pf-empty-state title="No refunds yet" description="Refunds you issue appear here." icon="undo" />
 */
@Component({
  selector: 'pf-empty-state',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PfButtonComponent, PfIconComponent],
  template: `
    <div [class]="'state size-' + size() + ' is-' + variant()">
      <span class="icon"><pf-icon [name]="icon()" [size]="size() === 'small' ? 16 : 20" /></span>
      <h3 class="title">{{ title() }}</h3>
      @if (description()) {
        <p class="description">{{ description() }}</p>
      }
      @if (actionText() || secondaryActionText()) {
        <div class="actions">
          @if (actionText()) {
            <pf-button size="medium" [label]="actionText()" (onClick)="onActionClick()" />
          }
          @if (secondaryActionText()) {
            <pf-button size="medium" type="secondary" [label]="secondaryActionText()" (onClick)="onSecondaryActionClick()" />
          }
        </div>
      }
    </div>
  `,
  styleUrl: './empty-state.component.scss',
  // `title` is an input here. Left on the element it would also be a hover tooltip.
  host: { '[attr.title]': 'null' },
})
export class PfEmptyStateComponent {
  readonly title = input<string>('No data available');
  readonly description = input<string>('');
  readonly icon = input<PfIconName | (string & {})>('inbox');
  readonly actionText = input<string>('');
  readonly secondaryActionText = input<string>('');
  readonly size = input<'small' | 'medium' | 'large'>('medium');
  readonly variant = input<'default' | 'error' | 'search' | 'filter'>('default');

  readonly actionClick = output<void>();
  readonly secondaryActionClick = output<void>();

  onActionClick(): void {
    this.actionClick.emit();
  }

  onSecondaryActionClick(): void {
    this.secondaryActionClick.emit();
  }
}
