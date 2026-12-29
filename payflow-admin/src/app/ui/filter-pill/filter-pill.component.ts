import { CdkTrapFocus, _IdGenerator } from '@angular/cdk/a11y';
import {
  ChangeDetectionStrategy, Component, ElementRef, Injector, TemplateRef, afterNextRender, computed, inject, input, output, viewChild,
} from '@angular/core';
import { PfButtonComponent } from '../button/button.component';
import { PfIconName } from '../icon/icon-paths';
import { PfIconComponent } from '../icon/icon.component';
import { PfPopup } from '../popup/popup';

/**
 * One filter of a list, as a button. Unset it shows its name; set it reads "Status: Captured, Failed"
 * and can be cleared in place. Pressing it opens the content in a small popover, on phones in a sheet.
 *
 *   <pf-filter-pill label="Status" [value]="statusText" (opened)="startDraft()" (applied)="search()" (cleared)="clear('status')">
 *     <pf-select [multiple]="true" ... />
 *   </pf-filter-pill>
 *
 * Nothing in here decides what the filter means. `applied` fires on Apply or Enter in a text field;
 * `closed` always follows, also when the choice was abandoned. For filters that take effect at once,
 * set `applyText` to '' and there is no Apply button. `canApply` is asked before applying; when it
 * answers false the popover stays open, and the page says what is wrong.
 */
@Component({
  selector: 'pf-filter-pill',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CdkTrapFocus, PfButtonComponent, PfIconComponent],
  providers: [PfPopup],
  templateUrl: './filter-pill.component.html',
  styleUrl: './filter-pill.component.scss',
})
export class PfFilterPillComponent {
  readonly label = input.required<string>();
  /** What is applied, in words. Empty when the filter is not set. */
  readonly value = input<string>('');
  /** Before the label, for a filter that is easier to find by a picture, such as `calendar` for dates. */
  readonly icon = input<PfIconName | ''>('');
  /** Shows "Today" rather than "Period Today", for a value that explains itself. The label is still read out. */
  readonly valueOnly = input<boolean>(false);
  readonly applyText = input<string>('Apply');
  readonly canApply = input<() => boolean>(() => true);
  readonly disabled = input<boolean>(false);
  /** False for a filter that always has a value, such as a period. */
  readonly clearable = input<boolean>(true);

  readonly opened = output<void>();
  readonly closed = output<void>();
  readonly applied = output<void>();
  readonly cleared = output<void>();

  protected readonly popup = inject(PfPopup);
  protected readonly id = inject(_IdGenerator).getId('pf-filter-pill-');
  private readonly panel = viewChild.required<TemplateRef<unknown>>('panel');
  private readonly pill = viewChild.required<ElementRef<HTMLElement>>('pill');
  private readonly trigger = viewChild.required<ElementRef<HTMLElement>>('trigger');

  private readonly injector = inject(Injector);

  /** "Filter by status", but "Filter by UPI". */
  protected readonly heading = computed(() => `Filter by ${this.label().replace(/^[A-Z](?=[a-z])/, c => c.toLowerCase())}`);

  open(): void {
    if (this.disabled() || this.popup.isOpen()) return;
    this.opened.emit();
    this.popup.open(this.pill().nativeElement, this.panel(), { dismissed: () => this.closed.emit() });
    // Pages may create the content on `opened`, so its height is known only now.
    afterNextRender(() => this.popup.reposition(), { injector: this.injector });
  }

  /** Closes without applying. */
  close(): void {
    if (!this.popup.isOpen()) return;
    this.popup.close();
    this.trigger().nativeElement.focus({ preventScroll: true });
    this.closed.emit();
  }

  apply(): void {
    if (!this.canApply()()) return;
    this.applied.emit();
    this.close();
  }

  protected toggle(): void {
    if (this.popup.isOpen()) this.close();
    else this.open();
  }

  protected clear(): void {
    // The clear button is about to disappear.
    this.trigger().nativeElement.focus({ preventScroll: true });
    if (this.popup.isOpen()) this.close();
    this.cleared.emit();
  }

  /** An open menu inside the content marks the Escape it used. */
  protected onEscape(event: Event): void {
    if (event.defaultPrevented) return;
    event.preventDefault();
    this.close();
  }

  /** Enter in a plain text field applies. Pickers, lists and search boxes keep Enter for themselves. */
  protected onEnter(event: Event): void {
    const field = event.target as HTMLElement;
    if (!this.applyText() || event.defaultPrevented || (event as KeyboardEvent).isComposing) return;
    if (!(field instanceof HTMLInputElement) || !['text', 'number', 'email', 'tel'].includes(field.type)) return;
    if (field.readOnly || field.hasAttribute('aria-haspopup') || field.getAttribute('role') === 'combobox') return;
    event.preventDefault();
    this.apply();
  }
}
