import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  input,
  model,
} from '@angular/core';

import { PfIconComponent, IconName } from '../pf-icon/pf-icon.component';

export type PfTabsOrientation = 'horizontal' | 'vertical';

export interface PfTab {
  id: string;
  label: string;
  icon?: IconName;
  /** Small counter next to the label. */
  count?: number | null;
  disabled?: boolean;
}

/**
 * Tab bar (WAI-ARIA tabs pattern with arrow-key navigation). The page renders the panel of
 * the active tab itself:
 *
 *   <pf-tabs [tabs]="tabs" [(activeTab)]="tab"></pf-tabs>
 *   @switch (tab()) { @case ('attempts') { ... } @case ('events') { ... } }
 *
 * Give each panel `role="tabpanel"` and `[attr.aria-labelledby]="'tab-' + id"` where useful;
 * tab buttons have the id `pf-tab-<id>`.
 *
 * `orientation="vertical"` stacks the tabs in a side list (Up / Down arrows); below 768px it
 * falls back to the horizontal bar.
 *
 * The horizontal bar scrolls sideways inside itself when the tabs do not fit (390px screens);
 * the active tab is scrolled into view whenever it changes, and the edge with more tabs behind
 * it fades out. The first label starts on the host's left edge (no tab padding before it).
 *
 * A trailing action (a button that belongs to the tab bar) is projected with the
 * `pfTabsActions` attribute; it sits at the right end and the divider runs under it:
 *
 *   <pf-tabs [tabs]="tabs" [(activeTab)]="tab">
 *     <pf-button pfTabsActions variant="secondary" size="sm" label="Test booking" (clicked)="test()"></pf-button>
 *   </pf-tabs>
 *
 * Density: set `--pf-tabs-tab-padding` (inline padding of each tab, one length, default 12px)
 * on pf-tabs or an ancestor, e.g. `pf-tabs { --pf-tabs-tab-padding: var(--spacing-sm); }`.
 */
@Component({
  selector: 'pf-tabs',
  standalone: true,
  imports: [PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-tabs.component.html',
  styleUrls: ['./pf-tabs.component.scss'],
})
export class PfTabsComponent {
  readonly tabs = input.required<readonly PfTab[]>();
  /** Id of the active tab (two-way bindable). */
  readonly activeTab = model<string>('');
  readonly ariaLabel = input<string>('Sections');
  readonly orientation = input<PfTabsOrientation>('horizontal');

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  constructor() {
    afterRenderEffect(() => {
      this.tabs();
      this.activeTab();
      this.revealActiveTab();
    });
  }

  /** Scrolls the bar (not the page) so the active tab is fully visible. */
  private revealActiveTab(): void {
    const list = this.host.nativeElement.querySelector<HTMLElement>('[role="tablist"]');
    const tab = list?.querySelector<HTMLElement>('.pf-tabs__tab--active');
    if (!list || !tab || list.scrollWidth <= list.clientWidth) {
      return;
    }
    const bar = list.getBoundingClientRect();
    const box = tab.getBoundingClientRect();
    const margin = 24;
    if (box.left < bar.left) {
      list.scrollLeft += box.left - bar.left - margin;
    } else if (box.right > bar.right) {
      list.scrollLeft += box.right - bar.right + margin;
    }
  }

  protected select(tab: PfTab): void {
    if (!tab.disabled) {
      this.activeTab.set(tab.id);
    }
  }

  protected onKeydown(event: KeyboardEvent, index: number): void {
    const keys: Record<string, number> =
      this.orientation() === 'vertical'
        ? { ArrowDown: 1, ArrowUp: -1, ArrowRight: 1, ArrowLeft: -1 }
        : { ArrowRight: 1, ArrowLeft: -1 };
    if (!(event.key in keys) && event.key !== 'Home' && event.key !== 'End') {
      return;
    }
    event.preventDefault();
    const enabled = this.tabs()
      .map((tab, position) => ({ tab, position }))
      .filter((entry) => !entry.tab.disabled);
    if (enabled.length === 0) {
      return;
    }
    let target: { tab: PfTab; position: number };
    if (event.key === 'Home') {
      target = enabled[0];
    } else if (event.key === 'End') {
      target = enabled[enabled.length - 1];
    } else {
      const current = Math.max(
        0,
        enabled.findIndex((entry) => entry.position === index),
      );
      target = enabled[(current + keys[event.key] + enabled.length) % enabled.length];
    }
    this.select(target.tab);
    const buttons = this.host.nativeElement.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    buttons.item(target.position)?.focus();
  }
}
