import {
  ChangeDetectionStrategy, Component, ElementRef, afterRenderEffect, computed, input, linkedSignal, output, signal, viewChild,
} from '@angular/core';
import { PfIconComponent } from '../icon/icon.component';

let nextId = 0;

/**
 * Tabs with the active panel projected by the page.
 *
 *   <pf-tabs [tabs]="tabs" [(activeIndex)]="index"> @if (index === 0) { ... } </pf-tabs>
 *
 * Arrow keys move between tabs, Enter or Space opens one: panels here load data, so moving
 * past a tab must not open it. `orientation="vertical"` puts the tabs in a column from tablet up.
 */
@Component({
  selector: 'pf-tabs',
  standalone: true,
  imports: [PfIconComponent],
  templateUrl: './tabs.component.html',
  styleUrl: './tabs.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Some pages put role="tablist" on the element; the real tablist is inside.
  host: { '[attr.role]': 'null', '[class.vertical]': 'orientation() === "vertical"' },
})
export class PfTabsComponent {
  readonly tabs = input<{ label: string; disabled?: boolean }[]>([]);
  // A pair rather than a model(): a model does not emit when the open tab is clicked again.
  readonly activeIndex = input(0);
  readonly activeIndexChange = output<number>();
  readonly orientation = input<'horizontal' | 'vertical'>('horizontal');
  readonly tabChange = output<number>();

  /** The open tab; it moves on click even when the page binds one way only. */
  protected readonly active = linkedSignal(() => this.activeIndex());

  protected readonly id = `pf-tabs-${nextId++}`;
  /** By value: pages may pass a new array with the same tabs on every update. */
  private readonly labels = computed(() => this.tabs().map(tab => tab.label).join('\n'));
  protected readonly overflows = signal(false);
  protected readonly scrollsBefore = signal(false);
  protected readonly scrollsAfter = signal(false);
  private readonly list = viewChild.required<ElementRef<HTMLElement>>('list');

  constructor() {
    afterRenderEffect({
      read: onCleanup => {
        const list = this.list().nativeElement;
        this.labels();
        this.overflows(); // the arrows narrow the strip, so it scrolls again once they are there
        const active = list.children[this.active()] as HTMLElement | undefined;
        // Moves only the tab strip, never the page.
        if (active) list.scrollLeft = active.offsetLeft - (list.clientWidth - active.offsetWidth) / 2;
        this.measure();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(() => this.measure());
        observer.observe(list);
        observer.observe(list.parentElement!);
        onCleanup(() => observer.disconnect());
      },
    });
  }

  /** Emits on every click, also on the tab that is already open. */
  selectTab(index: number): void {
    if (this.tabs()[index]?.disabled) return;
    this.active.set(index);
    this.activeIndexChange.emit(index);
    this.tabChange.emit(index);
  }

  /** The one tab that Tab stops at: the active tab, or the first usable one. */
  protected tabStop(): number {
    const tabs = this.tabs();
    const active = this.active();
    return tabs[active] && !tabs[active].disabled ? active : tabs.findIndex(t => !t.disabled);
  }

  protected onKey(event: KeyboardEvent, index: number): void {
    const usable = this.tabs().flatMap((t, i) => (t.disabled ? [] : [i]));
    const at = usable.indexOf(index);
    const target = {
      ArrowRight: usable[(at + 1) % usable.length],
      ArrowDown: usable[(at + 1) % usable.length],
      ArrowLeft: usable.at(at - 1),
      ArrowUp: usable.at(at - 1),
      Home: usable[0],
      End: usable.at(-1),
    }[event.key];
    const vertical = event.key === 'ArrowUp' || event.key === 'ArrowDown';
    if (target === undefined || (vertical && this.orientation() !== 'vertical')) return;
    event.preventDefault();
    (this.list().nativeElement.children[target] as HTMLElement).focus();
  }

  protected scroll(direction: 1 | -1): void {
    const list = this.list().nativeElement;
    list.scrollBy({ left: direction * list.clientWidth * 0.7, behavior: 'smooth' });
  }

  protected measure(): void {
    const list = this.list().nativeElement;
    // Against the strip, because the arrows take room from the list.
    this.overflows.set(list.scrollWidth > list.parentElement!.clientWidth + 1);
    this.scrollsBefore.set(list.scrollLeft > 1);
    this.scrollsAfter.set(list.scrollLeft + list.clientWidth < list.scrollWidth - 1);
  }
}
