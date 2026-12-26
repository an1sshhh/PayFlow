import { ChangeDetectionStrategy, Component, input } from '@angular/core';

let nextId = 0;

/**
 * Small "(i)" button that explains a metric or section in plain language.
 * Opens on hover and on keyboard focus (not hover-only), and the text is
 * wired to the button via aria-describedby so screen readers read it too.
 */
@Component({
  selector: 'app-dashboard-info-tip',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="it">
      <button type="button" class="it__btn" [attr.aria-label]="label()" [attr.aria-describedby]="id">
        <i class="fas fa-circle-info" aria-hidden="true"></i>
      </button>
      <span class="it__pop it__pop--{{ align() }}" role="tooltip" [id]="id">{{ text() }}</span>
    </span>
  `,
  styles: [`
    :host { display: inline-flex; vertical-align: middle; }
    .it { position: relative; display: inline-flex; }
    .it__btn {
      display: inline-flex; align-items: center; justify-content: center;
      width: 18px; height: 18px; padding: 0; border: none; border-radius: 50%;
      background: none; color: var(--font_color_secondary, #64748b);
      font-size: 12px; cursor: help;
    }
    .it__btn:hover, .it__btn:focus-visible { color: var(--color_primary, #1a5fbe); }
    .it__btn:focus-visible { outline: 2px solid var(--color_primary, #1a5fbe); outline-offset: 1px; }
    .it__pop {
      position: absolute; top: calc(100% + 6px); z-index: 30;
      width: max-content; max-width: 280px; padding: 8px 10px;
      border: 1px solid var(--card_border_color, #e3e3e3); border-radius: 8px;
      background: var(--surface-1, #fff); box-shadow: 0 6px 20px rgba(13, 27, 42, 0.14);
      font-size: 12px; font-weight: 400; line-height: 1.5; text-align: left; white-space: normal;
      color: var(--font_color_tertiary, #0d1b2a);
      opacity: 0; visibility: hidden; transition: opacity 0.12s ease; pointer-events: none;
    }
    .it__pop--start { left: -6px; }
    .it__pop--end { right: -6px; }
    .it:hover .it__pop, .it__btn:focus-visible + .it__pop { opacity: 1; visibility: visible; }
  `],
})
export class DashboardInfoTipComponent {
  readonly text = input.required<string>();
  readonly label = input<string>('What does this mean?');
  /** Which edge the popup lines up with — `end` for tips near the right edge. */
  readonly align = input<'start' | 'end'>('start');
  readonly id = `dash-tip-${nextId++}`;
}
