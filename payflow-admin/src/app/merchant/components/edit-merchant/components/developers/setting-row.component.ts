import { ChangeDetectionStrategy, Component, ElementRef, afterEveryRender, booleanAttribute, computed, forwardRef, inject, input, signal } from '@angular/core';
import { _IdGenerator } from '@angular/cdk/a11y';
import { PF_FIELD_GROUP, type PfFieldGroupContext } from '../../../../../ui/field/field-ref';

/**
 * One setting: its name in plain words, the technical name beside it, one sentence, and the control.
 * The control needs no label of its own; it takes the two names.
 *
 *   <app-setting-row name="Payment requests" tech="Intent API" hint="..."> <pf-switch [(ngModel)]="on" /> </app-setting-row>
 *   <app-setting-row field name="Secret key"> <pf-input [(ngModel)]="secret" /> </app-setting-row>
 *
 * A switch or a button stays beside the text on every screen. A `field` moves below it on a phone.
 */
@Component({
  selector: 'app-setting-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="text">
      <p class="names">
        <label [id]="id">{{ name() }}</label>
        @if (tech()) {
          <span class="tech" [id]="id + '-tech'">{{ tech() }}</span>
        }
      </p>
      @if (hint()) {
        <p class="hint">{{ hint() }}</p>
      }
    </div>
    <div class="control"><ng-content /></div>
  `,
  styleUrl: './setting-row.component.scss',
  providers: [{ provide: PF_FIELD_GROUP, useExisting: forwardRef(() => SettingRowComponent) }],
  host: { '[class.is-field]': 'field()' },
})
export class SettingRowComponent implements PfFieldGroupContext {
  readonly name = input.required<string>();
  readonly tech = input('');
  readonly hint = input('');
  readonly field = input(false, { transform: booleanAttribute });

  protected readonly id = inject(_IdGenerator).getId('setting-');
  readonly labelId = computed(() => (this.tech() ? `${this.id} ${this.id}-tech` : this.id));
  readonly errorId = signal(null);
  readonly required = signal(false);

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    // A click on the name works the control, which has an id of its own and may be made anew.
    afterEveryRender({
      write: () => {
        const label = host.querySelector('label');
        const control = host.querySelector('.control :is(input, textarea)');
        if (label && control && label.htmlFor !== control.id) label.htmlFor = control.id;
      },
    });
  }
}
