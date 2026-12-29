import { ChangeDetectionStrategy, Component, computed, forwardRef, input } from '@angular/core';
import { PF_FIELD_GROUP, PfFieldGroupContext } from '../field/field-ref';

let nextId = 0;

/**
 * One label and one error for the controls inside. Controls in it need no label of their
 * own: they take this one as their accessible name, fill the width, and leave their own
 * message out while the group shows one.
 *
 *   <pf-field-group label="Amount" [errorMessage]="amountError">
 *     <pf-select [options]="types" [(ngModel)]="type" />
 *     <pf-input type="number" [(ngModel)]="amount" />
 *   </pf-field-group>
 */
@Component({
  selector: 'pf-field-group',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (label(); as text) {
      <div class="label" [id]="id">{{ text }}@if (required()) {<span class="star" aria-hidden="true">*</span>}</div>
    }
    <div class="content"><ng-content /></div>
    <div aria-live="polite">
      @if (errorMessage(); as error) {
        <p class="error" [id]="id + '-error'">{{ error }}</p>
      }
    </div>
  `,
  styleUrl: './field-group.component.scss',
  providers: [{ provide: PF_FIELD_GROUP, useExisting: forwardRef(() => PfFieldGroupComponent) }],
  host: {
    role: 'group',
    '[attr.aria-labelledby]': 'labelId()',
    '[style.width]': 'width()',
    '[class.default-width]': "width() === '350px'",
    '[class.invalid]': '!!errorMessage()',
  },
})
export class PfFieldGroupComponent implements PfFieldGroupContext {
  readonly label = input<string>();
  readonly errorMessage = input<string>();
  readonly width = input('350px');
  readonly required = input(false);

  protected readonly id = `pf-field-group-${++nextId}`;
  readonly labelId = computed(() => (this.label() ? this.id : null));
  readonly errorId = computed(() => (this.errorMessage() ? `${this.id}-error` : null));
}
