import { _IdGenerator } from '@angular/cdk/a11y';
import { ChangeDetectionStrategy, Component, ElementRef, afterEveryRender, computed, forwardRef, inject, input, signal } from '@angular/core';
import { PF_FIELD_GROUP, type PfFieldGroupContext } from '../../../../../ui/field/field-ref';

/** For `[inputStyles]` of a pf-input inside a field with a sign: leaves room for it. */
export const SIGN_ROOM = { 'padding-left': 'var(--sign-room)' };

/**
 * A field in a sentence or a table, where the words around it say what it is. `label` names it for screen
 * readers. `sign` stands inside the box, before the number.
 *
 *   <app-inline-field label="Fixed fee" sign="₹"> <pf-input [inputStyles]="signRoom" ... /> </app-inline-field>
 *
 * Without a label the control keeps the name that the row around it gives.
 */
@Component({
  selector: 'app-inline-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (label()) {
      <label class="pf-visually-hidden" [id]="id" [htmlFor]="controlId()">{{ label() }}</label>
    }
    @if (sign()) {
      <span class="sign" aria-hidden="true">{{ sign() }}</span>
    }
    <ng-content />
  `,
  styles: `
    :host {
      position: relative;
      display: block;
      min-width: 0;
    }

    .sign {
      position: absolute;
      top: 0;
      left: 13px;
      z-index: 1;
      display: flex;
      align-items: center;
      height: var(--pf-control-height);
      color: var(--pf-text-muted);
      pointer-events: none;
    }
  `,
  providers: [{ provide: PF_FIELD_GROUP, useExisting: forwardRef(() => InlineFieldComponent) }],
  host: { '[style.--sign-room]': 'room()' },
})
export class InlineFieldComponent implements PfFieldGroupContext {
  readonly label = input('');
  readonly sign = input('');

  protected readonly id = inject(_IdGenerator).getId('inline-field-');
  private readonly row = inject(PF_FIELD_GROUP, { optional: true, skipSelf: true });
  readonly labelId = computed(() => (this.label() ? this.id : (this.row?.labelId() ?? null)));
  readonly errorId = signal(null);
  readonly required = signal(false);
  protected readonly controlId = signal('');
  protected readonly room = computed(() => (this.sign() ? `calc(18px + ${this.sign().length * 0.72}em)` : '12px'));

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    // The control has an id of its own and may be made anew.
    afterEveryRender({ read: () => this.controlId.set(host.querySelector('input')?.id ?? '') });
  }
}
