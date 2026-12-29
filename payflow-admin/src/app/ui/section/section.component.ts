import { _IdGenerator } from '@angular/cdk/a11y';
import { ChangeDetectionStrategy, Component, booleanAttribute, inject, input, model } from '@angular/core';
import { PfIconComponent } from '../icon/icon.component';

/**
 * A titled part of a page: title row, actions at its end, content below.
 *
 *   <pf-section title="Payment method"> <pf-description-list [items]="method" /> </pf-section>
 *   <pf-section title="By merchant" plain> <pf-button slot="actions" ... /> <pf-table ... /> </pf-section>
 *   <pf-section title="Technical data" collapsible [open]="false"> ... </pf-section>
 *
 * Bordered by default. `plain` drops the border, for a section that holds something bordered already;
 * `flush` keeps it and lets a table or list run to the edge.
 */
@Component({
  selector: 'pf-section',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PfIconComponent],
  template: `
    <section [class]="plain() ? 'section is-plain' : 'section'" [attr.aria-labelledby]="id">
      <header class="head" [class.is-closed]="collapsible() && !open()">
        <div class="text">
          <h2 class="title" [id]="id">
            @if (collapsible()) {
              <button type="button" class="toggle" [attr.aria-expanded]="open()" [attr.aria-controls]="id + '-body'" (click)="open.set(!open())">
                <pf-icon name="chevron-right" [size]="16" />{{ title() }}
              </button>
            } @else {
              {{ title() }}
            }
          </h2>
          @if (subtitle()) {
            <p class="subtitle">{{ subtitle() }}</p>
          }
        </div>
        <div class="actions"><ng-content select="[slot=actions]" /></div>
      </header>
      <div class="body" [class.is-flush]="flush()" [id]="id + '-body'" [hidden]="collapsible() && !open()"><ng-content /></div>
    </section>
  `,
  styleUrl: './section.component.scss',
  // `title` is an input here. Left on the element it would also be a hover tooltip.
  host: { '[attr.title]': 'null' },
})
export class PfSectionComponent {
  readonly title = input.required<string>();
  readonly subtitle = input<string>('');
  readonly plain = input(false, { transform: booleanAttribute });
  readonly flush = input(false, { transform: booleanAttribute });
  readonly collapsible = input(false, { transform: booleanAttribute });
  /** Only with `collapsible`. */
  readonly open = model<boolean>(true);

  protected readonly id = inject(_IdGenerator).getId('pf-section-');
}
